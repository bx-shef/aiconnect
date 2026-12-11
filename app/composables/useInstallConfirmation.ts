import { ApiError } from './useApi'

const delays = [1000, 2000, 3000, 4000, 6000]

export function useInstallConfirmation() {
  const b24 = useB24()
  const api = useApi()

  function key() {
    const auth = b24.getOrThrow().auth.getAuthData()
    return auth ? 'aiconnect:install:' + auth.domain : undefined
  }

  async function read(): Promise<number> {
    try {
      const result = await api.get<{ lastInstallAt: number }>('/api/b24/install-status', 2000)
      if (!Number.isSafeInteger(result.lastInstallAt) || result.lastInstallAt <= 0) throw new Error('invalid installation status')
      return result.lastInstallAt
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) return 0
      throw error
    }
  }

  async function beforeFinish() {
    const slot = key()
    if (!slot) return
    const baseline = await read().catch(() => null)
    try {
      sessionStorage.setItem(slot, JSON.stringify({ baseline, started: Date.now() }))
    } catch {
      // Browser storage restrictions must not block installing the app.
    }
  }

  function cancel() {
    const slot = key()
    if (!slot) return
    try {
      sessionStorage.removeItem(slot)
    } catch {
      // Browser storage restrictions must not change the installation result.
    }
  }

  async function check(): Promise<'confirmed' | 'pending' | undefined> {
    const slot = key()
    if (!slot) return
    let attempt: { baseline: number | null, started: number }
    try {
      const saved = sessionStorage.getItem(slot)
      if (!saved) return
      sessionStorage.removeItem(slot)
      attempt = JSON.parse(saved)
    } catch {
      return
    }
    const age = Date.now() - attempt?.started
    if (!Number.isFinite(age) || age < 0 || age > 60_000) return
    const { baseline } = attempt
    if (baseline === null || !Number.isSafeInteger(baseline)) return 'pending'
    for (const delay of [...delays, 0]) {
      try {
        if (await read() > baseline) return 'confirmed'
      } catch (error) {
        if (error instanceof ApiError && (error.status === 401 || error.status === 403)) return 'pending'
      }
      if (delay) await new Promise(resolve => setTimeout(resolve, delay))
    }
    return 'pending'
  }

  return { beforeFinish, cancel, check }
}
