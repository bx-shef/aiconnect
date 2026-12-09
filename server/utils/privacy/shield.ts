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

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** A message is an instruction to the model (system, developer): a single name not from the data stays in it. */
const instructions = (message: unknown): boolean => isObject(message) && (message.role === 'system' || message.role === 'developer')

/**
 * Service keys at any depth of a message: they go as they are. The provider checks them itself (a role, a part type,
 * the link of a call to the tool answer), takes only Latin letters, digits, "_" and "-" in `name`, and checks the
 * `signature` of reasoning byte for byte.
 */
const KEEP_KEYS = new Set(['role', 'type', 'id', 'name', 'tool_call_id', 'call_id', 'tool_use_id', 'index', 'status', 'format', 'detail',
  'mime_type', 'media_type', 'cache_control', 'expires_at', 'signature'])

/** Parts with a picture, a sound or a file: they go as they are (toolsai guide, chapter 39, "Что не скрывается"). */
const KEEP_PARTS = new Set(['image_url', 'input_audio', 'file', 'image', 'input_image', 'input_file'])

/** Known text places of a message — in this order (the order gives the tag numbers), then the other keys. */
const ORDER = ['content', 'reasoning_content', 'function_call', 'tool_calls']

/**
 * Envelope fields: inside them service keys stay service keys (a content part, a call in tool_calls, its function).
 * Inside anything else — call arguments, the input of a tool, an unknown field — it is data: "name", "type" and "id"
 * are hidden there as any string.
 */
const ENVELOPE = new Set(['content', 'reasoning_content', 'reasoning', 'tool_calls', 'function', 'function_call', 'audio'])

/** A key PHP keeps as an integer (a list index, a decimal key of a decoded object): an element of a list. */
const INT_KEY = /^(?:0|-?[1-9][0-9]{0,17})$/

/**
 * Value of a field: a string is masked, an object or a list is walked. In an envelope service keys and parts with
 * a picture stay as they are, list elements and nested envelopes are envelopes too; outside an envelope it is data,
 * everything is masked. Returns a copy; the value itself is never changed.
 */
function walk(value: unknown, fn: (text: string) => string, envelope: boolean): unknown {
  if (typeof value === 'string') return value === '' ? value : fn(value)
  if (Array.isArray(value)) return value.map(item => walk(item, fn, envelope))
  if (!isObject(value) || (envelope && typeof value.type === 'string' && KEEP_PARTS.has(value.type))) return value
  // fromEntries defines the keys: a "__proto__" key of parsed JSON stays a plain field.
  return Object.fromEntries(Object.entries(value).map(([key, item]) => envelope && KEEP_KEYS.has(key)
    ? [key, item]
    : [key, walk(item, fn, envelope && (INT_KEY.test(key) || ENVELOPE.has(key)))]))
}

/**
 * Texts of one message: content as a string and as parts, reasoning (reasoning_content, reasoning), a refusal
 * (refusal), call arguments (tool_calls[].function.arguments, the legacy function_call.arguments) as a string or
 * an object, the transcript of a sound (audio.transcript) — and any other field.
 *
 * An allow-list: only the service keys (KEEP_KEYS) of the message and of its envelopes (ENVELOPE), parts with
 * a picture, a sound or a file (KEEP_PARTS), numbers and booleans go as they are. Any other string at any depth is
 * masked — in a message shape the module does not know as well (a tool_result part, tool_use with input, a call with
 * arguments as an object): an unknown field neither goes to the provider open nor gets lost.
 * A message that is not an object is masked whole: a string — as a text, a list — as data.
 * Returns a copy; the message itself is never changed.
 */
function texts<T>(message: T, apply: (text: string) => string): T {
  // A broken string (a lone surrogate: a cut field) becomes "?", not a refusal of the whole request — as mb_scrub
  // in the canon: a provider would not take such a text anyway, the rest is masked as usual.
  const fn = (text: string): string => apply(text.replace(LONE_SURROGATE, '?'))
  if (!isObject(message)) return walk(message, fn, false) as T
  const keys = Object.keys(message)
  const done = new Map<string, unknown>()
  for (const key of [...ORDER.filter(k => keys.includes(k)), ...keys]) {
    if (done.has(key)) continue
    done.set(key, KEEP_KEYS.has(key) ? message[key] : walk(message[key], fn, ENVELOPE.has(key)))
  }
  // The keys keep their order; fromEntries defines them, so "__proto__" stays a plain field.
  return Object.fromEntries(keys.map(key => [key, done.get(key)])) as T
}

export class Shield {
  private readonly vault = new Vault()
  private readonly left: Record<string, number> = {}

  /**
   * Hides the texts of every message, whatever the role and the field (see `texts`). The input is not changed.
   * @throws MaskError `messages` is not a list, or a rule failed on a text.
   *   Any exception from here means: the request must not be sent.
   */
  mask<T = ChatMessage>(messages: T[]): T[] {
    if (!Array.isArray(messages)) throw new MaskError('messages is not a list')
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
    const system = out.findIndex(m => isObject(m) && m.role === 'system' && typeof m.content === 'string')
    if (system === -1) return [{ role: 'system', content: NOTE } as T, ...out]
    const message = out[system] as Record<string, unknown>
    out[system] = { ...message, content: rtrim(message.content as string) + '\n\n' + NOTE } as T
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
