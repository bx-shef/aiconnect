import { getPortal, productSettingsKey, productTraceKey, type KeyValue } from './tokenStore'
import { withKeyLock } from './keyLock'
import { encryptSecret, decryptSecret } from './secretCrypto'

interface TraceEntry { id: string, at: number, category: string, request: Record<string, string> }
interface TraceState { expiresAt: number, entries: TraceEntry[] }

async function readTrace(kv: KeyValue, memberId: string): Promise<TraceState> {
  const encrypted = await kv.getItem(productTraceKey(memberId))
  if (typeof encrypted !== 'string' || !encrypted) return { expiresAt: 0, entries: [] }
  return JSON.parse(decryptSecret(encrypted)) as TraceState
}

function allowed(domain: string) {
  return (process.env.AICONNECT_DEVELOPER_PORTALS ?? '').split(',').some(host => host.trim().toLowerCase() === domain.toLowerCase())
}

export async function getProductTrace(kv: KeyValue, memberId: string) {
  const portal = await getPortal(kv, memberId)
  if (!portal || !allowed(portal.domain)) return { available: false, expiresAt: 0, entries: [] }
  return { available: true, ...await readTrace(kv, memberId) }
}

export async function changeProductTrace(kv: KeyValue, memberId: string, action: unknown) {
  await withKeyLock(productSettingsKey(memberId), async () => {
    const current = await getProductTrace(kv, memberId)
    if (!current.available) return
    const state = { expiresAt: current.expiresAt, entries: current.entries }
    if (action === 'enable') state.expiresAt = Date.now() + 3600_000
    if (action === 'disable') state.expiresAt = 0
    if (action === 'clear') state.entries = []
    await kv.setItem(productTraceKey(memberId), encryptSecret(JSON.stringify(state)))
  })
  return getProductTrace(kv, memberId)
}

/** Called while the tenant settings lock is held; records only test-portal protocol text. */
export async function recordProductTrace(kv: KeyValue, memberId: string, id: string, category: string, raw: string) {
  const current = await getProductTrace(kv, memberId)
  if (!current.available || current.expiresAt <= Date.now()) return
  const parsed = JSON.parse(raw) as Record<string, unknown>
  const request: Record<string, string> = {}
  for (const key of ['prompt', 'payload_role', 'payload_provider', 'payload_prompt_text', 'payload_raw']) {
    const value = parsed[key]
    if (typeof value === 'string') request[key] = value
      .replace(/https?:\/\/[^\s<>"']+/gi, '[URL]')
      .replace(/\bBearer\s+[^\s<>"']+/gi, 'Bearer [скрыто]')
      .replace(/\bsk-[A-Za-z0-9_-]{12,}/g, '[скрыто]')
      .slice(0, 32_000)
  }
  const entries = [{ id, at: Date.now(), category, request }, ...current.entries].slice(0, 20)
  await kv.setItem(productTraceKey(memberId), encryptSecret(JSON.stringify({ expiresAt: current.expiresAt, entries })))
}
