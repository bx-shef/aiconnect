import { PROVIDER_PRESETS, type ProviderKind } from '#shared/productSettings'

export class SettingsError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

/** Custom addresses are explicitly approved by the deployment operator, not by a tenant. */
function httpsBase(value: string): string {
  try {
    const url = new URL(value.trim())
    if (url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash) {
      return url.toString().replace(/\/+$/, '')
    }
  } catch { /* rejected below */ }
  throw new SettingsError(400, 'Укажите корректный адрес HTTPS без логина, пароля и параметров.')
}

export function providerBaseUrl(kind: ProviderKind, value: string, allowed = process.env.AICONNECT_PROVIDER_URLS ?? ''): string {
  if (kind !== 'custom') return PROVIDER_PRESETS[kind].baseUrl
  const url = httpsBase(value)
  const approved = allowed.split(/[\s,]+/).filter(Boolean).map((s) => {
    try {
      return httpsBase(s)
    } catch {
      return ''
    }
  })
  if (!approved.includes(url)) throw new SettingsError(400, 'Этот адрес не разрешён сервером AI Connect.')
  return url
}

const MAX_REPLY_BYTES = 64 * 1024

async function readSmallJson(response: Response): Promise<unknown> {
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
      if (size > MAX_REPLY_BYTES) throw new Error('Response too large')
      text += decoder.decode(chunk.value, { stream: true })
    }
    return JSON.parse(text + decoder.decode())
  } finally {
    await reader.cancel().catch(() => {})
  }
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
    return { ok: true, message: content.split(key).join('[скрыто]').trim().slice(0, 300) }
  } catch {
    return { ok: false, message: 'Не удалось получить ответ модели. Проверьте доступность провайдера.' }
  }
}
