import { afterEach, expect, it, vi } from 'vitest'
import { ApiError } from '../app/composables/useApi'
import { useInstallConfirmation } from '../app/composables/useInstallConfirmation'

function setup() {
  const data = new Map<string, string>()
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => data.get(key),
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key)
  })
  vi.stubGlobal('useB24', () => ({
    getOrThrow: () => ({ auth: { getAuthData: () => ({ domain: 'https://demo.bitrix24.ru' }) } })
  }))
  const get = vi.fn()
  vi.stubGlobal('useApi', () => ({ get }))
  vi.useFakeTimers()
  return { ...useInstallConfirmation(), get }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('waits for a newer record after the installation page hands off to the app', async () => {
  const install = setup()
  install.get.mockResolvedValueOnce({ lastInstallAt: 1 })
    .mockResolvedValueOnce({ lastInstallAt: 1 })
    .mockResolvedValueOnce({ lastInstallAt: 2 })
  await install.beforeFinish()
  const verdict = useInstallConfirmation().check()
  await vi.advanceTimersByTimeAsync(1000)
  expect(await verdict).toBe('confirmed')
  expect(install.get).toHaveBeenCalledTimes(3)
})

it('accepts the first record if the server reported no prior installation', async () => {
  const install = setup()
  install.get.mockRejectedValueOnce(new ApiError(409, 'missing')).mockResolvedValueOnce({ lastInstallAt: 1 })
  await install.beforeFinish()
  expect(await install.check()).toBe('confirmed')
})

it('reports an unchanged record as unconfirmed after the bounded wait', async () => {
  const install = setup()
  install.get.mockResolvedValue({ lastInstallAt: 1 })
  await install.beforeFinish()
  const verdict = install.check()
  await vi.advanceTimersByTimeAsync(16_000)
  expect(await verdict).toBe('pending')
  expect(install.get).toHaveBeenCalledTimes(7)
})

it('does not treat an unreadable baseline as a new installation', async () => {
  const install = setup()
  install.get.mockRejectedValueOnce(new ApiError(502, 'unavailable'))
  await install.beforeFinish()
  expect(await install.check()).toBe('pending')
  expect(install.get).toHaveBeenCalledTimes(1)
})

it('does not check the server after the installation attempt was cancelled', async () => {
  const install = setup()
  install.get.mockResolvedValue({ lastInstallAt: 1 })
  await install.beforeFinish()
  install.cancel()
  expect(await install.check()).toBeUndefined()
  expect(install.get).toHaveBeenCalledTimes(1)
})
