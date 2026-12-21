import { SettingsError, readSmallJson } from './productProvider'

const MAX_AUDIO_BYTES = 25 * 1024 * 1024
export const MODEL_TEST_AUDIO_BYTES = 320 * 1024
const FORMATS: Record<string, string> = {
  mp3: 'audio/mpeg', mp4: 'audio/mp4', m4a: 'audio/mp4', wav: 'audio/wav',
  ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', webm: 'audio/webm',
  mka: 'audio/x-matroska', mkv: 'video/x-matroska', flac: 'audio/flac', aac: 'audio/aac'
}

export interface AudioFile {
  bytes: Uint8Array<ArrayBuffer>
  mime: string
  extension: string
}

/** Endpoint supplied by the operator; may contain a stand access token in its path. */
export function standAsrUrl(): string {
  try {
    const url = new URL(process.env.AICONNECT_STAND_ASR_URL ?? '')
    if (url.protocol === 'https:' && !url.username && !url.password && !url.hash && !url.search && (!url.port || url.port === '443')) {
      return url.toString().replace(/\/+$/, '')
    }
  } catch { /* generic configuration error below */ }
  throw new SettingsError(503, 'Сервер распознавания речи не настроен.')
}

export function validateMediaUrl(raw: unknown, portalDomain: string): string {
  if (typeof raw !== 'string' || raw.length > 4096) throw new SettingsError(400, 'Invalid audio URL')
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new SettingsError(400, 'Invalid audio URL')
  }
  const hosts = new Set(['cdn-ru.bitrix24.ru', portalDomain.toLowerCase(), ...(process.env.AICONNECT_MEDIA_HOSTS ?? '').split(',').map(host => host.trim().toLowerCase()).filter(Boolean)])
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || (url.port && url.port !== '443') || !hosts.has(url.hostname.toLowerCase())) {
    throw new SettingsError(400, 'Audio host not allowed')
  }
  return url.toString()
}

function audioFormat(extension: string, mime: string): { extension: string, mime: string } {
  const ext = extension.toLowerCase().replace(/^\./, '')
  const type = mime.toLowerCase().split(';', 1)[0]!.trim().replace('audio/x-wav', 'audio/wav')
  if (Object.hasOwn(FORMATS, ext)) return { extension: ext, mime: FORMATS[ext]! }
  const entry = Object.entries(FORMATS).find(([, value]) => value === type)
  if (!entry) throw new SettingsError(400, 'Unsupported audio format')
  return { extension: entry[0], mime: entry[1] }
}

function validAudioContainer(bytes: Uint8Array, extension: string): boolean {
  const starts = (text: string, offset = 0) => bytes.length >= offset + text.length
    && [...text].every((char, index) => bytes[offset + index] === char.charCodeAt(0))
  switch (extension) {
    case 'wav': return (starts('RIFF') || starts('RF64')) && starts('WAVE', 8)
    case 'mp3': return starts('ID3') || (bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0)
    case 'aac': return bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xf6) === 0xf0
    case 'm4a':
    case 'mp4': return starts('ftyp', 4)
    case 'ogg':
    case 'oga':
    case 'opus': return starts('OggS')
    case 'flac': return starts('fLaC')
    case 'webm':
    case 'mka':
    case 'mkv': return bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3
    default: return false
  }
}

function mediaSignal(maxMs: number, deadline?: number): AbortSignal {
  const budget = deadline === undefined ? maxMs : Math.min(maxMs, deadline - Date.now() - 5000)
  if (budget <= 0) throw new SettingsError(408, 'Audio job deadline')
  return AbortSignal.timeout(budget)
}

/** Download only a measured CDN or the verified portal; every redirect is checked separately. */
export async function downloadAudio(url: string, portalDomain: string, extension: string, mime: string, send = fetch, deadline?: number): Promise<AudioFile> {
  let target = validateMediaUrl(url, portalDomain)
  const signal = mediaSignal(120_000, deadline)
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await send(target, { redirect: 'manual', signal })
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel().catch(() => {})
      const location = response.headers.get('location')
      if (!location) throw new SettingsError(502, 'Audio redirect missing')
      target = validateMediaUrl(new URL(location, target).toString(), portalDomain)
      continue
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => {})
      throw new SettingsError(502, 'Audio download failed')
    }
    const type = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() ?? ''
    const length = Number(response.headers.get('content-length'))
    if (length > MAX_AUDIO_BYTES || (type && !type.startsWith('audio/') && !['application/octet-stream', 'video/mp4', 'video/webm'].includes(type))) {
      await response.body.cancel().catch(() => {})
      throw new SettingsError(413, 'Audio format or size rejected')
    }
    let format: { extension: string, mime: string }
    try {
      format = audioFormat(extension, mime || type)
    } catch (error) {
      await response.body.cancel().catch(() => {})
      throw error
    }
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > MAX_AUDIO_BYTES) throw new SettingsError(413, 'Audio file exceeds 25 MB')
        chunks.push(value)
      }
    } finally {
      await reader.cancel().catch(() => {})
    }
    if (!size) throw new SettingsError(400, 'Empty audio file')
    const bytes = new Uint8Array(size)
    let offset = 0
    for (const chunk of chunks) {
      bytes.set(chunk, offset)
      offset += chunk.byteLength
    }
    if (!validAudioContainer(bytes, format.extension)) throw new SettingsError(400, 'Unsupported audio container')
    return { bytes, ...format }
  }
  throw new SettingsError(502, 'Audio redirect limit')
}

export function testAudioFile(raw: unknown, extension: unknown): AudioFile {
  if (typeof raw !== 'string' || typeof extension !== 'string' || raw.length > Math.ceil(MODEL_TEST_AUDIO_BYTES / 3) * 4
    || !/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) throw new SettingsError(400, 'Выберите короткий аудиофайл до 320 КБ.')
  const data = Buffer.from(raw, 'base64')
  if (!data.length || data.length > MODEL_TEST_AUDIO_BYTES) throw new SettingsError(400, 'Выберите короткий аудиофайл до 320 КБ.')
  const format = audioFormat(extension, '')
  if (!validAudioContainer(data, format.extension)) throw new SettingsError(400, 'Неподдерживаемый формат аудиозаписи.')
  return { bytes: Uint8Array.from(data), ...format }
}

/** Stand-compatible transcription endpoint; the real audio is sent only to the approved operator endpoint. */
export async function transcribeAudio(baseUrl: string, key: string, model: string, file: AudioFile, language: string, send = fetch, deadline = Date.now() + 65_000): Promise<string> {
  const form = new FormData()
  form.set('file', new Blob([file.bytes], { type: file.mime }), `recording.${file.extension}`)
  form.set('model', model)
  form.set('response_format', 'verbose_json')
  const labels: Record<string, string> = { 'Русский': 'ru', 'English': 'en', 'Беларуская': 'be', 'Беларуская мова': 'be' }
  const code = labels[language] ?? (/^[a-z]{2}$/.test(language) ? language : '')
  if (code) form.set('language', code)
  const response = await send(`${baseUrl}/audio/transcriptions`, {
    method: 'POST', redirect: 'error', signal: mediaSignal(600_000, deadline),
    headers: { Authorization: `Bearer ${key}` }, body: form
  })
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    throw new SettingsError(response.status, `ASR HTTP ${response.status}`)
  }
  const body = await readSmallJson(response, 4 * 1024 * 1024) as { text?: unknown } | null
  if (typeof body?.text !== 'string' || !body.text.trim()) throw new SettingsError(502, 'ASR returned no text')
  return body.text.trim().split(key).join('[скрыто]')
}
