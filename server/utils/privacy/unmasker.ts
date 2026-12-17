// Puts the real values back instead of tags in a model answer. A port of shef.toolsai lib/privacy/unmasker.php
// and streamunmasker.php.
// Tolerant to how the model rewrote a tag: "[ТЕЛЕФОН_1]", "[телефон_1]", "[ТЕЛЕФОН 1]", "[ТЕЛЕФОН-1]", "ТЕЛЕФОН_1",
// escaped by markdown. A tag missing from the table (the model "hid" something itself) becomes a word — "(телефон)";
// "[ДОКУМЕНТ 1]" without an underscore and not in the table is a footnote of the model and stays. A person tag
// ("Пользовательницу-1") brings the name back in the same case.

import { ALL_KINDS, KIND, PLACEHOLDER_WORD, TAG_SOURCE } from './kinds'
import type { Kind } from './kinds'
import { phpTrim, rx } from './pattern'
import { caseOf, decline, FEMALE, MALE, part, PERSON_SOURCE } from './person'

const TAG = rx(TAG_SOURCE, 'g')
const FIELD = rx(String.raw`"(NAME|FIRST_NAME|LAST_NAME|SECOND_NAME|firstName|lastName|secondName|middleName)"(\s*:\s*")` + PERSON_SOURCE + '"', 'g')
/** A mark of an unknown tag in JSON while substituting: a character that cannot stand in the text of a JSON string. */
const UNKNOWN = '\x01'
const UNKNOWN_FIELD = new RegExp('"' + UNKNOWN + UNKNOWN + '[^' + UNKNOWN + '"]*' + UNKNOWN + '"', 'g')

/** JSON string body of a value, as PHP json_encode(JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES). */
function jsonBody(value: string): string {
  return JSON.stringify(value).slice(1, -1).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
}

/** The person tag "<word>-<n>" that is in the table, or null. */
function personEntry(n: string, map: Record<string, string>): [string, boolean] | null {
  for (const word of [MALE, FEMALE]) {
    const tag = word + '-' + parseInt(n, 10)
    if (Object.hasOwn(map, tag)) return [map[tag]!, word === FEMALE]
  }
  return null
}

/**
 * Puts the real values back instead of the tags of one text.
 * @param map tag → value, from `Vault.map()`
 * @param json the text is JSON: the value is inserted escaped, so a quote in a name keeps it parseable
 */
export function unmaskText(text: string, map: Record<string, string>, json = false): string {
  if (text === '' || (!text.includes('_') && !text.includes('[') && !text.includes('-'))) return text
  if (json) {
    // A CRM first name, surname or patronymic field holding a whole person tag gets its part of the name.
    text = text.replace(FIELD, (all: string, field: string, sep: string, _word: string, n: string) => {
      const entry = personEntry(n, map)
      return entry === null ? all : '"' + field + '"' + sep + jsonBody(part(entry[0], field)) + '"'
    })
  }
  const out = text.replace(TAG, (all: string, k1?: string, n1?: string, k3?: string, n4?: string, word?: string, n6?: string) => {
    let value: string | null = null
    if (word !== undefined && word !== '') {
      const entry = personEntry(n6!, map)
      if (entry !== null) value = decline(entry[0], entry[1], caseOf(word))
    } else {
      const tag = `[${(k1 ?? k3!).toUpperCase()}_${parseInt(k1 !== undefined ? n1! : n4!, 10)}]`
      if (Object.hasOwn(map, tag)) value = map[tag]!
    }
    if (value === null) {
      // Bare form — only a tag from the table: "email_2" in an answer may be a column name.
      if (k1 === undefined && (word === undefined || word === '')) return all
      // "[ДОКУМЕНТ 1]" without an underscore that we never issued is a footnote of the model.
      if (k1 !== undefined && !all.includes('_')) return all
      value = word !== undefined && word !== '' ? PLACEHOLDER_WORD[KIND.NAME] : (PLACEHOLDER_WORD[k1!.toUpperCase() as Kind] ?? '')
      // In JSON — with a mark: the whole field value becomes empty below, not "(имя)" in a CRM card.
      if (json) return UNKNOWN + value + UNKNOWN
    }
    return json ? jsonBody(value) : value
  })
  if (!json || !out.includes(UNKNOWN)) return out
  return out.split('"' + UNKNOWN).join('"' + UNKNOWN + UNKNOWN)
    .replace(UNKNOWN_FIELD, '""')
    .split(UNKNOWN + UNKNOWN).join('')
    .split(UNKNOWN).join('')
}

const FENCE = /^```(?:json)?[ \t\n\v\f\r]*(.*?)[ \t\n\v\f\r]*```$/s

function isJsonStructure(text: string): boolean {
  try {
    const parsed: unknown = JSON.parse(text)
    return typeof parsed === 'object' && parsed !== null
  } catch {
    return false
  }
}

/** A whole model answer: when it is JSON (also inside a ```json fence), values are inserted escaped. */
export function unmaskAnswer(text: string, map: Record<string, string>): string {
  let probe = phpTrim(text)
  const fenced = FENCE.exec(probe)
  if (fenced !== null) probe = fenced[1]!
  if (probe !== '' && (probe[0] === '{' || probe[0] === '[') && isJsonStructure(probe)) return unmaskText(text, map, true)
  // JSON inside prose ("Вот ответ: {…}") is taken from the first "{" to the last "}": values are escaped there.
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start !== -1 && end > start && isJsonStructure(text.slice(start, end + 1))) {
    return unmaskText(text.slice(0, start), map) + unmaskText(text.slice(start, end + 1), map, true) + unmaskText(text.slice(end + 1), map)
  }
  return unmaskText(text, map)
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

/** The longest tag, "Пользовательницей-12345", with room for spaces. */
const HOLD_MAX = 28

const OPEN_TAG = rx(String.raw`^\[\s*\p{L}*(?:\\?_|[\s\-])*[0-9]*\s*\\?$`)
const PERSON_TAIL = rx(String.raw`(?<![\p{L}\p{N}_])(\p{L}+)(\\?-?[0-9]*)$`, 'd')
const BARE_TAIL = rx(String.raw`(?<![\p{L}\p{N}_])([\p{L}]+)(_[0-9]*)?$`, 'd')

/**
 * Position from which the tail must be held back; text length — nothing to hold.
 * `$` here is the end of the text only (no `m` flag), as PCRE `$` with the D modifier in the canon.
 */
export function holdFrom(text: string): number {
  const window = Array.from(text.slice(Math.max(0, text.length - HOLD_MAX * 2))).slice(-HOLD_MAX).join('')
  const base = text.length - window.length
  // An unclosed bracket in the tail: "[", "[ТЕЛ", "[ТЕЛЕФОН_1", "\[ТЕЛЕФОН\_1".
  const open = window.lastIndexOf('[')
  if (open !== -1 && !window.slice(open).includes(']') && OPEN_TAG.test(window.slice(open))) {
    return base + (open > 0 && window[open - 1] === '\\' ? open - 1 : open)
  }
  // A person tag cut on the word or the number: "Польз", "Пользовательниц", "Пользователю-", "Пользователю-1".
  const person = PERSON_TAIL.exec(window)
  if (person !== null) {
    const word = person[1]!.toLowerCase()
    const started = word.startsWith('пользовател')
    if ((person[2] !== '' && started) || (person[2] === '' && (started || 'пользовательница'.startsWith(word)))) return base + person.index
  }
  // A bare tag cut on the word or the digits: "ИМ", "ИМЯ_", "ИМЯ_1".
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
 * Values are inserted as plain text, not JSON-escaped: a streamed JSON answer with a quote or a backslash
 * in a value does not parse — collect such an answer whole and use `unmaskAnswer`.
 */
export class StreamUnmasker {
  private tail = ''

  constructor(private readonly map: Record<string, string>) {}

  /** The next chunk of the answer; returns the restored text that is safe to show now (may be empty). */
  push(chunk: string): string {
    const text = this.tail + chunk
    const cut = holdFrom(text)
    this.tail = text.slice(cut)
    return unmaskText(text.slice(0, cut), this.map)
  }

  /** The end of the answer: returns what was held back. */
  flush(): string {
    const text = this.tail
    this.tail = ''
    return unmaskText(text, this.map)
  }
}
