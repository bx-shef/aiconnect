import { generateKeyPairSync, sign } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { changeProductLicense, evaluateLicense, licenseFingerprint, productAgreement, requireProductLicense } from '../../server/utils/productLicense'
import { changeProductTrace, getProductTrace, recordProductTrace } from '../../server/utils/productTrace'
import { productTraceKey, removePortal, saveInstall, type KeyValue } from '../../server/utils/tokenStore'

const data = new Map<string, unknown>()
const kv: KeyValue = {
  getItem: async key => data.get(key) ?? null,
  setItem: async (key, value) => void data.set(key, value),
  removeItem: async key => void data.delete(key)
}
const host = 'one.bitrix24.ru'

beforeEach(async () => {
  data.clear()
  vi.stubEnv('B24_TOKEN_ENC_KEY', 'a'.repeat(64))
  await saveInstall(kv, { memberId: 'one', domain: host, accessToken: 'AT', refreshToken: 'RT', expiresIn: 3600, applicationToken: 'app' })
})
afterEach(() => vi.unstubAllEnvs())

it('verifies the signature, product, portal binding and expiry', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const keys = { test: publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64') }
  const issue = (product = 'shef.aiconnect') => {
    const payload = { kid: 'test', v: 1, product, domain: host, fp: licenseFingerprint('one', host), expires_at: null, valid_until: 2000 }
    const prefix = 'BXL1.' + Buffer.from(JSON.stringify(payload)).toString('base64url')
    return prefix + '.' + sign(null, Buffer.from(prefix), privateKey).toString('base64url')
  }
  expect(evaluateLicense(issue(), 'one', host, 1000, keys).mode).toBe('active')
  expect(evaluateLicense(issue(), 'two', host, 1000, keys).mode).toBe('invalid')
  expect(evaluateLicense(issue('shef.toolsai'), 'one', host, 1000, keys).mode).toBe('invalid')
  expect(evaluateLicense(issue(), 'one', host, 2000, keys).mode).toBe('expired')
})

it('denies calls without a license when required, including invalid configuration', async () => {
  vi.stubEnv('AICONNECT_LICENSE_REQUIRED', 'true')
  await expect(requireProductLicense(kv, 'one')).rejects.toMatchObject({ status: 403 })
  vi.stubEnv('AICONNECT_LICENSE_REQUIRED', 'typo')
  await expect(requireProductLicense(kv, 'one')).rejects.toMatchObject({ status: 403 })
  vi.stubEnv('AICONNECT_LICENSE_REQUIRED', '0')
  await expect(requireProductLicense(kv, 'one')).resolves.toBeUndefined()
})

it('records only after explicit activation on an installed portal, encrypts at rest, and clears on uninstall', async () => {
  const raw = JSON.stringify({ prompt: 'real prompt https://portal.example/secret Bearer TOKEN', auth: { token: 'SECRET' } })
  await recordProductTrace(kv, 'one', 'id', 'text', raw)
  expect((await getProductTrace(kv, 'one')).entries).toEqual([])
  await changeProductTrace(kv, 'one', 'enable')
  await recordProductTrace(kv, 'one', 'id', 'text', raw)
  expect((await getProductTrace(kv, 'one')).entries[0]?.request).toEqual({ prompt: 'real prompt [URL] Bearer [скрыто]' })
  expect(JSON.stringify(data.get(productTraceKey('one')))).not.toContain('real prompt')
  await recordProductTrace(kv, 'one', 'mail', 'text', JSON.stringify({ prompt: 'Write to sample@example.com please' }))
  const masked = (await getProductTrace(kv, 'one')).entries[0]?.request.prompt
  expect(masked).toContain('Write to')
  expect(masked).not.toContain('sample@example.com')
  await changeProductTrace(kv, 'one', 'disable')
  await recordProductTrace(kv, 'one', 'id2', 'text', raw)
  expect((await getProductTrace(kv, 'one')).entries).toHaveLength(2)
  await removePortal(kv, 'one')
  expect(data.has(productTraceKey('one'))).toBe(false)
})

it('shows the published agreement version and sends exactly the version accepted by the administrator', async () => {
  const send = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', send)
  try {
    send.mockResolvedValueOnce(new Response(null, { status: 404 }))
    expect(await productAgreement()).toEqual({ agreementReady: false })
    send.mockResolvedValueOnce(Response.json({ product: 'shef.aiconnect', documents_ready: true, eula_version: '2026-12-22' }))
    expect(await productAgreement()).toEqual({ agreementReady: true, agreementVersion: '2026-12-22' })
    await expect(changeProductLicense(kv, 'one', 42, { action: 'activate', key: 'test', accepted: true })).rejects.toMatchObject({ status: 400 })
    send.mockResolvedValueOnce(Response.json({ ok: false }, { status: 409 }))
    await expect(changeProductLicense(kv, 'one', 42, { action: 'activate', key: 'test', accepted: true, agreementVersion: '2026-12-22' })).rejects.toBeDefined()
    expect(JSON.parse(String(send.mock.calls.at(-1)?.[1]?.body)).eula).toEqual({ accepted: true, by: 'id 42', version: '2026-12-22' })
  } finally {
    vi.unstubAllGlobals()
  }
})
