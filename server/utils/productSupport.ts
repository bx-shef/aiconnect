import { crc32 } from 'node:zlib'
import { randomUUID } from 'node:crypto'
import { discardSupportProof, registerSupportProof } from './supportProof'
import { productSupportCredentials } from './productLicense'
import { productJobSummary } from './productQueue'
import { SettingsError, readSmallJson } from './productProvider'
import type { KeyValue } from './tokenStore'

/** Minimal ZIP containing a single diagnostic JSON file, with no prompts, keys or tokens. */
function diagnosticZip(data: unknown): Buffer {
  const file = Buffer.from(JSON.stringify(data, null, 2))
  const name = Buffer.from('diagnostic.json')
  const crc = crc32(file)
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50)
  local.writeUInt16LE(20, 4)
  local.writeUInt32LE(crc, 14)
  local.writeUInt32LE(file.length, 18)
  local.writeUInt32LE(file.length, 22)
  local.writeUInt16LE(name.length, 26)
  const central = Buffer.alloc(46)
  central.writeUInt32LE(0x02014b50)
  central.writeUInt16LE(20, 4)
  central.writeUInt16LE(20, 6)
  central.writeUInt32LE(crc, 16)
  central.writeUInt32LE(file.length, 20)
  central.writeUInt32LE(file.length, 24)
  central.writeUInt16LE(name.length, 28)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(1, 8)
  end.writeUInt16LE(1, 10)
  end.writeUInt32LE(central.length + name.length, 12)
  end.writeUInt32LE(local.length + name.length + file.length, 16)
  return Buffer.concat([local, name, file, central, name, end])
}

export async function sendProductSupport(kv: KeyValue, memberId: string, userId: number, input: unknown) {
  const body = input as { summary?: unknown, requestId?: unknown } | null
  if (!body || typeof body.summary !== 'string' || !body.summary.trim() || body.summary.length > 2000
    || typeof body.requestId !== 'string' || !/^[A-Za-z0-9-]{16,64}$/.test(body.requestId)) {
    throw new SettingsError(400, 'Опишите проблему (до 2000 символов).')
  }
  const credentials = await productSupportCredentials(kv, memberId)
  const jobs = await productJobSummary(kv, memberId)
  const version = /^[a-f0-9]{40}$/i.test(process.env.COMMIT_SHA ?? '') ? process.env.COMMIT_SHA!.slice(0, 7) : 'local'
  const archive = diagnosticZip({ domain: credentials.domain, version, jobs: jobs.slice(0, 20) })
  const hosted = !('key' in credentials)
  const raw = JSON.stringify({ ...credentials, ...(hosted ? { hosted_nonce: randomUUID() } : {}), module: 'shef.aiconnect', version, versions: { 'shef.aiconnect': version }, summary: body.summary.trim(),
    idempotency_key: body.requestId, sender: { role: 'admin', id: userId }, archive: archive.toString('base64') })
  if (hosted && Buffer.byteLength(raw) > 32768) throw new SettingsError(413, 'Обращение слишком большое.')
  const proof = hosted ? registerSupportProof(raw) : undefined
  try {
    const response = await fetch('https://license.bx-shef.by/api/v1/support', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20_000), headers: { 'Content-Type': 'application/json' },
      body: raw
    })
    const result = await readSmallJson(response) as { ticket?: unknown } | null
    if (!response.ok || typeof result?.ticket !== 'string' || !/^S-[\d-]+$/.test(result.ticket)) {
      throw new SettingsError(503, 'Сервер поддержки не принял обращение. Свяжитесь с разработчиком.')
    }
    return { ticket: result.ticket }
  } finally {
    if (proof) discardSupportProof(proof)
  }
}
