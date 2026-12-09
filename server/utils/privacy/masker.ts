// Hides personal data before a text goes to a model: one pass, every detector reports spans,
// overlaps are settled by weight, the spans are replaced with tags [ИМЯ_1], [ТЕЛЕФОН_1]…
// One value — one tag. The real values stay in the vault on our server.
// This lowers the risk, it is not a guarantee: see the `limits` section of the shared vectors.

import { KIND, WEIGHT } from './kinds'
import type { Span } from './kinds'
import { DETECTORS, notPerson } from './detectors'
import type { Detector } from './detectors'
import { charLength, phpTrim, rx, matchAll } from './pattern'

/** The text could not be processed: it must not be sent to a provider as is. */
export class MaskError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MaskError'
  }
}

/**
 * Tag table of one model request: "[ИМЯ_1]" → the real value. Lives in memory only.
 * Numbers go in order of appearance, so the same history yields the same tags on every request.
 */
export class Vault {
  private readonly tags = new Map<string, string>()
  private readonly values = new Map<string, string>()
  private readonly counter = new Map<string, number>()
  private readonly known = new Map<string, string>()

  /**
   * Remembers a word taken as a name or a surname: from now on it is hidden where it stands alone too
   * (a "LAST_NAME" data field, "Смирнова просила перезвонить").
   */
  learn(word: string, key: string): void {
    if (!this.known.has(word)) this.known.set(word, key)
  }

  /** word → key */
  names(): Map<string, string> {
    return this.known
  }

  /** The tag of a value: the same kind and key give the same tag, a new pair gets the next number. */
  tag(kind: string, key: string, value: string): string {
    const id = kind + '|' + key
    let tag = this.tags.get(id)
    if (tag === undefined) {
      const n = (this.counter.get(kind) ?? 0) + 1
      this.counter.set(kind, n)
      tag = `[${kind}_${n}]`
      this.tags.set(id, tag)
      this.values.set(tag, value)
    }
    return tag
  }

  /** tag → value */
  map(): Record<string, string> {
    return Object.fromEntries(this.values)
  }

  /** How many values of each kind are hidden: { ИМЯ: 2, ТЕЛЕФОН: 1 }. Numbers only — safe to log. */
  stats(): Record<string, number> {
    return Object.fromEntries(this.counter)
  }

  /** Nothing was hidden: the request goes without the note, the answer needs no restore. */
  isEmpty(): boolean {
    return this.values.size === 0
  }
}

export interface MaskResult {
  /** Text with tags. */
  text: string
  /** tag → original value; stays on the server. */
  map: Record<string, string>
  /** What was hidden in this text, by kind (no values). */
  stats: Record<string, number>
  /** What the rules still find after the replacement: a sign of a hole in the rules. */
  residual: Record<string, number>
}

function isWellFormed(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code >= 0xD800 && code <= 0xDBFF) {
      const next = text.charCodeAt(i + 1)
      if (!(next >= 0xDC00 && next <= 0xDFFF)) return false
      i++
    } else if (code >= 0xDC00 && code <= 0xDFFF) {
      return false
    }
  }
  return true
}

function collect(text: string, detectors: Detector[]): Span[] {
  const all: Span[] = []
  for (const detect of detectors) {
    for (const s of detect(text)) {
      if (s.end > s.start) all.push(s)
    }
  }
  return all
}

/** Drops overlaps: heavier first, then longer (in characters), then earlier, then by detector order. */
function resolve(text: string, spans: Span[]): Span[] {
  const order = spans.map((s, i) => ({ s, i, len: charLength(text.slice(s.start, s.end)) }))
  order.sort((a, b) => b.s.weight - a.s.weight || b.len - a.len || a.s.start - b.s.start || a.i - b.i)
  // Taken positions are marked in a map: a check and a mark cost the span length, not a scan of the kept spans.
  const taken = new Uint8Array(text.length)
  const kept: Span[] = []
  for (const { s } of order) {
    let free = true
    for (let p = s.start; p < s.end && free; p++) free = taken[p] === 0
    if (!free) continue
    taken.fill(1, s.start, s.end)
    kept.push(s)
  }
  return kept.sort((a, b) => a.start - b.start)
}

/** Value for the table: trimmed, a line break or a tab inside becomes one space (it would break JSON around a tag). */
function tableValue(raw: string): string {
  return phpTrim(raw).replace(/[\t\n\v\f\r\x85\u180E\p{Z}]*[\r\n\t\v\f][\t\n\v\f\r\x85\u180E\p{Z}]*/gu, ' ')
}

const NAME_WORD = /^\p{L}{3,}$/u

function remember(text: string, spans: Span[], vault: Vault): void {
  for (const s of spans) {
    if (s.kind !== KIND.NAME) continue
    const word = text.slice(s.start, s.end)
    if (NAME_WORD.test(word) && !notPerson(word)) vault.learn(word, s.key)
  }
}

const CAPITAL_NAME = /^\p{Lu}\p{Ll}+$/u
const SURNAME_STEM = /^(\p{Lu}\p{Ll}+(?:ов|ев|ёв|ин|ын))(?:а|у|ым|ом|е|ой|ую|ых|ыми|ы)?$/u
const ADJECTIVE_STEM = /^(\p{Lu}\p{Ll}+(?:ск|цк))(?:ий|ого|ому|им|ом|ая|ой|ую|ие|их|ими)$/u

/**
 * The stem of an accepted word and its case endings: "Абдрахманова" → "Абдрахманов" + (а|у|ой…),
 * "Гульнара" → "Гульнар" + (а|ы|е|у|ой…), "Ким" → "Ким" + (|а|у|ом|е). A word that is not capitalised — as is.
 */
function nameForms(word: string): [string, string] {
  if (!CAPITAL_NAME.test(word)) return [word, '']
  const surname = SURNAME_STEM.exec(word)
  if (surname !== null) return [surname[1]!, '(?:а|у|ым|ом|е|ой|ую|ых|ыми|ы)?']
  const adjective = ADJECTIVE_STEM.exec(word)
  if (adjective !== null) return [adjective[1]!, '(?:ий|ого|ому|им|ом|ая|ой|ую|ие|их|ими)']
  const stem = word.slice(0, -1)
  const last = word.slice(-1)
  if (last === 'а' || last === 'я') return [stem, '(?:а|я|ы|и|е|у|ю|ой|ей)']
  if (last === 'й' || last === 'ь') return [stem, '(?:й|ь|я|ю|ем|ём|е|и)']
  return [word, '(?:а|у|ом|ем|е|ы)?']
}

/**
 * Words already taken as a name or a surname in this request — where the rules did not recognise them, in any
 * case: the card gave "Абдрахманова", the employee asked "что у Абдрахмановой". Every form has a tag of its own:
 * the value comes back in the case it stood in.
 */
function known(text: string, vault: Vault): Span[] {
  const names = vault.names()
  if (names.size === 0) return []
  const seen = new Set<string>()
  const alts: string[] = []
  for (const word of names.keys()) {
    const [stem, endings] = nameForms(word)
    const alt = stem + endings
    if (seen.has(alt)) continue
    seen.add(alt)
    alts.push(alt)
  }
  const out: Span[] = []
  for (let i = 0; i < alts.length; i += 200) {
    const re = rx(String.raw`(?<![\p{L}\p{N}\[_])(?:` + alts.slice(i, i + 200).join('|') + String.raw`)(?![\p{L}\p{N}\]_])`)
    for (const m of matchAll(re, text)) {
      out.push({ start: m.index, end: m.index + m[0].length, kind: KIND.NAME, weight: WEIGHT[KIND.NAME], key: names.get(m[0]) ?? m[0].toLowerCase() })
    }
  }
  return out
}

/**
 * Remembers the names of a text in the vault without masking it. Shield calls it for every message before
 * masking: a surname from a later message is hidden in an earlier one where it stands alone.
 * @throws MaskError when the text is not well-formed Unicode
 */
export function learn(text: string, vault: Vault, detectors: Detector[] = DETECTORS): void {
  if (text === '') return
  if (!isWellFormed(text)) throw new MaskError('text is not well-formed Unicode')
  remember(text, resolve(text, collect(text, detectors)), vault)
}

const TAG = /\[\p{Lu}+_\d+\]/gu

function residual(masked: string, detectors: Detector[]): Record<string, number> {
  const clean = masked.replace(TAG, ' ')
  const left: Record<string, number> = {}
  for (const s of resolve(clean, collect(clean, detectors))) left[s.kind] = (left[s.kind] ?? 0) + 1
  return left
}

/**
 * Replaces personal data in one text with tags. Synchronous: a large text holds the event loop for its whole
 * length (see docs/PRIVACY.md, "Размер текста") — the caller caps or chunks attachments.
 * @param vault shared tag table of the request; omitted — a fresh one for this text
 * @param detectors the rules; the canonical set unless a test passes its own
 * @throws MaskError when the text is not well-formed Unicode
 */
export function mask(text: string, vault: Vault = new Vault(), detectors: Detector[] = DETECTORS): MaskResult {
  if (text === '') return { text: '', map: vault.map(), stats: {}, residual: {} }
  if (!isWellFormed(text)) throw new MaskError('text is not well-formed Unicode')
  const found = collect(text, detectors)
  let spans = resolve(text, found)
  remember(text, spans, vault)
  const extra = known(text, vault)
  if (extra.length > 0) spans = resolve(text, [...found, ...extra])
  const stats: Record<string, number> = {}
  const seen = new Set<string>()
  let out = ''
  let cursor = 0
  for (const s of spans) {
    const tag = vault.tag(s.kind, s.key, tableValue(text.slice(s.start, s.end)))
    if (!seen.has(tag)) {
      seen.add(tag)
      stats[s.kind] = (stats[s.kind] ?? 0) + 1
    }
    out += text.slice(cursor, s.start) + tag
    cursor = s.end
  }
  out += text.slice(cursor)
  return { text: out, map: vault.map(), stats, residual: spans.length === 0 ? {} : residual(out, detectors) }
}
