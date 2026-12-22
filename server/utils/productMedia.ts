import { SettingsError, readSmallJson, providerBaseUrl } from './productProvider'

export const MAX_AUDIO_BYTES = 25 * 1024 * 1024
export const MODEL_TEST_SAMPLE_BYTES = 320 * 1024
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
function operatorMediaUrl(value: string | undefined, errorMessage: string, status = 503): string {
  try {
    const url = new URL(value ?? '')
    if (url.protocol === 'https:' && !url.username && !url.password && !url.hash && !url.search && (!url.port || url.port === '443')) {
      return url.toString().replace(/\/+$/, '')
    }
  } catch { /* generic configuration error below */ }
  throw new SettingsError(status, errorMessage)
}

export function standAsrUrl(): string {
  return operatorMediaUrl(process.env.AICONNECT_STAND_ASR_URL, 'Сервер распознавания речи не настроен.')
}

export function standExtractUrl(): string {
  return operatorMediaUrl(process.env.AICONNECT_STAND_EXTRACT_URL, 'Сервер разбора файлов не настроен.')
}

/** Media uses the same exact endpoint allowlist as custom text connections.
 * Legacy operator endpoints remain approved for their respective category. */
export function mediaProviderUrl(provider: 'standAsr' | 'standExtract', value?: string): string {
  const legacy = provider === 'standAsr' ? process.env.AICONNECT_STAND_ASR_URL : process.env.AICONNECT_STAND_EXTRACT_URL
  if (!value) return provider === 'standAsr' ? standAsrUrl() : standExtractUrl()
  const url = operatorMediaUrl(value, 'Укажите корректный HTTPS-адрес API.', 400)
  let legacyUrl = ''
  try {
    legacyUrl = operatorMediaUrl(legacy, '')
  } catch { /* No usable fallback. */ }
  return url === legacyUrl ? url : providerBaseUrl('custom', url)
}

/** Operator URLs can contain a path capability; suppress accidental echo in diagnostic or ASR results. */
export function redactMediaSecrets(text: string, key: string, baseUrl: string): string {
  const publicParts = new Set(['v1', 'v2', 'api', 'models-ai', 'asr', 'extract', 'audio', 'transcriptions'])
  const secrets = [key, baseUrl]
  try {
    for (const part of new URL(baseUrl).pathname.split('/')) {
      if (!part || publicParts.has(part.toLowerCase())) continue
      secrets.push(part, decodeURIComponent(part))
    }
  } catch { /* the literal URL and key are still removed */ }
  return [...new Set(secrets.filter(Boolean))].sort((a, b) => b.length - a.length)
    .reduce((result, secret) => result.split(secret).join('[скрыто]'), text)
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

export function checkedAudioFile(bytes: Uint8Array<ArrayBuffer>, extension: string, mime: string): AudioFile {
  const format = audioFormat(extension, mime)
  if (!bytes.length || bytes.byteLength > MAX_AUDIO_BYTES || !validAudioContainer(bytes, format.extension)) {
    throw new SettingsError(400, 'Unsupported audio container or size')
  }
  return { bytes, ...format }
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
export async function downloadRecording(url: string, portalDomain: string, allowArchive: boolean, send = fetch, deadline?: number): Promise<{ bytes: Uint8Array<ArrayBuffer>, mime: string }> {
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
    const accepted = type.startsWith('audio/') || ['application/octet-stream', 'video/mp4', 'video/webm', 'video/x-matroska'].includes(type)
      || (allowArchive && ['application/zip', 'application/x-zip-compressed'].includes(type))
    if (length > MAX_AUDIO_BYTES || (type && !accepted)) {
      await response.body.cancel().catch(() => {})
      throw new SettingsError(413, 'Audio format or size rejected')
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
    return { bytes, mime: type }
  }
  throw new SettingsError(502, 'Audio redirect limit')
}

export async function downloadAudio(url: string, portalDomain: string, extension: string, mime: string, send = fetch, deadline?: number): Promise<AudioFile> {
  const recording = await downloadRecording(url, portalDomain, false, send, deadline)
  return checkedAudioFile(recording.bytes, extension, mime || recording.mime)
}

export function decodeTestSample(raw: unknown): Uint8Array<ArrayBuffer> {
  if (typeof raw !== 'string' || raw.length > Math.ceil(MODEL_TEST_SAMPLE_BYTES / 3) * 4
    || !/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) throw new SettingsError(400, 'Выберите тестовый файл до 320 КБ.')
  const data = Buffer.from(raw, 'base64')
  if (!data.length || data.length > MODEL_TEST_SAMPLE_BYTES) throw new SettingsError(400, 'Выберите тестовый файл до 320 КБ.')
  return Uint8Array.from(data)
}

export function testAudioFile(raw: unknown, extension: unknown): AudioFile {
  if (typeof extension !== 'string') throw new SettingsError(400, 'Выберите короткий аудиофайл до 320 КБ.')
  return checkedAudioFile(decodeTestSample(raw), extension, '')
}

export interface RecognitionResult {
  text: string
  duration?: number
  language?: string
  segments: { text: string, start: number, end: number }[]
}

/** Stand-compatible transcription endpoint, preserving the timestamps needed by call tracks. */
export async function recognizeAudio(baseUrl: string, key: string, model: string, file: AudioFile, language: string, send = fetch, deadline = Date.now() + 65_000): Promise<RecognitionResult | null> {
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
    if (response.status === 422) {
      const error = await readSmallJson(response) as { error?: { code?: unknown } } | null
      if (error?.error?.code === 'no_speech') return null
    }
    await response.body?.cancel().catch(() => {})
    throw new SettingsError(response.status, `ASR HTTP ${response.status}`)
  }
  const body = await readSmallJson(response, 4 * 1024 * 1024) as { text?: unknown, language?: unknown, duration?: unknown, segments?: unknown } | null
  const clean = (value: string) => redactMediaSecrets(value.trim(), key, baseUrl)
  const segments: RecognitionResult['segments'] = Array.isArray(body?.segments)
    ? body.segments.flatMap((item) => {
        if (!item || typeof item.text !== 'string' || !item.text.trim() || !Number.isFinite(item.start) || !Number.isFinite(item.end)
          || item.start < 0 || item.end < item.start) return []
        return [{ text: clean(item.text), start: item.start as number, end: item.end as number }]
      })
    : []
  const text = typeof body?.text === 'string' ? clean(body.text) : ''
  if (!text && !segments.length) throw new SettingsError(502, 'ASR returned no text')
  return {
    text,
    segments,
    duration: typeof body?.duration === 'number' && Number.isFinite(body.duration) && body.duration >= 0 ? body.duration : undefined,
    language: typeof body?.language === 'string' && /^[a-zA-Z]{2,30}$/.test(body.language) ? body.language.toLowerCase() : undefined
  }
}

export async function transcribeAudio(baseUrl: string, key: string, model: string, file: AudioFile, language: string, send = fetch, deadline?: number): Promise<string> {
  const result = await recognizeAudio(baseUrl, key, model, file, language, send, deadline)
  if (!result) throw new SettingsError(502, 'No speech in audio')
  return result.text || result.segments.map(segment => segment.text).join('\n')
}
