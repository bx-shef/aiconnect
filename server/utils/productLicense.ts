import { createHash, createPublicKey, verify } from 'node:crypto'
import { decryptSecret, encryptSecret } from './secretCrypto'
import { getPortal, productLicenseKey, productSettingsKey, type KeyValue } from './tokenStore'
import { withKeyLock } from './keyLock'
import { readSmallJson, SettingsError } from './productProvider'

export const LICENSE_PRODUCT = 'shef.aiconnect'
const PUBLIC_KEYS: Record<string, string> = {
  d4fcbc5d: 'hgUplPT/yQXutIb3OUiJfTFGIns6lsIvI586SqC/zwU='
}
const MAJOR = 1
const SERVER = 'https://license.bx-shef.by'

interface LicenseRecord {
  certificate?: string
  keyEnc?: string
  attemptAt?: number
  renewedAt?: number
  agreementPending?: string
}

export function licenseFingerprint(memberId: string, domain: string): string {
  const host = domain.toLowerCase().replace(/\.$/, '').replace(/^www\./, '')
  return createHash('sha256').update(`bxl-fp-v2|install|${memberId}|${host}`).digest('hex')
}

export function evaluateLicense(certificate: string | undefined, memberId: string, domain: string, now = Math.floor(Date.now() / 1000), keys = PUBLIC_KEYS) {
  if (!certificate) return { mode: 'none' as const }
  try {
    const parts = certificate.split('.')
    if (parts.length !== 3 || parts[0] !== 'BXL1' || !parts[1] || !parts[2] || !/^[\w-]+$/.test(parts[1]) || !/^[\w-]+$/.test(parts[2])) return { mode: 'invalid' as const }
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as Record<string, unknown>
    const raw = typeof payload?.kid === 'string' && Object.hasOwn(keys, payload.kid) ? Buffer.from(keys[payload.kid]!, 'base64') : null
    const signature = Buffer.from(parts[2], 'base64url')
    if (!raw || raw.length !== 32 || signature.length !== 64) return { mode: 'invalid' as const }
    const key = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw]), format: 'der', type: 'spki' })
    if (!verify(null, Buffer.from(`BXL1.${parts[1]}`), key, signature) || payload.v !== 1 || payload.product !== LICENSE_PRODUCT
      || payload.fp !== licenseFingerprint(memberId, domain) || typeof payload.domain !== 'string'
      || payload.domain.toLowerCase().replace(/\.$/, '').replace(/^www\./, '') !== domain.toLowerCase().replace(/\.$/, '').replace(/^www\./, '')
      || (payload.max_major != null && (typeof payload.max_major !== 'number' || MAJOR > payload.max_major))
      || (payload.expires_at !== null && typeof payload.expires_at !== 'number') || typeof payload.valid_until !== 'number') return { mode: 'invalid' as const }
    const expiresAt = payload.expires_at as number | null
    const validUntil = payload.valid_until
    const mode = now >= validUntil || (expiresAt !== null && now >= expiresAt) ? 'expired' as const : 'active' as const
    return { mode, expiresAt, validUntil, type: typeof payload.type === 'string' ? payload.type : '' }
  } catch {
    return { mode: 'invalid' as const }
  }
}

async function record(kv: KeyValue, memberId: string): Promise<LicenseRecord> {
  return (await kv.getItem(productLicenseKey(memberId)) as LicenseRecord | null) ?? {}
}

export function licenseRequired(): boolean {
  const value = (process.env.AICONNECT_LICENSE_REQUIRED ?? '').trim().toLowerCase()
  return !['', '0', 'false'].includes(value)
}

export async function getProductLicense(kv: KeyValue, memberId: string) {
  const portal = await getPortal(kv, memberId)
  if (!portal) throw new SettingsError(409, 'Установка портала не подтверждена.')
  const saved = await record(kv, memberId)
  return {
    ...evaluateLicense(saved.certificate, memberId, portal.domain),
    required: licenseRequired(),
    fingerprint: licenseFingerprint(memberId, portal.domain),
    hasKey: Boolean(saved.keyEnc),
    agreementUrl: `${SERVER}/eula/${LICENSE_PRODUCT}`,
    agreementPending: saved.agreementPending,
    renewedAt: saved.renewedAt
  }
}

async function exchange(kv: KeyValue, memberId: string, action: 'activate' | 'renew' | 'rebind' | 'accept', key: string, userId?: number, agreementVersion?: string) {
  const portal = await getPortal(kv, memberId)
  if (!portal) throw new SettingsError(409, 'Установка портала не подтверждена.')
  const prior = await record(kv, memberId)
  await kv.setItem(productLicenseKey(memberId), { ...prior, attemptAt: Date.now() })
  let response: Response
  try {
    response = await fetch(`${SERVER}/api/v1/${action}`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000), headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ product: LICENSE_PRODUCT, key, fp: licenseFingerprint(memberId, portal.domain), fp_ver: 2, domain: portal.domain, version: '1.0.0',
        ...(userId ? { eula: { accepted: true, by: `id ${userId}`, version: agreementVersion } } : {}) })
    })
  } catch {
    throw new SettingsError(503, 'Сервер лицензий недоступен.')
  }
  const data = await readSmallJson(response) as { ok?: unknown, certificate?: unknown, eula_pending?: { version?: unknown } } | null
  if (!response.ok || data?.ok !== true || typeof data.certificate !== 'string') {
    throw new SettingsError(response.status === 404 ? 409 : 400, 'Сервер лицензий не принял запрос. Проверьте ключ и регистрацию продукта AI Connect.')
  }
  if (evaluateLicense(data.certificate, memberId, portal.domain).mode !== 'active') {
    throw new SettingsError(400, 'Сертификат не подтверждает действующую лицензию AI Connect на этом портале.')
  }
  if (!await getPortal(kv, memberId)) throw new SettingsError(409, 'Установка удалена.')
  await kv.setItem(productLicenseKey(memberId), {
    certificate: data.certificate, keyEnc: encryptSecret(key), attemptAt: Date.now(), renewedAt: Date.now(),
    agreementPending: typeof data.eula_pending?.version === 'string' ? data.eula_pending.version : undefined
  })
}

export async function changeProductLicense(kv: KeyValue, memberId: string, userId: number, input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new SettingsError(400, 'Укажите действие.')
  const body = input as Record<string, unknown>
  const agreementVersion = typeof body.agreementVersion === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.agreementVersion) ? body.agreementVersion : undefined
  await withKeyLock(productSettingsKey(memberId), async () => {
    const portal = await getPortal(kv, memberId)
    if (!portal) throw new SettingsError(409, 'Установка портала не подтверждена.')
    const saved = await record(kv, memberId)
    if (body.action === 'install') {
      if (typeof body.certificate !== 'string' || body.certificate.length > 16000 || evaluateLicense(body.certificate.trim(), memberId, portal.domain).mode !== 'active') {
        throw new SettingsError(400, 'Проверьте сертификат лицензии.')
      }
      await kv.setItem(productLicenseKey(memberId), { certificate: body.certificate.trim(), renewedAt: Date.now() })
    } else if (body.action === 'activate' || body.action === 'rebind') {
      if (typeof body.key !== 'string' || !body.key.trim() || body.key.length > 512 || body.accepted !== true || !agreementVersion) throw new SettingsError(400, 'Введите ключ и примите действующую редакцию соглашения.')
      await exchange(kv, memberId, body.action, body.key.trim(), userId, agreementVersion)
    } else if (body.action === 'accept' && body.accepted === true && saved.keyEnc && agreementVersion) {
      await exchange(kv, memberId, 'accept', decryptSecret(saved.keyEnc), userId, agreementVersion)
    } else if (body.action === 'renew' && saved.keyEnc) await exchange(kv, memberId, 'renew', decryptSecret(saved.keyEnc))
    else throw new SettingsError(400, 'Сначала активируйте лицензию.')
  })
  return getProductLicense(kv, memberId)
}

/** Settings stay accessible. Only calls to paid services are gated. */
export async function requireProductLicense(kv: KeyValue, memberId: string) {
  if (!licenseRequired()) return
  const saved = await record(kv, memberId)
  if (saved.keyEnc && Date.now() - (saved.renewedAt ?? 0) > 20 * 3600_000 && Date.now() - (saved.attemptAt ?? 0) > 3600_000) {
    try {
      await withKeyLock(productSettingsKey(memberId), async () => {
        const current = await record(kv, memberId)
        if (current.keyEnc && Date.now() - (current.renewedAt ?? 0) > 20 * 3600_000 && Date.now() - (current.attemptAt ?? 0) > 3600_000) {
          await exchange(kv, memberId, 'renew', decryptSecret(current.keyEnc))
        }
      })
    } catch { /* a valid saved certificate remains usable */ }
  }
  if ((await getProductLicense(kv, memberId)).mode !== 'active') throw new SettingsError(403, 'Активируйте лицензию AI Connect в настройках.')
}

export async function productSupportCredentials(kv: KeyValue, memberId: string) {
  const portal = await getPortal(kv, memberId)
  const saved = await record(kv, memberId)
  if (!portal) throw new SettingsError(409, 'Установка портала не подтверждена.')
  const base = { fp: licenseFingerprint(memberId, portal.domain), domain: portal.domain, product: LICENSE_PRODUCT }
  if (saved.keyEnc && evaluateLicense(saved.certificate, memberId, portal.domain).mode === 'active') {
    return { ...base, key: decryptSecret(saved.keyEnc) }
  }
  return base
}

export async function productAgreement() {
  try {
    const response = await fetch(`${SERVER}/api/v1/product/${LICENSE_PRODUCT}`, { redirect: 'error', signal: AbortSignal.timeout(3000) })
    if (!response.ok) return { agreementReady: false }
    const data = await readSmallJson(response) as { product?: unknown, eula_version?: unknown, documents_ready?: unknown } | null
    if (data?.product === LICENSE_PRODUCT && data.documents_ready === true && typeof data.eula_version === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(data.eula_version)) {
      return { agreementReady: true, agreementVersion: data.eula_version }
    }
  } catch { /* the licensing server may be unavailable */ }
  return { agreementReady: false }
}
