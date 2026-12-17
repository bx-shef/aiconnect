// Hides personal data before a text goes to a model: one pass, every detector reports spans,
// overlaps are settled by weight, the spans are replaced with tags [ТЕЛЕФОН_1], [EMAIL_1]…
// One value — one tag. Words of a name standing together ("Наталья Петрова") are one person and one
// tag "Пользовательница-1" (person.ts): the model declines it, the name comes back in the same case.
// The real values stay in the vault on our server.
// This lowers the risk, it is not a guarantee: see the `limits` section of the shared vectors.
// A port of shef.toolsai lib/privacy/masker.php and vault.php.

import { KIND, WEIGHT } from './kinds'
import type { Span } from './kinds'
import { DETECTORS, notPerson, surnamesNear } from './detectors'
import type { Detector } from './detectors'
import { dictionaryBase } from './names'
import { caseIn, caseMatch, female as guessFemale, label, labelIn, nominative, patronymic, PERSON_SOURCE, surnameLike } from './person'
import { charLength, matchAll, phpTrim, rx, SPACE_CLASS } from './pattern'

/** The text could not be processed: it must not be sent to a provider as is. */
export class MaskError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MaskError'
  }
}

const foldName = (value: string): string => value.toLowerCase().replace(/ё/g, 'е')

const NAME_WORD_SPLIT = /[ -]/u

/**
 * Tag table of one model request: "[ТЕЛЕФОН_1]" → the real value, "Пользовательница-1" → the name in the
 * nominative. Lives in memory only. One table for every message of the request: one person gets one tag in the
 * whole conversation. Numbers go in order of appearance, so the same history yields the same tags on every request.
 */
export class Vault {
  private readonly tags = new Map<string, string>()
  private readonly values = new Map<string, string>()
  private readonly counter = new Map<string, number>()
  /** person tag → words, surnames, female */
  private readonly people = new Map<string, { words: string[], surnames: string[], female: boolean }>()
  private readonly known = new Map<string, string>()
  /** stem of a word (wordForms) → accepted words with this stem, in order */
  private readonly stems = new Map<string, string[]>()
  /** accepted word → its order number and the pattern of its forms (null — the word itself only) */
  private readonly forms = new Map<string, { n: number, re: RegExp | null }>()
  /** set of the words of a name (sorted, joined by "\0") → person tags with it */
  private readonly bySet = new Map<string, string[]>()
  /** word of a name → person tags with it */
  private readonly byWord = new Map<string, Set<string>>()

  /**
   * How many people with one word of a name are still gone over. More — "Смирнова" fits too many, and a new name
   * gets a tag of its own at once: the tags are not merged, but the time does not grow with the namesakes either.
   */
  private static readonly CAP = 64
  /** Words in a name for which every subset is gone over (2^6 − 1 sets). */
  private static readonly SUBSET_WORDS = 6

  /**
   * Remembers a word taken as a name or a surname: from now on it is hidden where it stands alone too
   * (a "LAST_NAME" data field, "Смирнова просила перезвонить").
   */
  learn(word: string, key: string): void {
    if (this.known.has(word)) return
    this.known.set(word, key)
    const [rawStem, endings] = wordForms(word)
    const stem = foldName(rawStem)
    this.forms.set(word, { n: this.forms.size, re: endings === '' ? null : new RegExp('^' + escapeRx(stem) + endings + '$', 'u') })
    const list = this.stems.get(stem)
    if (list === undefined) this.stems.set(stem, [word])
    else list.push(word)
  }

  /**
   * Accepted words of which `word` is a form ("Гульнаре" → "Гульнара", "Абдрахмановой" → "Абдрахманова"),
   * in the order they were accepted; a word without case forms (not capitalised) — only itself. Looked up by the
   * stem: a form ending is at most three letters (wordForms), so the candidates are the words whose stem is `word`
   * without its last 0–3 letters. The time does not depend on the number of accepted words.
   */
  formsOf(word: string): string[] {
    if (this.known.size === 0) return []
    word = foldName(word)
    const chars = Array.from(word)
    const candidates: Array<{ n: number, known: string }> = []
    const seen = new Set<string>()
    for (let cut = 0; cut <= 3 && cut < chars.length; cut++) {
      for (const known of this.stems.get(cut === 0 ? word : chars.slice(0, chars.length - cut).join('')) ?? []) {
        if (seen.has(known)) continue
        seen.add(known)
        candidates.push({ n: this.forms.get(known)!.n, known })
      }
    }
    candidates.sort((a, b) => a.n - b.n)
    const out: string[] = []
    for (const { known } of candidates) {
      const re = this.forms.get(known)!.re
      if (re === null ? foldName(known) === word : re.test(word)) out.push(known)
    }
    return out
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

  /**
   * The tag of a person: "Пользователь-N" or "Пользовательница-N"; the number is the request-wide name counter.
   *
   * One person — one tag where he is named differently: "Смирнова" and "Ольга Смирнова" (a shared surname, the
   * words of one are a part of the words of the other, the same gender) get one tag, the table keeps the full
   * name. A bare first name ("Ольга") is not attached to a full one: the client "Ольга" and the employee
   * "Ольга Иванова" are different people. Two candidates fit — a new tag: no guessing.
   *
   * @param key the nominative name in lower case: one person — one tag
   * @param value the nominative name as it comes back in an answer
   * @param surnames words of the name (lower case, nominative) that are not dictionary names
   */
  person(key: string, value: string, female: boolean, surnames: string[] = []): string {
    const id = KIND.NAME + '|' + key
    const existing = this.tags.get(id)
    if (existing !== undefined) return existing
    const words = key.split(NAME_WORD_SPLIT)
    const match = surnames.length === 0 ? null : this.samePerson(words, female, surnames)
    if (match !== null) {
      this.tags.set(id, match)
      const known = this.people.get(match)!
      if (words.length > known.words.length) {
        this.people.set(match, { words, surnames: [...new Set([...known.surnames, ...surnames])], female })
        this.index(match, words)
        this.values.set(match, value)
      }
      return match
    }
    const n = (this.counter.get(KIND.NAME) ?? 0) + 1
    this.counter.set(KIND.NAME, n)
    const tag = label(female, n)
    this.tags.set(id, tag)
    this.values.set(tag, value)
    this.people.set(tag, { words, surnames, female })
    this.index(tag, words)
    return tag
  }

  /**
   * The same person as one already in the table: the same gender, a shared surname or patronymic, and the words of
   * one are a part of the words of the other. Two or more fit — null (no guessing). The candidates come from the
   * indexes, not from going over every person: thousands of namesakes or people with one patronymic took quadratic
   * time otherwise.
   *
   * Whose words are a part of ours is looked up by the exact set for every subset of our words; whose words include
   * ours — by the shortest list of people with one of our words. A list longer than CAP — null at once.
   */
  private samePerson(words: string[], female: boolean, surnames: string[]): string | null {
    const set = [...new Set(words)].sort()
    const candidates = new Set<string>()
    if (set.length <= Vault.SUBSET_WORDS) {
      for (let mask = 1, all = 1 << set.length; mask < all; mask++) {
        const subset = set.filter((_, i) => (mask & (1 << i)) !== 0)
        for (const tag of this.bySet.get(subset.join('\0')) ?? []) candidates.add(tag)
      }
    } else {
      for (const word of set) {
        const list = this.byWord.get(word)
        if (list === undefined) continue
        if (list.size > Vault.CAP) return null
        for (const tag of list) candidates.add(tag)
      }
    }
    let shortest: Set<string> | null = null
    for (const word of set) {
      const list = this.byWord.get(word) ?? new Set<string>()
      if (shortest === null || list.size < shortest.size) shortest = list
    }
    if (shortest !== null && shortest.size > Vault.CAP) return null
    for (const tag of shortest ?? []) candidates.add(tag)
    let found: string | null = null
    for (const tag of candidates) {
      const known = this.people.get(tag)!
      if (known.female === female && surnames.some(s => known.surnames.includes(s))
        && (words.every(w => known.words.includes(w)) || known.words.every(w => words.includes(w)))) {
        if (found !== null) return null
        found = tag
      }
    }
    return found
  }

  private index(tag: string, words: string[]): void {
    const set = [...new Set(words)].sort()
    const key = set.join('\0')
    const list = this.bySet.get(key)
    if (list === undefined) this.bySet.set(key, [tag])
    else list.push(tag)
    for (const word of set) {
      const tags = this.byWord.get(word)
      if (tags === undefined) this.byWord.set(word, new Set([tag]))
      else tags.add(tag)
    }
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

const DECODED_CHAR = /^[\p{L}\p{N} +@.\-()_]$/u
const JSON_ESCAPE = /(?<!\\)((?:\\\\)*)\\u([0-9a-fA-F]{4})/g
const HTML_ENTITY = /&#(?:([0-9]{1,7})|[xX]([0-9a-fA-F]{1,6}));/g

function decodedChar(code: number, raw: string): string {
  // Surrogates and code points beyond Unicode are not characters (mb_chr gives false in the canon).
  if (code > 0x10FFFF || (code >= 0xD800 && code <= 0xDFFF)) return raw
  const c = String.fromCodePoint(code)
  return DECODED_CHAR.test(c) ? c : raw
}

/**
 * Records behind which the rules see no letters and digits: a letter as a JSON escape (backslash, "u", four hex digits), "&#1054;&#1083;" and
 * "&#x41e;" (HTML), the non-breaking space "&nbsp;" and U+00A0. Only letters, digits, a space and "+@.-()_" are
 * decoded: a quote or a backslash from a record would break the JSON it stood in.
 */
export function decode(text: string): string {
  if (!text.includes('\\u') && !text.includes('&') && !text.includes('\u00A0')) return text
  const out = text.replace(/\u00A0|&nbsp;/g, ' ')
    // "\\u0041" is a backslash escaped by itself, not a record of a letter.
    .replace(JSON_ESCAPE, (all: string, slashes: string, hex: string) => slashes + decodedChar(parseInt(hex, 16), all.slice(slashes.length)))
  return out.replace(HTML_ENTITY, (all: string, dec: string | undefined, hex: string | undefined) =>
    decodedChar(hex !== undefined && hex !== '' ? parseInt(hex, 16) : parseInt(dec!, 10), all))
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

const SPACES = new RegExp(SPACE_CLASS + '+', 'gu')
const LINE_BREAK = new RegExp(SPACE_CLASS + String.raw`*[\r\n\t\v\f]` + SPACE_CLASS + '*', 'gu')

/** Value for the table: trimmed, a line break or a tab inside becomes one space (it would break JSON around a tag). */
function tableValue(raw: string): string {
  return phpTrim(raw).replace(LINE_BREAK, ' ')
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
const escapeRx = (value: string): string => value.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&')

/**
 * The stem of an accepted word and its case endings: "Абдрахманова" → "Абдрахманов" + (а|у|ой…),
 * "Гульнара" → "Гульнар" + (а|ы|е|у|ой…), "Ким" → "Ким" + (|а|у|ом|е). A word that is not capitalised — as is.
 */
export function wordForms(word: string): [string, string] {
  if (!CAPITAL_NAME.test(word)) return [word, '']
  const surname = SURNAME_STEM.exec(word)
  if (surname !== null) return [surname[1]!, '(?:а|у|ым|ом|е|ой|ую|ых|ыми|ы)?']
  const adjective = ADJECTIVE_STEM.exec(word)
  if (adjective !== null) return [adjective[1]!, '(?:ий|ого|ому|им|ом|ая|ой|ую|ие|их|ими)']
  const chars = Array.from(word)
  const stem = chars.slice(0, -1).join('')
  const last = chars[chars.length - 1]
  if (last === 'а' || last === 'я') return [stem, '(?:а|я|ы|и|е|у|ю|ой|ей)']
  if (last === 'й' || last === 'ь') return [stem, '(?:й|ь|я|ю|ем|ём|е|и|ью)']
  return [word, '(?:а|у|ом|ем|е|ы)?']
}

/**
 * Words already taken as a name or a surname in this request — where the rules did not recognise them, in any
 * case: the card gave "Абдрахманова", the employee asked "что у Абдрахмановой".
 */
const TEXT_WORD = rx(String.raw`(?<![\p{L}\p{N}\[_])\p{L}+(?![\p{L}\p{N}\]_])`)

function known(text: string, vault: Vault): Span[] {
  const names = vault.names()
  if (names.size === 0) return []
  const out: Span[] = []
  // Every word of the text is looked up by its stem in the table (Vault.formsOf), not by a pattern of all accepted
  // words: that one went over the text once per 200 words, and the time grew quadratically.
  for (const m of matchAll(TEXT_WORD, text)) {
    if (vault.formsOf(m[0]).length === 0) continue
    // Every form has a tag of its own: the value comes back in the case it stood in.
    out.push({ start: m.index, end: m.index + m[0].length, kind: KIND.NAME, weight: WEIGHT[KIND.NAME], key: names.get(m[0]) ?? m[0].toLowerCase() })
  }
  return out
}

/** A word accepted earlier in this request of which `word` is a form: "Гульнаре" → "Гульнара". */
function learnedForm(word: string, vault: Vault): string | null {
  return vault.formsOf(word).find(knownWord => knownWord !== word) ?? null
}

interface Person { value: string, female: boolean, surnames: string[] }
type Piece = { start: number, end: number, kind: string, span: Span, person?: undefined } | { start: number, end: number, kind: string, span?: undefined, person: Person }

// `$` without the `m` flag is the very end of the string in JS, as `D` makes it in the canon: "Ольга \nСмирнова" is
// two people, the line break is not swallowed into one tag.
const GAP = /^(?:[ \t]+|-)$/u

/**
 * The name in the nominative for the given gender and its words that are not dictionary names (lower case) —
 * to merge tags in the vault.
 */
function nominativeName(text: string, group: Span[], words: string[], bases: Array<string | null>, learned: Array<string | null>, isFemale: boolean): [string, string[]] {
  const nominatives: string[] = []
  const surnames: string[] = []
  words.forEach((word, i) => {
    let nom = nominative(word, bases[i]!, isFemale)
    if (nom === word && learned[i] !== null) nom = nominative(learned[i]!, null, isFemale)
    nominatives.push(nom)
    // Tags are merged by a surname or a patronymic only: the rare name "Гульнара" is not a surname.
    if (bases[i] === null && (surnameLike(nom) || patronymic(nom))) surnames.push(nom.toLowerCase())
  })
  // A space between the words; a double surname keeps its dash: "Петров-Водкин".
  let value = nominatives[0]!
  for (let i = 1; i < group.length; i++) {
    value += (group[i]!.start === group[i - 1]!.end + 1 && text[group[i - 1]!.end] === '-' ? '-' : ' ') + nominatives[i]!
  }
  return [value, surnames]
}

/**
 * Fragments to replace: words of a name in a row (spaces or a dash between them) are one person: the name in the
 * nominative and the gender. The rest — as found. Ready-made tags of the text (key "tag:") are not names.
 * A word outside the dictionary that the rules did not bring to the nominative ("Гульнаре") takes the form of a
 * word accepted earlier in this request ("Гульнара" from a card field).
 */
function people(text: string, spans: Span[], vault: Vault): Piece[] {
  const out: Piece[] = []
  let group: Span[] = []
  const flush = (): void => {
    if (group.length === 0) return
    const words = group.map(s => text.slice(s.start, s.end))
    const bases = group.map(s => dictionaryBase(s.key))
    const learned = words.map((word, i) => bases[i] === null ? learnedForm(word, vault) : null)
    const first = group[0]!
    const last = group[group.length - 1]!
    const surface = text.slice(first.start, last.end)
    const guess = guessFemale(words.map((w, i) => learned[i] ?? w), bases)
    // The gender is checked by declining back: "Саше Петровой" is not "Саша Петров", though Саша is a male name.
    // Neither gender gives the source string — the words stay as they stood: the name is not distorted.
    let person: Person | null = null
    for (const tryFemale of [guess, !guess]) {
      const [candidate, candidateSurnames] = nominativeName(text, group, words, bases, learned, tryFemale)
      if (caseMatch(candidate, tryFemale, surface) !== null) {
        person = { value: candidate, female: tryFemale, surnames: candidateSurnames }
        break
      }
    }
    if (person === null) {
      const surnames: string[] = []
      words.forEach((word, i) => {
        if (bases[i] === null && (surnameLike(word) || patronymic(word))) surnames.push(word.toLowerCase())
      })
      person = { value: phpTrim(surface).replace(SPACES, ' '), female: guess, surnames }
    }
    out.push({ start: first.start, end: last.end, kind: KIND.NAME, person })
    group = []
  }
  for (const s of spans) {
    const isName = s.kind === KIND.NAME && !s.key.startsWith('tag:')
    const prev = group[group.length - 1]
    // Two dictionary names in a row are two people: "Позвонил Иван Сергею".
    const twoFirst = prev !== undefined && dictionaryBase(prev.key) !== null && dictionaryBase(s.key) !== null
    if (isName && prev !== undefined && !twoFirst && GAP.test(text.slice(prev.end, s.start))) {
      group.push(s)
      continue
    }
    flush()
    if (isName) {
      group.push(s)
      continue
    }
    out.push({ start: s.start, end: s.end, kind: s.kind, span: s })
  }
  flush()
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
  const decoded = decode(text)
  remember(decoded, resolve(decoded, collect(decoded, detectors)), vault)
}

const TAG = /\[\p{Lu}+_[0-9]+\]/gu
const PERSON_TAG = rx(PERSON_SOURCE, 'g')

function residual(masked: string, detectors: Detector[]): Record<string, number> {
  // A person tag — in any case: "Пользовательнице-1".
  const clean = masked.replace(TAG, ' ').replace(PERSON_TAG, ' ')
  const left: Record<string, number> = {}
  for (const s of resolve(clean, collect(clean, detectors))) left[s.kind] = (left[s.kind] ?? 0) + 1
  return left
}

const HAS_SPACE_OR_DASH = new RegExp('[' + SPACE_CLASS.slice(1, -1) + '-]', 'u')

/**
 * Replaces personal data in one text with tags. Synchronous: a large text holds the event loop for its whole
 * length (see docs/PRIVACY.md, "Размер текста") — the caller caps or chunks attachments.
 * @param vault shared tag table of the request; omitted — a fresh one for this text
 * @param dataNames the text is an instruction (a system message: a prompt, a list of tags) and these are the keys
 *   of the names from the data of the request: a single dictionary name not among them stays as is — "Алиса — VIP",
 *   "Ирина-тур". A full name and a name from the conversation are hidden here too. null — the whole text is data
 * @param detectors the rules; the canonical set unless a test passes its own
 * @throws MaskError when the text is not well-formed Unicode
 */
export function mask(text: string, vault: Vault = new Vault(), dataNames: ReadonlySet<string> | null = null, detectors: Detector[] = DETECTORS): MaskResult {
  if (text === '') return { text: '', map: vault.map(), stats: {}, residual: {} }
  if (!isWellFormed(text)) throw new MaskError('text is not well-formed Unicode')
  text = decode(text)
  const found = collect(text, detectors)
  let spans = resolve(text, found)
  remember(text, spans, vault)
  let extra = known(text, vault)
  if (extra.length > 0) {
    // A surname next to a name recognised by the request table: "Гульнара Ахметова".
    extra = [...extra, ...surnamesNear(text, extra)]
    spans = resolve(text, [...found, ...extra])
  }
  const stats: Record<string, number> = {}
  const seen = new Set<string>()
  let out = ''
  let cursor = 0
  let kept = 0
  for (const piece of people(text, spans, vault)) {
    const person = piece.person
    if (dataNames !== null && person !== undefined && !HAS_SPACE_OR_DASH.test(person.value)) {
      const key = person.value.toLowerCase()
      if (dictionaryBase(key) !== null && !dataNames.has(key)) {
        kept++
        continue
      }
    }
    let tag = person === undefined
      ? vault.tag(piece.span.kind, piece.span.key, tableValue(text.slice(piece.start, piece.end)))
      : vault.person(person.value.toLowerCase(), person.value, person.female, person.surnames)
    if (!seen.has(tag)) {
      seen.add(tag)
      stats[piece.kind] = (stats[piece.kind] ?? 0) + 1
    }
    if (person !== undefined) {
      // The tag in the case of the name: "Позовите Пользовательницу-1".
      const n = parseInt(tag.slice(tag.lastIndexOf('-') + 1), 10)
      tag = labelIn(person.female, n, caseIn(person.value, person.female, text.slice(piece.start, piece.end)))
    }
    out += text.slice(cursor, piece.start) + tag
    cursor = piece.end
  }
  out += text.slice(cursor)
  const left = spans.length === 0 ? {} : residual(out, detectors)
  // Names of an instruction left on purpose are not a hole.
  const names = left[KIND.NAME]
  if (kept > 0 && names !== undefined) {
    const adjusted = Object.entries(left).map(([kind, count]): [string, number] => [kind, kind === KIND.NAME ? count - kept : count])
    return { text: out, map: vault.map(), stats, residual: Object.fromEntries(adjusted.filter(([, count]) => count > 0)) }
  }
  return { text: out, map: vault.map(), stats, residual: left }
}
