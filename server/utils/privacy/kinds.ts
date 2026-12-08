// Kinds of personal data. The kind is also the word inside a tag: [ИМЯ_1], [ТЕЛЕФОН_2].
// The rules are shared by the Tools AI line: PHP (shef.toolsai, lib/privacy) is the canon,
// this port and the Go one (toolsai-assistant) pass the same tests/fixtures/privacy-vectors.json.

export const KIND = {
  EMAIL: 'EMAIL',
  IBAN: 'СЧЁТ',
  CARD: 'КАРТА',
  DOC: 'ДОКУМЕНТ',
  TAXID: 'УНП',
  PHONE: 'ТЕЛЕФОН',
  NUMBER: 'НОМЕР',
  ADDRESS: 'АДРЕС',
  NAME: 'ИМЯ'
} as const

export type Kind = typeof KIND[keyof typeof KIND]

/** Weight settles overlaps: the heavier span wins. Key order is the canonical kind order. */
export const WEIGHT: Record<Kind, number> = {
  [KIND.EMAIL]: 90,
  [KIND.IBAN]: 85,
  [KIND.CARD]: 84,
  [KIND.DOC]: 80,
  [KIND.TAXID]: 78,
  [KIND.PHONE]: 70,
  [KIND.NUMBER]: 60,
  [KIND.ADDRESS]: 50,
  [KIND.NAME]: 40
}

/** Word put instead of a tag the masker never issued (the model "hid" something itself). */
export const PLACEHOLDER_WORD: Record<Kind, string> = {
  [KIND.EMAIL]: '(почта)',
  [KIND.IBAN]: '(счёт)',
  [KIND.CARD]: '(номер карты)',
  [KIND.DOC]: '(документ)',
  [KIND.TAXID]: '(УНП)',
  [KIND.PHONE]: '(телефон)',
  [KIND.NUMBER]: '(номер)',
  [KIND.ADDRESS]: '(адрес)',
  [KIND.NAME]: '(имя)'
}

export const ALL_KINDS = Object.keys(WEIGHT) as Kind[]

const KINDS_ALT = ALL_KINDS.join('|')
/**
 * A tag as a model may write it. Groups 1–2 — bracketed form (with an underscore in any case, without it
 * upper case only: "[Документ 1]" in an answer is a plain footnote), 3–4 — bare form (only as issued:
 * upper case, underscore).
 */
export const ANY_TAG_SOURCE = String.raw`\[\s*((?i:` + KINDS_ALT + String.raw`)(?=_)|(?:` + KINDS_ALT + String.raw`))[\s_]*(\d+)\s*\]|(?<![\p{L}\p{N}_])(` + KINDS_ALT + String.raw`)_(\d+)(?![\p{L}\p{N}_])`

/** A found fragment: UTF-16 offsets, kind, weight and the key that makes equal values share a tag. */
export interface Span {
  start: number
  end: number
  kind: Kind
  weight: number
  key: string
}
