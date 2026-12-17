// Hides personal data in a whole model request: every message goes through one vault, a note about
// the tags is added to the system message, the answer comes back with the real values.
// One Shield — one request: the tag table lives in it and is never stored or logged.

import { createHmac, randomBytes } from 'node:crypto'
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
 * Service keys of a message and of its envelopes (ENVELOPE): the value goes as is only when it is a short token
 * (TOKEN) or a number — the provider checks them itself (a role, a part type, the link of a call to the tool answer),
 * takes only Latin letters, digits, "_" and "-" in `name`. A string of another kind ("ФИО и телефон" in `id`) is
 * masked, an object under a service key (`cache_control`) is walked as any other.
 */
const KEEP_KEYS = new Set(['role', 'type', 'id', 'name', 'tool_call_id', 'call_id', 'tool_use_id', 'index', 'status', 'format', 'detail',
  'mime_type', 'media_type', 'cache_control', 'expires_at'])

/** The kind of a service value: Latin letters, digits, "_.:-", up to 128 characters. */
const TOKEN = /^[A-Za-z0-9_.:-]{1,128}$/

/**
 * Content parts with a picture, a sound or a file: only the content itself goes as is — a picture, a sound or a PDF
 * as a data URL (`data:image/*`, `data:audio/*`, `data:application/pdf`), `file_data` of that kind, `input_audio.data`.
 * Text in a data URL (`data:text/*`, `data:application/json`) is decoded, masked and put back; an http(s) address
 * keeps its scheme, host and path, its login, query and fragment are masked; a file name and other strings are masked.
 */
const MEDIA_PARTS = new Set(['image_url', 'input_audio', 'file', 'image', 'input_image', 'input_file'])

/** Known text places of a message — in this order (the order gives the tag numbers), then the other keys. */
const ORDER = ['content', 'reasoning_content', 'function_call', 'tool_calls']

/**
 * Envelope fields: inside them service keys stay service keys (a content part, a call in tool_calls, its function).
 * Inside anything else — call arguments, the input of a tool, an unknown field — it is data: "name", "type" and "id"
 * are hidden there as any string.
 */
const ENVELOPE = new Set(['content', 'reasoning_content', 'reasoning', 'reasoning_details', 'tool_calls', 'function', 'function_call', 'audio'])

/** Deeper — a refusal (the request is not sent): a walk without a limit overflows the stack on a hostile message. */
const MAX_DEPTH = 64

/** A key PHP keeps as an integer (a list index, a decimal key of a decoded object). */
const INT_KEY = /^(?:0|-?[1-9][0-9]{0,17})$/

type Fn = (text: string) => string

/** What a walk over one message needs: the masking function and the key of the request (token()). */
interface Ctx { fn: Fn, salt: Buffer, authors: Map<string, string> }

/**
 * Value of a field: a string is masked, an object or a list is walked. In an envelope service tokens, parts with
 * a picture and opaque values stay as they are, list elements and nested envelopes are envelopes too; outside an
 * envelope it is data, everything is masked. Returns a copy; the value itself is never changed.
 * @param parent the key the value lies under (for a list element — the key of the list)
 */
function walk(value: unknown, ctx: Ctx, envelope: boolean, depth: number, parent: string | null): unknown {
  if (depth > MAX_DEPTH) throw new MaskError('message is nested deeper than ' + MAX_DEPTH)
  if (typeof value === 'string') return value === '' ? value : ctx.fn(value)
  if (Array.isArray(value)) return value.map((item, i) => field(value, i, item, ctx, envelope, depth, parent))
  if (!isObject(value)) return value
  if (envelope && parent === 'content' && typeof value.type === 'string' && MEDIA_PARTS.has(value.type)) return media(value, ctx, depth)
  // fromEntries defines the keys: a "__proto__" key of parsed JSON stays a plain field.
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, field(value, key, item, ctx, envelope, depth, parent)]))
}

/** One field of `owner` (an object or a list; a list index is a number). */
function field(owner: unknown, key: string | number, item: unknown, ctx: Ctx, envelope: boolean, depth: number, parent: string | null): unknown {
  const intKey = typeof key === 'number' || INT_KEY.test(key)
  if (envelope && !intKey) {
    const name = key as string
    if (depth === 0 && name === 'name' && typeof item === 'string' && item !== '' && isObject(owner)
      && owner.role !== 'tool' && owner.role !== 'function') {
      const alias = ctx.authors.get(item) ?? 'author_' + (ctx.authors.size + 1)
      ctx.authors.set(item, alias)
      return alias
    }
    if (KEEP_KEYS.has(name) && (typeof item === 'number' || typeof item === 'boolean' || item === null)) return item
    if (KEEP_KEYS.has(name) && typeof item === 'string' && TOKEN.test(item)) return token(item, ctx)
    const type = isObject(owner) && typeof owner.type === 'string' ? owner.type : null
    if (typeof item === 'string' && opaque(name, type, parent)) return item
  }
  return walk(item, ctx, envelope && (intKey || ENVELOPE.has(key as string) || KEEP_KEYS.has(key as string)), depth + 1, intKey ? parent : key as string)
}

const LONG_DIGITS = /[0-9]{7,}/g
const HEX_DIGITS: Record<string, string> = { 0: 'g', 1: 'h', 2: 'i', 3: 'j', 4: 'k', 5: 'l', 6: 'm', 7: 'n', 8: 'o', 9: 'p' }

/**
 * A service token value. The rules found something in it — the whole value is replaced; a run of seven and more
 * digits ("call_375291234567") — the run is replaced. The replacement (surrogate()) stays a token (an Anthropic id
 * takes only ^[a-zA-Z0-9_-]+$, a tag "[ТЕЛЕФОН_1]" does not fit there), one value gives one replacement in every
 * message (a tool call and its answer stay linked), and the value cannot be guessed back from it. The replacement is
 * not restored in the answer: it is a service code, not a text for a person.
 */
function token(item: string, ctx: Ctx): string {
  if (ctx.fn(item) !== item) return surrogate(item, ctx.salt)
  return item.replace(LONG_DIGITS, digits => surrogate(digits, ctx.salt))
}

/** The token replacement of a value: "n" and 12 hex characters of an HMAC on the key of the request, digits as letters g-p. */
function surrogate(value: string, salt: Buffer): string {
  return 'n' + createHmac('sha256', salt).update(value).digest('hex').slice(0, 12).replace(/[0-9]/g, d => HEX_DIGITS[d]!)
}

/**
 * An opaque value the provider checks byte for byte: the signature of reasoning (`signature` in a thinking part),
 * encrypted reasoning (`redacted_thinking.data`, `reasoning_details[].data` of kind reasoning.encrypted,
 * `encrypted_content`) and the sound of a model answer (`audio.data`). There is no text of people in it (encrypted or
 * encoded by the provider) — it goes as is. The text of the reasoning is masked all the same.
 */
function opaque(key: string, type: string | null, parent: string | null): boolean {
  return key === 'encrypted_content'
    || (key === 'signature' && (type === 'thinking' || type === 'redacted_thinking'))
    || (key === 'data' && (type === 'redacted_thinking' || type === 'reasoning.encrypted' || parent === 'audio'))
}

/**
 * A content part with a picture, a sound or a file (MEDIA_PARTS): only binary content of an allowed kind goes as is,
 * text inside is masked, anything unclear is refused.
 */
function media(value: unknown, ctx: Ctx, depth: number): unknown {
  if (depth > MAX_DEPTH) throw new MaskError('message is nested deeper than ' + MAX_DEPTH)
  const list = Array.isArray(value)
  const out: Record<string, unknown> = {}
  const entries: Array<[string, unknown]> = list ? (value as unknown[]).map((item, i) => [String(i), item]) : Object.entries(value as Record<string, unknown>)
  for (const [k, item] of entries) {
    const key: string | number = list || INT_KEY.test(k) ? Number(k) : k
    let next: unknown
    if (key === 'data' && isObject(value) && (typeof item === 'string' || declaresBase64(value))) next = mediaData(item, value, ctx.fn)
    else if (Array.isArray(item) || isObject(item)) next = media(item, ctx, depth + 1)
    else if (typeof item !== 'string' || item === '') next = item
    else if (key === 'url' || key === 'image_url' || key === 'file_url') next = url(item, ctx)
    else if (key === 'file_data') next = item.toLowerCase().startsWith('data:') ? url(item, ctx) : fileData(item, ctx.fn)
    else if (typeof key === 'string' && KEEP_KEYS.has(key) && TOKEN.test(item)) next = token(item, ctx)
    else next = ctx.fn(item)
    Object.defineProperty(out, k, { value: next, enumerable: true, writable: true, configurable: true })
  }
  return list ? entries.map(([k]) => out[k]) : out
}

const AUDIO_FORMATS = new Set(['wav', 'mp3', 'mpeg', 'ogg', 'oga', 'opus', 'flac', 'm4a', 'aac', 'webm', 'pcm16', 'g711_ulaw', 'g711_alaw'])

function declaresBase64(source: Record<string, unknown>): boolean {
  return [source.type, source.encoding].some(value => typeof value === 'string' && value.trim().toLowerCase() === 'base64')
}

/** Encoded media must have a supported kind. Never send an uninspected base64 string to the provider. */
function mediaData(data: unknown, source: Record<string, unknown>, fn: Fn): string {
  if (typeof data !== 'string') throw new MaskError('encoded media data is not a string')
  const declared = declaresBase64(source)
  const type = source.media_type ?? source.mime_type ?? source.mime
  const format = typeof source.format === 'string' ? source.format.toLowerCase() : ''
  const kind = typeof type === 'string' && type.trim() !== '' ? mime(type) : AUDIO_FORMATS.has(format) ? 'binary' : null
  const bytes = base64Decode(data)
  if (kind === null && (declared || (data !== '' && bytes !== null))) throw new MaskError('encoded media data needs a supported media type')
  if (declared && bytes === null) throw new MaskError('media data is not base64')
  if (kind === 'text' && declared && bytes !== null) {
    const decoded = utf8(bytes)
    if (!decoded.valid) throw new MaskError('encoded media text is not UTF-8')
    const masked = fn(decoded.text)
    return masked === decoded.text ? data : Buffer.from(masked, 'utf8').toString('base64')
  }
  if (kind !== 'binary' || bytes === null) return fn(data)
  if (['pcm16', 'g711_ulaw', 'g711_alaw'].includes(format) && !utf8(bytes).valid) return data
  return maskMediaBytes(data, bytes, fn)
}

/**
 * The kind of content by MIME: binary — a raster picture (image/* but SVG), a sound, a PDF — goes as is;
 * text — text, JSON, SVG (a picture made of text: captions and names live in it), an empty type — decode and mask;
 * null — unknown.
 */
function mime(type: string): 'binary' | 'text' | null {
  const m = type.replace(PHP_TRIM, '').toLowerCase()
  if (m === '' || m.startsWith('text/') || m === 'application/json' || m === 'image/svg+xml') return 'text'
  if (m.startsWith('image/') || m.startsWith('audio/') || m === 'application/pdf') return 'binary'
  return null
}

/**
 * File content in base64 without a data prefix: a binary file of a known kind (by the first bytes) — as is;
 * UTF-8 text — decode, mask, encode back; anything else — a refusal.
 */
function fileData(data: string, fn: Fn): string {
  const bytes = base64Decode(data)
  if (bytes === null) throw new MaskError('file_data is not base64')
  return maskMediaBytes(data, bytes, fn)
}

function maskMediaBytes(data: string, bytes: Uint8Array, fn: Fn): string {
  if (binaryPayload(bytes)) return data
  const { text, valid } = utf8(bytes)
  if (!valid) throw new MaskError('file_data is neither a known binary file nor UTF-8 text')
  const masked = fn(text)
  return masked === text ? data : Buffer.from(masked, 'utf8').toString('base64')
}

const startsWith = (bytes: Uint8Array, prefix: number[] | string, at = 0): boolean => {
  const p = typeof prefix === 'string' ? Array.from(prefix, ch => ch.charCodeAt(0)) : prefix
  return bytes.length >= at + p.length && p.every((b, i) => bytes[at + i] === b)
}

/** The first bytes of a binary file of a known kind: PDF, PNG, JPEG, GIF, WEBP, WAV, MP3, OGG, FLAC. */
function binaryPayload(bytes: Uint8Array): boolean {
  if (startsWith(bytes, '%PDF-')) {
    const header = Buffer.from(bytes.subarray(0, 32)).toString('latin1')
    if (!/^%PDF-[12]\.[0-9][\r\n]/.test(header)) return false
    if (/^%PDF-[^\r\n]+[\r\n]+%[\x80-\xFF]{4}/.test(header)) return true
    let end = bytes.length
    while (end > 0 && [0, 9, 10, 11, 13, 32].includes(bytes[end - 1]!)) end--
    return end >= 5 && startsWith(bytes, '%%EOF', end - 5)
  }
  if (startsWith(bytes, 'ID3')) {
    return bytes.length >= 10 && bytes[3]! >= 2 && bytes[3]! <= 4 && bytes[4]! < 255
      && bytes.subarray(6, 10).every(byte => byte < 128)
  }
  if (startsWith(bytes, 'GIF87a') || startsWith(bytes, 'GIF89a')) {
    return bytes.length >= 14 && bytes[bytes.length - 1] === 0x3B
  }
  return startsWith(bytes, [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) || startsWith(bytes, [0xFF, 0xD8, 0xFF])
    || (startsWith(bytes, 'RIFF') && (startsWith(bytes, 'WEBP', 8) || startsWith(bytes, 'WAVE', 8)))
    || (bytes.length > 1 && bytes[0] === 0xFF && (bytes[1]! & 0xE0) === 0xE0)
    || startsWith(bytes, 'OggS') || startsWith(bytes, 'fLaC')
}

const DATA_URL = /^data:([^,;]*)((?:;[^,]*)?),([\s\S]*)$/i
const HTTP_URL = /^(https?:\/\/)(?:([^/?#]*)@)?([^/?#]*)([^?#]*)(?:\?([^#]*))?(?:#([\s\S]*))?$/i
const PHP_TRIM = /^[ \t\n\r\0\v]+|[ \t\n\r\0\v]+$/g
// ignoreBOM: a byte order mark stays in the text, as in the canon (PHP does not strip it).
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const UTF8_LOOSE = new TextDecoder('utf-8', { ignoreBOM: true })

/** Bytes as text; invalid UTF-8 — `valid: false`, bad sequences as "?" (mb_scrub of the canon). */
function utf8(bytes: Uint8Array): { text: string, valid: boolean } {
  try {
    return { text: UTF8.decode(bytes), valid: true }
  } catch {
    return { text: UTF8_LOOSE.decode(bytes).replace(/\uFFFD/g, '?'), valid: false }
  }
}

/** PHP `urldecode` (`plus`) / `rawurldecode`: %XX to bytes, "+" to a space for urldecode. */
function percentBytes(value: string, plus: boolean): Uint8Array {
  const bytes: number[] = []
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]!
    if (ch === '%' && /^[0-9A-Fa-f]{2}$/.test(value.slice(i + 1, i + 3))) {
      bytes.push(parseInt(value.slice(i + 1, i + 3), 16))
      i += 2
    } else if (plus && ch === '+') {
      bytes.push(0x20)
    } else {
      const code = value.codePointAt(i)!
      if (code > 0xFFFF) i++
      bytes.push(...Buffer.from(String.fromCodePoint(code), 'utf8'))
    }
  }
  return Uint8Array.from(bytes)
}

/** PHP `rawurlencode` (RFC 3986): everything but A-Z a-z 0-9 - _ . ~ as %XX of the UTF-8 bytes. */
function rawUrlEncode(value: string): string {
  let out = ''
  for (const byte of Buffer.from(value, 'utf8')) {
    const ch = String.fromCharCode(byte)
    out += /[A-Za-z0-9\-_.~]/.test(ch) ? ch : '%' + byte.toString(16).toUpperCase().padStart(2, '0')
  }
  return out
}

/** PHP strict `base64_decode`: whitespace (space, \t, \n, \r — not \v or \f) skipped, any other foreign character or a wrong padding — null. */
function base64Decode(value: string): Uint8Array | null {
  const clean = value.replace(/[ \t\n\r]/g, '')
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean)) return null
  const data = clean.replace(/=+$/, '')
  const padding = clean.length - data.length
  if (data.length % 4 === 1) return null
  if (padding > 0 && (data.length + padding) % 4 !== 0) return null
  return Uint8Array.from(Buffer.from(data, 'base64'))
}

/**
 * The address of a picture or a file. A data URL: a raster picture, a sound, a PDF — as is; text, JSON, SVG and an
 * empty type (that is text/plain) — decode, mask, put back; another type — a refusal. http(s): the host as is, the
 * path segments, the login, the query and the fragment masked. Anything else — the whole string masked.
 * @throws MaskError a data URL of an unknown type, broken base64 or text that is not UTF-8
 */
function url(value: string, ctx: Ctx): string {
  const data = DATA_URL.exec(value)
  if (data !== null) {
    const [, type, params, body] = data as unknown as [string, string, string, string]
    const kind = mime(type)
    if (kind === null) throw new MaskError('data URL of unsupported type')
    const base64 = params.toLowerCase().includes(';base64')
    const bytes = base64 ? base64Decode(body) : percentBytes(body, false)
    if (bytes === null) throw new MaskError('data URL is not base64')
    if (kind === 'binary' && binaryPayload(bytes)) return value
    const decoded = utf8(bytes)
    if (!decoded.valid) throw new MaskError('data URL text is not UTF-8')
    const masked = ctx.fn(decoded.text)
    if (masked === decoded.text) return value
    return 'data:' + type + params + ',' + (base64 ? Buffer.from(masked, 'utf8').toString('base64') : rawUrlEncode(masked))
  }
  const http = HTTP_URL.exec(value)
  if (http !== null) {
    const [, scheme, user, host, path, query, fragment] = http as unknown as [string, string, string | undefined, string, string, string | undefined, string | undefined]
    // The scheme and the host as they are; the login ("olga@example.com:пароль@"), path segments, the query and the fragment are masked.
    let out = scheme + (user !== undefined ? component(user, ctx.fn, false) + '@' : '') + host
      + path.split('/').map(segment => component(segment, ctx.fn, true)).join('/')
    if (query !== undefined) {
      out += '?' + query.split('&').map((pair) => {
        const eq = pair.indexOf('=')
        const parts = eq === -1 ? [pair] : [pair.slice(0, eq), pair.slice(eq + 1)]
        return parts.map(part => component(part, ctx.fn, false)).join('=')
      }).join('&')
    }
    if (fragment !== undefined) out += '#' + component(fragment, ctx.fn, false)
    return out
  }
  return ctx.fn(value)
}

/**
 * A part of an address: decode the %-record (in the path "+" is a plus, in the query a space), mask, encode back —
 * only when something was masked.
 */
function component(part: string, fn: Fn, path: boolean): string {
  if (part === '') return part
  const { text, valid } = utf8(percentBytes(part, !path))
  const masked = fn(text)
  return valid && masked === text ? part : rawUrlEncode(masked)
}

/**
 * Texts of one message: content as a string and as parts, reasoning (reasoning_content, reasoning), a refusal
 * (refusal), call arguments (tool_calls[].function.arguments, the legacy function_call.arguments) as a string or
 * an object, the transcript of a sound (audio.transcript) — and any other field.
 *
 * An allow-list: only service token values (KEEP_KEYS) of the message and of its envelopes (ENVELOPE), binary
 * content of a picture, a sound and a file in content parts (MEDIA_PARTS), opaque signed and encrypted values
 * (opaque()), numbers and booleans go as they are. Any other string at any depth is masked — in a message shape the
 * module does not know as well (a tool_result part, tool_use with input, a call with arguments as an object): an
 * unknown field neither goes to the provider open nor gets lost.
 * A message that is not an object or a list is masked whole. Returns a copy; the message itself is never changed.
 *
 * @throws MaskError the message is nested deeper than MAX_DEPTH, or a file or a data URL is of an unknown kind
 */
function texts<T>(message: T, apply: Fn, salt: Buffer, authors: Map<string, string>): T {
  // A broken string (a lone surrogate: a cut field) becomes "?", not a refusal of the whole request — as mb_scrub
  // in the canon: a provider would not take such a text anyway, the rest is masked as usual.
  const ctx: Ctx = { fn: (text: string): string => apply(text.replace(LONE_SURROGATE, '?')), salt, authors }
  if (Array.isArray(message)) return message.map((item, i) => field(message, i, item, ctx, true, 0, null)) as T
  if (!isObject(message)) return walk(message, ctx, false, 0, null) as T
  const keys = Object.keys(message)
  const done = new Map<string, unknown>()
  for (const key of [...ORDER.filter(k => keys.includes(k)), ...keys]) {
    if (done.has(key)) continue
    done.set(key, field(message, key, message[key], ctx, true, 0, null))
  }
  // The keys keep their order; fromEntries defines them, so "__proto__" stays a plain field.
  return Object.fromEntries(keys.map(key => [key, done.get(key)])) as T
}

export class Shield {
  private readonly vault = new Vault()
  private readonly left: Record<string, number> = {}
  /** The key of the replacements of long digit runs in service values (token()): one per request. */
  private readonly authors = new Map<string, string>()
  private readonly salt = randomBytes(32)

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
      }, this.salt, this.authors)
    }
    for (const message of messages) if (!instructions(message)) learnFrom(message)
    const dataNames = new Set(this.vault.names().values())
    for (const message of messages) if (instructions(message)) learnFrom(message)
    const out = messages.map(message => texts(message, (text) => {
      const result = mask(text, this.vault, instructions(message) ? dataNames : null)
      for (const [kind, count] of Object.entries(result.residual)) this.left[kind] = (this.left[kind] ?? 0) + count
      return result.text
    }, this.salt, this.authors))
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
