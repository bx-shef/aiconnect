import { SettingsError, readSmallJson } from './productProvider'
import { decodeTestSample, MODEL_TEST_SAMPLE_BYTES, redactMediaSecrets } from './productMedia'

const EXTENSIONS = new Set(['txt', 'csv', 'tsv', 'pdf', 'doc', 'docx', 'odt', 'rtf', 'xls', 'xlsx', 'ods', 'png', 'jpg', 'jpeg', 'tif', 'tiff', 'bmp', 'webp'])

export interface ExtractSample {
  bytes: Uint8Array<ArrayBuffer>
  extension: string
}

export interface ExtractResult {
  text: string
  description?: string
  truncated: boolean
  ocr: boolean
}

export function extractSample(raw: unknown, extension: unknown): ExtractSample {
  const ext = typeof extension === 'string' ? extension.toLowerCase().replace(/^\./, '') : ''
  if (!EXTENSIONS.has(ext)) throw new SettingsError(400, 'Неподдерживаемый формат тестового файла.')
  return { bytes: decodeTestSample(raw), extension: ext }
}

/** Actual file-extract contract: raw bytes, X-File-Name and consumer bearer key. */
export async function extractFile(baseUrl: string, key: string, sample: ExtractSample, send = fetch): Promise<ExtractResult> {
  if (!EXTENSIONS.has(sample.extension) || !sample.bytes.length || sample.bytes.length > MODEL_TEST_SAMPLE_BYTES) {
    throw new SettingsError(400, 'Неподдерживаемый размер или формат тестового файла.')
  }
  const response = await send(`${baseUrl}/extract`, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(180_000),
    headers: { 'Authorization': `Bearer ${key}`, 'X-File-Name': `sample.${sample.extension}`, 'Content-Type': 'application/octet-stream' },
    body: new Blob([sample.bytes])
  })
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    throw new SettingsError(response.status, `File extract HTTP ${response.status}`)
  }
  const result = await readSmallJson(response, 2 * 1024 * 1024) as { text?: unknown, description?: unknown, truncated?: unknown, ocr?: unknown } | null
  const clean = (value: string) => redactMediaSecrets(value.trim(), key, baseUrl)
  const text = typeof result?.text === 'string' ? clean(result.text) : ''
  const description = typeof result?.description === 'string' ? clean(result.description) : ''
  if (!text && !description) throw new SettingsError(502, 'No content extracted')
  return { text, description: description || undefined, truncated: result?.truncated === true, ocr: result?.ocr === true }
}
