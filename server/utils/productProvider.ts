import { PROVIDER_PRESETS, type ProviderKind } from '#shared/productSettings'

export class SettingsError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

export class UnsupportedJsonSchemaError extends SettingsError {
  constructor(status: number) {
    super(status, 'Provider does not support JSON Schema')
  }
}

function rejectedSchema(body: unknown): boolean {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false
  const value = body as Record<string, unknown>
  // An error carrying usage or a completion is not safe to retry.
  if (value.choices !== undefined && (!Array.isArray(value.choices) || value.choices.length > 0)) return false
  if (value.usage !== undefined) {
    if (!value.usage || typeof value.usage !== 'object' || Array.isArray(value.usage)) return false
    const usage = value.usage as Record<string, unknown>
    const tokenFields = ['total_tokens', 'prompt_tokens', 'completion_tokens', 'input_tokens', 'output_tokens']
    if (usage.total_tokens !== 0 || Object.entries(usage).some(([key, value]) => !tokenFields.includes(key) || value !== 0)) return false
  }
  const error = value.error && typeof value.error === 'object' && !Array.isArray(value.error)
    ? value.error as Record<string, unknown>
    : {}
  const code = typeof error.code === 'string' ? error.code : ''
  const param = typeof error.param === 'string' ? error.param : ''
  const message = [error.message, value.error, value.detail].find((item): item is string => typeof item === 'string') ?? ''
  // Content validation errors can quote unsupported-format messages.
  if (/^invalid content\b/i.test(message.trimStart())) return false
  if (code === 'unsupported_response_format' || code === 'unsupported_json_schema') return true
  if (['unsupported_value', 'unsupported_parameter', 'not_supported'].includes(code)
    && /^response_format(?:\.|$)/i.test(param)) return true
  return /(?:json[_ -]?schema|response[_ -]?format(?:\.type)?)["']?\s+(?:is\s+)?(?:not supported|unsupported|not implemented)\b/i.test(message)
    || /(?:does not support|doesn't support)\s+(?:the\s+)?["']?json[_ -]?schema["']?(?:[.!]|\s*$)/i.test(message)
    || /unsupported\s+response[_ -]?format(?:\.type)?(?:\s*[:=]\s*|\s+)["']?json[_ -]?schema["']?(?:[.!]|\s*$)/i.test(message)
    || (!/json[_ -]?schema/i.test(message)
      && /response[_ -]?format(?:\.type)?\s+(?:only supports|must be one of)\b[^.\r\n]{0,100}\bjson[_ -]?object\b/i.test(message))
}

/** Custom addresses are explicitly approved by the deployment operator, not by a tenant. */
function apiBase(value: string): string {
  try {
    const url = new URL(value.trim())
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash) {
      return url.toString().replace(/\/+$/, '')
    }
  } catch { /* rejected below */ }
  throw new SettingsError(400, 'Укажите корректный адрес HTTP или HTTPS без логина, пароля и параметров.')
}

export function providerBaseUrl(kind: ProviderKind, value: string, allowed = process.env.AICONNECT_PROVIDER_URLS ?? ''): string {
  const preset = PROVIDER_PRESETS[kind].baseUrl
  const url = apiBase(value || preset)
  if (preset && url === preset) return url
  const approved = allowed.split(/[\s,]+/).filter(Boolean).map((s) => {
    try {
      return apiBase(s)
    } catch {
      return ''
    }
  })
  if (!approved.includes(url)) throw new SettingsError(400, 'Этот адрес не разрешён сервером AI Connect.')
  return url
}

/** Addresses can carry credentials in path segments. Keep structured response keys intact. */
export function redactProviderSecrets(text: string, key: string, baseUrl: string, structured = false): string {
  const publicParts = new Set(['v1', 'v2', 'api', 'models-ai', 'asr', 'extract', 'audio', 'transcriptions'])
  const pathSecrets: string[] = []
  try {
    const path = new URL(baseUrl).pathname.split('/')
    for (const part of path) {
      if (!part || publicParts.has(part.toLowerCase())) continue
      pathSecrets.push(part)
      try {
        pathSecrets.push(decodeURIComponent(part))
      } catch { /* Retain the original escaped segment. */ }
    }
  } catch { /* The literal address and key are still removed. */ }
  const variants = (values: string[]) => [...new Set(values.filter(Boolean).flatMap(value => [value, JSON.stringify(value).slice(1, -1)]))]
    .sort((a, b) => b.length - a.length)
  const credentials = variants([key, baseUrl])
  const segments = variants(pathSecrets)
  const redact = (value: string) => {
    let result = credentials.reduce((content, secret) => content.split(secret).join('[скрыто]'), value)
    for (const segment of segments) {
      // A short path can be a normal route name. Redact it as a token, preserving words and identifiers.
      const escaped = segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      result = result.replace(new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, 'gu'), '[скрыто]')
    }
    return result
  }
  if (!structured) return redact(text)
  const parsed = JSON.parse(text) as unknown
  return JSON.stringify(parsed, function (this: unknown, property, value: unknown) {
    if ((!Array.isArray(this) && redact(property) !== property) || (typeof value === 'number' && redact(String(value)) !== String(value))) {
      throw new SettingsError(502, 'Provider returned credentials in a JSON field name or number')
    }
    return typeof value === 'string' ? redact(value) : value
  })
}

const MAX_REPLY_BYTES = 64 * 1024

export async function readSmallJson(response: Response, maxBytes = MAX_REPLY_BYTES): Promise<unknown> {
  if (!response.body) return null
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let size = 0
  let text = ''
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      size += chunk.value.byteLength
      if (size > maxBytes) throw new Error('Response too large')
      text += decoder.decode(chunk.value, { stream: true })
    }
    return JSON.parse(text + decoder.decode())
  } finally {
    await reader.cancel().catch(() => {})
  }
}

export interface TextCompletion {
  kind: ProviderKind
  baseUrl: string
  key: string
  model: string
  messages: { role: string, content: string }[]
  maxTokens: number
  json: boolean
  responseSchema?: Record<string, unknown>
}

/** A failed completion never exposes upstream response bodies or credentials. */
export async function completeTextModel(input: TextCompletion, send = fetch, onUsage?: (tokens: number) => void): Promise<string> {
  const options = input.kind === 'openai'
    ? { max_completion_tokens: input.maxTokens }
    : { max_tokens: input.maxTokens, ...(input.kind === 'deepseek' ? { thinking: { type: 'disabled' } } : {}) }
  const response = await send(`${input.baseUrl}/chat/completions`, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(60_000),
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${input.key}` },
    body: JSON.stringify({
      model: input.model,
      messages: input.messages,
      ...options,
      ...(input.responseSchema
        ? { response_format: { type: 'json_schema', json_schema: { name: 'answer', strict: true, schema: input.responseSchema } } }
        : input.json ? { response_format: { type: 'json_object' } } : {}),
      stream: false
    })
  })
  if (!response.ok) {
    if (input.responseSchema && (response.status === 400 || response.status === 422)) {
      let unsupported = false
      try {
        unsupported = rejectedSchema(await readSmallJson(response))
      } catch { /* Do not recover from an unrecognized or malformed error. */ }
      if (unsupported) throw new UnsupportedJsonSchemaError(response.status)
    } else {
      await response.body?.cancel().catch(() => {})
    }
    throw new SettingsError(response.status, `Provider HTTP ${response.status}`)
  }
  const body = await readSmallJson(response, 1024 * 1024) as { choices?: { message?: { content?: unknown }, finish_reason?: string }[], usage?: { total_tokens?: unknown } } | null
  const tokens = body?.usage?.total_tokens
  if (typeof tokens === 'number' && Number.isSafeInteger(tokens) && tokens >= 0) onUsage?.(tokens)
  const choice = body?.choices?.[0]
  const answer = choice?.message?.content
  if (typeof answer !== 'string' || !answer.trim() || choice?.finish_reason === 'length') {
    throw new SettingsError(502, 'Provider returned an incomplete answer')
  }
  if (input.json) {
    try {
      const parsed = JSON.parse(answer)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('invalid JSON object')
    } catch {
      throw new SettingsError(502, 'Provider returned invalid JSON')
    }
  }
  return answer
}

/** One real, bounded completion on the explicitly selected model. Never returns upstream errors verbatim. */
export async function testTextModel(kind: ProviderKind, baseUrl: string, key: string, model: string, send: typeof fetch = fetch): Promise<{ ok: boolean, message: string }> {
  try {
    const options = kind === 'openai'
      ? { max_completion_tokens: 128 }
      : { max_tokens: 32, ...(kind === 'deepseek' ? { thinking: { type: 'disabled' } } : {}) }
    const response = await send(`${baseUrl}/chat/completions`, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${key}` },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: 'Reply with exactly: AI Connect OK' }], ...options, stream: false })
    })
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      const message = response.status === 401 || response.status === 403
        ? 'Провайдер отклонил API-ключ или доступ к модели.'
        : response.status === 429
          ? 'Провайдер ограничил запросы (429).'
          : response.status === 404
            ? 'Провайдер не нашёл модель или адрес (404).'
            : `Провайдер вернул HTTP ${response.status}.`
      return { ok: false, message }
    }
    const body = await readSmallJson(response) as { choices?: { message?: { content?: unknown } }[] } | null
    const content = body?.choices?.[0]?.message?.content
    if (typeof content !== 'string' || !content.trim()) return { ok: false, message: 'Модель не вернула текстовый ответ.' }
    return { ok: true, message: redactProviderSecrets(content, key, baseUrl).trim().slice(0, 300) }
  } catch {
    return { ok: false, message: 'Не удалось получить ответ модели. Проверьте доступность провайдера.' }
  }
}
