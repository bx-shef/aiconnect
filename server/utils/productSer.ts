import { providerBaseUrl, readSmallJson, SettingsError } from './productProvider'
import { checkedAudioFile, type AudioFile } from './productMedia'

const labels = {
  neutral: 'спокойствие', anger: 'злость', happiness: 'радость',
  sadness: 'грусть', fear: 'тревога', enthusiasm: 'воодушевление', surprise: 'удивление'
} as const

export const MAX_SER_BYTES = 10 * 1024 * 1024
export const MAX_SER_SECONDS = 30
const MAX_SER_RESPONSE_BYTES = 65_536

export function serAvailable(): boolean {
  return process.env.AICONNECT_SER_ENABLED === '1'
}

/** SER needs its own exact allowlist and independently configured HTTPS bearer endpoint. */
export function serProviderUrl(value: string): string {
  const approved = providerBaseUrl('custom', value, process.env.AICONNECT_SER_URLS ?? '')
  const url = new URL(approved)
  if (url.protocol !== 'https:' || (url.port && url.port !== '443') || !url.pathname.endsWith('/v1')) {
    throw new SettingsError(400, 'Укажите разрешённый HTTPS-адрес SER с путём /v1.')
  }
  return approved
}

export function serModelName(value: string): string {
  if (!/^[a-zA-Z0-9_. /-]{1,80}$/.test(value)) throw new SettingsError(400, 'Проверьте идентификатор модели SER.')
  return value
}

function number(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function score(value: unknown): value is { emotion: string, score: number } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const entry = value as Record<string, unknown>
  return typeof entry.emotion === 'string' && number(entry.score) && entry.score <= 1
}

export function canSendSer(file: AudioFile, duration: number | undefined): boolean {
  return number(duration) && duration > 0 && duration <= MAX_SER_SECONDS
    && file.bytes.length > 0 && file.bytes.length <= MAX_SER_BYTES
    && ['wav', 'mp3', 'ogg', 'oga', 'opus', 'mp4', 'm4a', 'webm'].includes(file.extension)
}

interface SerLabel {
  label: typeof labels[keyof typeof labels]
  model: string
}

function readSerLabel(value: unknown, expectedModel: string): SerLabel | null {
  if (!score(value)) return null
  const data = value as unknown as Record<string, unknown>
  if (typeof data.uncertain !== 'boolean' || data.uncertain
    || data.model !== expectedModel
    || typeof data.revision !== 'string' || !data.revision
    || !Array.isArray(data.scores) || !number(data.duration_ms) || data.duration_ms <= 0 || data.duration_ms > 30_000
    || !number(data.inference_ms) || !Object.hasOwn(labels, value.emotion) || value.score <= 0) return null

  const seen = new Set<string>()
  let found = false
  for (const item of data.scores) {
    if (!score(item) || seen.has(item.emotion)) return null
    seen.add(item.emotion)
    if (item.emotion === value.emotion) found = item.score === value.score
    else if (item.score >= value.score) return null
  }
  if (!found) return null
  return { label: labels[value.emotion as keyof typeof labels], model: expectedModel }
}

/** Only a validated, downloaded media file; never its source URL, transcript or ASR credential. */
export async function recognizeSer(baseUrl: string, key: string, model: string, file: AudioFile, duration: number | undefined, budget: number, send: typeof fetch = fetch): Promise<SerLabel | null> {
  if (!serAvailable() || !canSendSer(file, duration) || budget <= 0 || !/^[\x21-\x7e]+$/.test(key)) return null
  try {
    const url = serProviderUrl(baseUrl)
    const expectedModel = serModelName(model)
    const checked = checkedAudioFile(file.bytes, file.extension, file.mime)
    const form = new FormData()
    form.set('file', new Blob([checked.bytes], { type: checked.mime }), 'message.' + checked.extension)
    const response = await send(url + '/audio/emotions', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(Math.min(5000, budget)),
      headers: { Authorization: 'Bearer ' + key }, body: form
    })
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => {})
      return null
    }
    return readSerLabel(await readSmallJson(response, MAX_SER_RESPONSE_BYTES), expectedModel)
  } catch {
    return null
  }
}
