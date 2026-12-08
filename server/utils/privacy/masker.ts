// Hides personal data before a text goes to a model: one pass, every detector reports spans,
// overlaps are settled by weight, the spans are replaced with tags [ИМЯ_1], [ТЕЛЕФОН_1]…
// One value — one tag. The real values stay in the vault on our server.
// This lowers the risk, it is not a guarantee: see the `limits` section of the shared vectors.

import { KIND, WEIGHT } from './kinds'
import type { Span } from './kinds'
import { DETECTORS } from './detectors'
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
  const kept: Span[] = []
  for (const { s } of order) {
    if (!kept.some(k => s.start < k.end && k.start < s.end)) kept.push(s)
  }
  return kept.sort((a, b) => a.start - b.start)
}

const NAME_WORD = /^\p{L}{3,}$/u

function remember(text: string, spans: Span[], vault: Vault): void {
  for (const s of spans) {
    if (s.kind !== KIND.NAME) continue
    const word = text.slice(s.start, s.end)
    if (NAME_WORD.test(word)) vault.learn(word, s.key)
  }
}

/** Words already taken as a name or a surname in this request — where the rules did not recognise them. */
function known(text: string, vault: Vault): Span[] {
  const names = vault.names()
  if (names.size === 0) return []
  const words = [...names.keys()].sort((a, b) => charLength(b) - charLength(a) || (a < b ? -1 : a > b ? 1 : 0))
  const out: Span[] = []
  for (let i = 0; i < words.length; i += 200) {
    const re = rx(String.raw`(?<![\p{L}\p{N}\[_])(?:` + words.slice(i, i + 200).join('|') + String.raw`)(?![\p{L}\p{N}\]_])`)
    for (const m of matchAll(re, text)) {
      out.push({ start: m.index, end: m.index + m[0].length, kind: KIND.NAME, weight: WEIGHT[KIND.NAME], key: names.get(m[0])! })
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
 * @param vault shared tag table of the request; omitted — a fresh one for this text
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
    const tag = vault.tag(s.kind, s.key, phpTrim(text.slice(s.start, s.end)))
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
