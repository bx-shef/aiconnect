import { createHmac, timingSafeEqual } from 'node:crypto'

/** Categories accepted by `ai.engine.register` (docs; `vision` confirmed on the test portal). */
export const ENGINE_CATEGORIES = ['text', 'image', 'audio', 'call', 'vision', 'classify'] as const
export type EngineCategory = typeof ENGINE_CATEGORIES[number]

export function isEngineCategory(value: unknown): value is EngineCategory {
  return typeof value === 'string' && (ENGINE_CATEGORIES as readonly string[]).includes(value)
}

/**
 * Portal segment of completions_url: `<member_id>.<signature>`. The signature is an HMAC of the
 * member_id with a key derived from B24_TOKEN_ENC_KEY, so nobody can forge a URL for someone
 * else's portal, and the request body (whose `auth` shape is still unmeasured) is not trusted to
 * say which portal it came from.
 */
type ProductScope = 'product-text' | 'product-audio' | 'product-call'

export function portalSegment(memberId: string, encKey: Buffer, scope?: ProductScope): string {
  return `${memberId.toLowerCase()}.${signature(memberId, encKey, scope)}`
}

function signature(memberId: string, encKey: Buffer, scope?: ProductScope): string {
  const context = scope ? `${scope}:` : ''
  return createHmac('sha256', encKey).update(`aiconnect-engine:${context}${memberId.toLowerCase()}`).digest('base64url').slice(0, 22)
}

/** member_id from a valid portal segment; `null` for a malformed or forged one. */
export function memberIdFromSegment(segment: string, encKey: Buffer, scope?: ProductScope): string | null {
  const m = /^([0-9a-z]{1,64})\.([\w-]{22})$/i.exec(segment ?? '')
  if (!m) return null
  const expected = Buffer.from(signature(m[1]!, encKey, scope))
  const actual = Buffer.from(m[2]!)
  return expected.length === actual.length && timingSafeEqual(expected, actual) ? m[1]!.toLowerCase() : null
}
