// Puts the real values back instead of tags in a model answer.
// Tolerant to how the model rewrote a tag: "[ИМЯ_1]", "[имя 1]", "[ИМЯ_1 ]", "ИМЯ_1".
// A tag missing from the table (the model "hid" something itself) becomes a word — "(имя)".

import { ALL_KINDS, PLACEHOLDER_WORD } from './kinds'
import type { Kind } from './kinds'
import { phpTrim, rx } from './pattern'

const KINDS = ALL_KINDS.join('|')
/** Groups 1–2 — bracketed form, 3–4 — bare form. */
const TAG_SOURCE = String.raw`\[\s*(` + KINDS + String.raw`)[\s_]*(\d+)\s*\]|(?<![\p{L}\p{N}_])(` + KINDS + String.raw`)_(\d+)(?![\p{L}\p{N}_])`
const TAG = rx(TAG_SOURCE, 'gi')

/** JSON string body of a value, as PHP json_encode(JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES). */
function jsonBody(value: string): string {
  return JSON.stringify(value).slice(1, -1).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
}

/**
 * @param json the text is JSON: the value is inserted escaped, so a quote in a name keeps it parseable
 */
export function unmaskText(text: string, map: Record<string, string>, json = false): string {
  if (text === '' || (!text.includes('_') && !text.includes('['))) return text
  return text.replace(TAG, (_all, k1: string | undefined, n1: string | undefined, k2: string | undefined, n2: string | undefined) => {
    const kind = (k1 ?? k2 ?? '').toUpperCase() as Kind
    const tag = `[${kind}_${parseInt(n1 ?? n2 ?? '0', 10)}]`
    const value = Object.hasOwn(map, tag) ? map[tag]! : (PLACEHOLDER_WORD[kind] ?? '')
    return json ? jsonBody(value) : value
  })
}

const FENCE = /^```(?:json)?[ \t\n\v\f\r]*(.*?)[ \t\n\v\f\r]*```$/s

/** A whole model answer: when it is JSON (also inside a ```json fence), values are inserted escaped. */
export function unmaskAnswer(text: string, map: Record<string, string>): string {
  let probe = phpTrim(text)
  const fenced = FENCE.exec(probe)
  if (fenced !== null) probe = fenced[1]!
  let isJson = false
  if (probe !== '' && (probe[0] === '{' || probe[0] === '[')) {
    try {
      const parsed: unknown = JSON.parse(probe)
      isJson = typeof parsed === 'object' && parsed !== null
    } catch {
      isJson = false
    }
  }
  return unmaskText(text, map, isJson)
}

/** Parsed JSON (or a string): values are put into string leaves, keys are left alone. */
export function unmaskData<T>(data: T, map: Record<string, string>): T {
  if (typeof data === 'string') return unmaskText(data, map) as T
  if (Array.isArray(data)) return data.map(item => unmaskData(item, map)) as T
  if (typeof data === 'object' && data !== null) {
    return Object.fromEntries(Object.entries(data).map(([k, v]) => [k, unmaskData(v, map)])) as T
  }
  return data
}

/** The longest tag, "[ДОКУМЕНТ_12345]", with room for spaces. */
export const HOLD_MAX = 24

const OPEN_TAG = rx(String.raw`^\[\s*[\p{L}]*[\s_]*\d*\s*$`)
const BARE_TAIL = rx(String.raw`(?<![\p{L}\p{N}_])([\p{L}]+)(_\d*)?$`, 'd')

/** Position from which the tail must be held back; text length — nothing to hold. */
export function holdFrom(text: string): number {
  const window = Array.from(text.slice(Math.max(0, text.length - HOLD_MAX * 2))).slice(-HOLD_MAX).join('')
  const base = text.length - window.length
  const open = window.lastIndexOf('[')
  if (open !== -1 && !window.slice(open).includes(']') && OPEN_TAG.test(window.slice(open))) return base + open
  const m = BARE_TAIL.exec(window)
  if (m !== null) {
    const word = m[1]!.toUpperCase()
    const hasTail = m[2] !== undefined && m[2] !== ''
    if (ALL_KINDS.some(kind => hasTail ? kind === word : kind.startsWith(word))) return base + m.index
  }
  return text.length
}

/**
 * Unmasking for a streamed answer: a tag may arrive split between chunks ("[ИМ" + "Я_1]").
 * push() returns only the part where a tag cannot continue; flush() returns the rest at the end.
 */
export class StreamUnmasker {
  private tail = ''

  constructor(private readonly map: Record<string, string>) {}

  push(chunk: string): string {
    const text = this.tail + chunk
    const cut = holdFrom(text)
    this.tail = text.slice(cut)
    return unmaskText(text.slice(0, cut), this.map)
  }

  flush(): string {
    const text = this.tail
    this.tail = ''
    return unmaskText(text, this.map)
  }
}
