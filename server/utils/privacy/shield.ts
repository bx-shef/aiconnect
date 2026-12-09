// Hides personal data in a whole model request: every message goes through one vault, a note about
// the tags is added to the system message, the answer comes back with the real values.
// One Shield — one request: the tag table lives in it and is never stored or logged.

import { learn, mask, MaskError, Vault } from './masker'
import { StreamUnmasker, unmaskAnswer } from './unmasker'

/** What the model is told about the tags. Added only when something was hidden. Same text in PHP and Go. */
// The examples use "N", not a number: an example must not coincide with a real tag of the request.
export const NOTE = 'Личные данные в тексте заменены метками. Люди — словами «Пользователь-N» (мужчина) и '
  + '«Пользовательница-N» (женщина), где N — номер: склоняй их как обычные слова («передайте Пользовательнице-N»), номер '
  + 'после дефиса не меняй. Телефоны, адреса, почта и номера — метками вида [ТЕЛЕФОН_N], [АДРЕС_N], [EMAIL_N]: ставь их как есть. '
  + 'В поля имени, фамилии и отчества (NAME, LAST_NAME, SECOND_NAME) ставь метку человека целиком — нужная часть '
  + 'подставится сама. Один человек может стоять под разными метками (полное имя и одно имя): разные номера не значат, '
  + 'что имя перепутали, и род в метке угадан по имени — не ставь это в упрёк. Не угадывай, что за меткой.'

export interface ChatMessage {
  role: string
  content?: unknown
  [key: string]: unknown
}

const rtrim = (value: string): string => value.replace(/[ \t\n\r\0\v]+$/, '')

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g

/** A message is an instruction to the model (system, developer): a single name not from the data stays in it. */
const instructions = (message: ChatMessage): boolean => message.role === 'system' || message.role === 'developer'

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * Texts of one message: string content, text parts of a content array ({ type: 'text', text }), a bare string
 * inside that array, the model's reasoning from the history (reasoning_content) and tool-call arguments
 * (tool_calls[].function.arguments and the legacy function_call.arguments, a JSON string).
 * `name` is left alone: a provider takes only Latin letters, digits, "_" and "-" there.
 * Parts without `text` (image_url, input_audio, file) go as they are: a URL or binary data is not parsed.
 *
 * A new text field of a message is added here: what is not listed goes to the provider as is.
 * Returns a copy; the message itself is never changed.
 *
 * @throws MaskError content of a shape that is not known — it cannot be checked, so it must not be sent
 */
function texts<T extends ChatMessage>(message: T, apply: (text: string) => string): T {
  // A broken string (a lone surrogate: a cut field) becomes "?", not a refusal of the whole request — as mb_scrub
  // in the canon: a provider would not take such a text anyway, the rest is masked as usual.
  const fn = (text: string): string => apply(text.replace(LONE_SURROGATE, '?'))
  const out: ChatMessage = { ...message }
  const content: unknown = message.content
  if (typeof content === 'string') {
    if (content !== '') out.content = fn(content)
  } else if (Array.isArray(content)) {
    out.content = content.map((part: unknown) => {
      if (typeof part === 'string') return part === '' ? part : fn(part)
      if (!isObject(part)) throw new MaskError('message content part is not an object')
      if (part.text === undefined || part.text === null) return part
      if (typeof part.text !== 'string') throw new MaskError('message content part text is not a string')
      return part.text === '' ? part : { ...part, text: fn(part.text) }
    })
  } else if (content !== undefined && content !== null) {
    throw new MaskError('message content is neither a string nor a list of parts')
  }
  if (typeof message.reasoning_content === 'string' && message.reasoning_content !== '') {
    out.reasoning_content = fn(message.reasoning_content)
  }
  const legacy: unknown = message.function_call
  if (isObject(legacy) && typeof legacy.arguments === 'string' && legacy.arguments !== '') {
    out.function_call = { ...legacy, arguments: fn(legacy.arguments) }
  }
  if (Array.isArray(message.tool_calls)) {
    out.tool_calls = message.tool_calls.map((call: unknown) => {
      const func: unknown = isObject(call) ? call.function : null
      const args: unknown = isObject(func) ? func.arguments : null
      return typeof args === 'string' && args !== '' ? { ...(call as object), function: { ...(func as object), arguments: fn(args) } } : call
    })
  }
  return out as T
}

export class Shield {
  private readonly vault = new Vault()
  private readonly left: Record<string, number> = {}

  /**
   * Hides the texts of every message, whatever the role (see `texts` for the fields). The input is not changed.
   * @throws MaskError a text is not well-formed Unicode, a message or its content has an unknown shape.
   *   Any exception from here means: the request must not be sent.
   */
  mask<T extends ChatMessage>(messages: T[]): T[] {
    if (!Array.isArray(messages)) throw new MaskError('messages is not a list')
    for (const message of messages) {
      if (!isObject(message)) throw new MaskError('message is not an object')
    }
    // Names of the whole request first: a surname from a later message is hidden in an earlier one too.
    // The data (the conversation) first, then the instructions (system messages: a prompt, a list of tags): a single
    // name in an instruction that is not in the data stays as is — "Алиса — VIP".
    const learnFrom = (message: T): void => {
      texts(message, (text) => {
        learn(text, this.vault)
        return text
      })
    }
    for (const message of messages) if (!instructions(message)) learnFrom(message)
    const dataNames = new Set(this.vault.names().values())
    for (const message of messages) if (instructions(message)) learnFrom(message)
    const out = messages.map(message => texts(message, (text) => {
      const result = mask(text, this.vault, instructions(message) ? dataNames : null)
      for (const [kind, count] of Object.entries(result.residual)) this.left[kind] = (this.left[kind] ?? 0) + count
      return result.text
    }))
    if (this.vault.isEmpty()) return out
    const system = out.findIndex(m => m.role === 'system' && typeof m.content === 'string')
    if (system === -1) return [{ role: 'system', content: NOTE } as T, ...out]
    out[system] = { ...out[system]!, content: rtrim(out[system]!.content as string) + '\n\n' + NOTE }
    return out
  }

  /** The model answer with the real values; JSON stays parseable. Nothing hidden — the text as is. */
  restore(answer: string): string {
    return this.vault.isEmpty() ? answer : unmaskAnswer(answer, this.vault.map())
  }

  /** Unmasker for a streamed answer; null — nothing was hidden, chunks go as they are. */
  stream(): StreamUnmasker | null {
    return this.vault.isEmpty() ? null : new StreamUnmasker(this.vault.map())
  }

  /** How many values of each kind are hidden (numbers only — safe to log). */
  stats(): Record<string, number> {
    return this.vault.stats()
  }

  /** What the rules still found after the replacement. */
  residual(): Record<string, number> {
    return { ...this.left }
  }
}

/**
 * Setting PRIVACY_MASK: on unless it is explicitly "0", "false", "off", "no" or "n" (any letter case).
 * An empty or unknown value means on — a typo must not open the data.
 * The module does not read the environment itself: the caller passes the value and skips Shield when it is off.
 */
export function privacyEnabled(value: string | undefined | null): boolean {
  return !['0', 'false', 'off', 'no', 'n'].includes((value ?? '').trim().toLowerCase())
}
