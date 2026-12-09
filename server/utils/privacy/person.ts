// A person's tag is a declinable word with a number: "Пользователь-1" (a man), "Пользовательница-2" (a woman).
// The model declines it as a plain word ("передайте Пользовательнице-2"), and the name comes back in the same case
// ("передайте Наталье Петровой"). In the tag table the name is in the nominative, the gender is the word of the tag.
// A port of shef.toolsai lib/privacy/personname.php.

import { dictionaryBase } from './names'
import { phpTrim, SPACE_CLASS } from './pattern'

export const MALE = 'Пользователь'
export const FEMALE = 'Пользовательница'

export const NOM = 0
export const GEN = 1
export const DAT = 2
export const ACC = 3
export const INS = 4
export const PRE = 5

const lower = (value: string): string => value.toLowerCase()
/** The word without its last `n` characters (code points), as `mb_substr($w, 0, -$n)`. */
const cut = (word: string, n: number): string => Array.from(word).slice(0, -n).join('')

const PATRONYMIC_END = /(?:ович|евич|ьич|овна|евна|ична)(?:а|у|ем|е|ы|ой)?$/u
const PATRONYMIC_BARE = /(?:ович|евич|ьич|овна|евна|ична)$/u
const SURNAME_LIKE = /(?:ов|ев|ёв|ин|ын|ова|ева|ёва|ина|ына|ский|цкий|ская|цкая|енко|ук|юк|ич|ян|дзе|швили)$/u
const MALE_PATRONYMIC = /(?:ович|евич|ьич)$/u

/** A patronymic by its ending: "Ринатовна", "Ивановича". */
export function patronymic(word: string): boolean {
  return PATRONYMIC_END.test(lower(word))
}

/** The word looks like a surname by its ending: tags of one person are merged by such words (Vault.person). */
export function surnameLike(word: string): boolean {
  const w = lower(word)
  return SURNAME_LIKE.test(w) && !MALE_PATRONYMIC.test(w)
}

/** Male names ending in -а/-я: the ending says female, the person is a man. */
const MALE_A = new Set(['Никита', 'Илья', 'Данила', 'Дима', 'Саша', 'Лёша', 'Леша', 'Ваня', 'Вова', 'Володя', 'Гена', 'Гриша',
  'Женя', 'Костя', 'Коля', 'Миша', 'Паша', 'Петя', 'Рома', 'Серёжа', 'Сережа', 'Слава', 'Толя', 'Федя', 'Юра', 'Андрюша', 'Фома', 'Кузьма', 'Савва', 'Лука'])

/** Female names without -а/-я. */
const FEMALE_SOFT = new Set(['Любовь', 'Нинель', 'Юдифь', 'Эсфирь'])

/** A fleeting vowel: the stem of the oblique cases. */
const STEM: Record<string, string> = { Павел: 'Павл', Пётр: 'Петр', Лев: 'Льв' }

/** Which part of a name a field needs: first, last, middle; '' — not one of these fields. */
export function fieldPart(field: string): '' | 'first' | 'last' | 'middle' {
  switch (field) {
    case 'NAME': case 'FIRST_NAME': case 'firstName': return 'first'
    case 'LAST_NAME': case 'lastName': return 'last'
    case 'SECOND_NAME': case 'secondName': case 'middleName': return 'middle'
    default: return ''
  }
}

/**
 * The part of a name for a CRM field: "NAME" — the first name, "LAST_NAME" — the surname, "SECOND_NAME" — the
 * patronymic. The first name is a dictionary word or the word before the patronymic, the patronymic goes by its
 * ending, the surname is the rest. No first name found — "NAME" gets the whole name.
 */
export function part(value: string, field: string): string {
  const words = value.split(' ')
  const need = fieldPart(field)
  if (need === '') return value
  if (words.length === 1) {
    // One word goes to its own field; a word of unknown kind ("Ким", "Гульнара") — where the model put it.
    const isPatronymic = PATRONYMIC_BARE.test(value)
    const isFirst = !isPatronymic && dictionaryBase(lower(value)) !== null
    const isLast = !isPatronymic && !isFirst && surnameLike(value)
    if (need === 'first') return isPatronymic || isLast ? '' : value
    if (need === 'last') return isFirst || isPatronymic ? '' : value
    return isPatronymic ? value : ''
  }
  let middle: number | null = null
  let first: number | null = null
  for (let i = 0; i < words.length; i++) {
    if (PATRONYMIC_BARE.test(words[i]!)) {
      middle = i
      break
    }
  }
  for (let i = 0; i < words.length; i++) {
    if (i !== middle && dictionaryBase(lower(words[i]!)) !== null) {
      first = i
      break
    }
  }
  if (first === null && middle !== null && middle > 0) first = middle - 1
  const rest = words.filter((_, i) => i !== first && i !== middle)
  if (need === 'first') return first !== null ? words[first]! : value
  if (need === 'last') return first !== null || middle !== null ? rest.join(' ') : ''
  return middle !== null ? words[middle]! : ''
}

/** A tag by gender and number. */
export function label(female: boolean, n: number): string {
  return (female ? FEMALE : MALE) + '-' + n
}

const FEMALE_FORMS = ['Пользовательница', 'Пользовательницы', 'Пользовательнице', 'Пользовательницу', 'Пользовательницей', 'Пользовательнице']
const MALE_FORMS = ['Пользователь', 'Пользователя', 'Пользователю', 'Пользователя', 'Пользователем', 'Пользователе']

/** The tag word in a case: in a request the tag stands in the case of the name ("Позовите Пользовательницу-1"). */
export function labelIn(female: boolean, n: number, grammaticalCase: number): string {
  return (female ? FEMALE_FORMS : MALE_FORMS)[grammaticalCase] + '-' + n
}

/** The case a name stands in: "Наталью Петрову" for "Наталья Петрова" is accusative. Not recognised — nominative. */
export function caseIn(name: string, female: boolean, surface: string): number {
  return caseMatch(name, female, surface) ?? NOM
}

const SPACES = new RegExp(SPACE_CLASS + '+', 'gu')

/** The case in which declining the name gives exactly `surface` (spaces as one); null — none. */
export function caseMatch(name: string, female: boolean, surface: string): number | null {
  const s = phpTrim(surface).replace(SPACES, ' ')
  for (const c of [NOM, ACC, GEN, DAT, INS, PRE]) {
    if (decline(name, female, c) === s) return c
  }
  return null
}

/** A person tag in a text: the tag word in any case and letter case, a dash, a number. Groups: 1 — word, 2 — number. PCRE dialect. */
export const PERSON_SOURCE = String.raw`(?<![\p{L}\p{N}_])((?i:пользовател\p{L}{0,6}))\\?-([0-9]+)(?![\p{L}\p{N}_])`

/** The case by the tag word: "Пользовательницу" — accusative, "Пользователем" — instrumental. */
export function caseOf(word: string): number {
  const w = lower(word)
  const female = w.startsWith('пользовательниц')
  const end = Array.from(w).slice(Array.from(female ? 'пользовательниц' : 'пользовател').length).join('')
  if (female) {
    switch (end) {
      case 'ы': return GEN
      case 'е': return DAT
      case 'у': return ACC
      case 'ей': case 'ею': return INS
      default: return NOM
    }
  }
  switch (end) {
    case 'я': return GEN
    case 'ю': return DAT
    case 'ем': return INS
    case 'е': return PRE
    default: return NOM
  }
}

/** Whether a tag is a woman's: by the tag word in the table. */
export function isFemaleLabel(tag: string): boolean {
  return lower(tag).startsWith('пользовательниц')
}

/**
 * Gender by the words of a name as they stand in the text: a dictionary name, then a patronymic, then a surname.
 * Not clear — male.
 * @param bases the dictionary form for each word (null — not a dictionary name)
 */
export function female(words: string[], bases: Array<string | null>): boolean {
  for (const b of bases) {
    if (b !== null && b !== '') return femaleFirstName(b)
  }
  for (const word of words) {
    if (/(?:овн|евн|ичн)(?:а|ы|е|у|ой)$/u.test(word)) return true
    if (/(?:ович|евич|ьич)(?:а|у|ем|е)?$/u.test(word)) return false
  }
  for (const word of words) {
    if (/(?:ова|ева|ёва|ина|ына|ой|ую|ская|цкая|скую|цкую)$/u.test(word)) return true
    if (/(?:ов|ев|ёв|ин|ын|ским|цким|ский|цкий|ого|ому|ым|ом)$/u.test(word)) return false
  }
  // A name outside the dictionary ("Гульнара" from a card field): by the ending of the first word.
  const word = words[0]
  if (word !== undefined) return /[ая]$/u.test(word) && !MALE_A.has(word)
  return false
}

function femaleFirstName(base: string): boolean {
  if (FEMALE_SOFT.has(base)) return true
  return /[ая]$/u.test(base) && !MALE_A.has(base)
}

/**
 * The nominative of a word of a name: "Петровой" → "Петрова", "Ивановича" → "Иванович", "Ковальского" → "Ковальский".
 * A dictionary name — its dictionary form. Anything else — as it stands.
 */
export function nominative(word: string, base: string | null, isFemale: boolean): string {
  if (base !== null && base !== '') return base
  let m = /^(\p{Lu}\p{Ll}+(?:ович|евич|ьич))(?:а|у|ем|е)?$/u.exec(word)
  if (m !== null) return m[1]!
  m = /^(\p{Lu}\p{Ll}+(?:овн|евн|ичн|иничн))(?:а|ы|е|у|ой)$/u.exec(word)
  if (m !== null) return m[1]! + 'а'
  m = /^(\p{Lu}\p{Ll}+(?:ов|ев|ёв|ин|ын))(?:а|у|ым|ом|е|ой|ую)?$/u.exec(word)
  if (m !== null) return m[1]! + (isFemale ? 'а' : '')
  m = /^(\p{Lu}\p{Ll}+(?:ск|цк))(?:ий|ого|ому|им|ом|ая|ой|ую)$/u.exec(word)
  if (m !== null) return m[1]! + (isFemale ? 'ая' : 'ий')
  return word
}

/** A whole name (nominative words separated by spaces) in the given case. */
export function decline(name: string, isFemale: boolean, grammaticalCase: number): string {
  if (grammaticalCase === NOM) return name
  // Parts separated by a space or a dash are declined one by one: "Петрову-Водкину".
  return name.split(/([ -])/u).map((p, i) => i % 2 === 0 && p !== '' ? declineWord(p, isFemale, grammaticalCase) : p).join('')
}

function declineWord(w: string, isFemale: boolean, c: number): string {
  const table = (stem: string, ends: string[]): string => stem + ends[c]!

  if (/(?:ович|евич|ьич)$/u.test(w)) return table(w, ['', 'а', 'у', 'а', 'ем', 'е'])
  if (/(?:овна|евна|ична)$/u.test(w)) return table(cut(w, 1), ['а', 'ы', 'е', 'у', 'ой', 'е'])
  // A dictionary name ending in -ин/-ина (Марина, Ирина) is not a surname.
  const firstName = dictionaryBase(lower(w)) !== null
  if (!firstName && /^\p{Lu}\p{Ll}+(?:ов|ев|ёв|ин|ын)$/u.test(w) && !isFemale) return table(w, ['', 'а', 'у', 'а', 'ым', 'е'])
  if (!firstName && /^\p{Lu}\p{Ll}+(?:ова|ева|ёва|ина|ына)$/u.test(w) && isFemale) return table(cut(w, 1), ['а', 'ой', 'ой', 'у', 'ой', 'ой'])
  if (/(?:ский|цкий)$/u.test(w)) return table(cut(w, 2), ['ий', 'ого', 'ому', 'ого', 'им', 'ом'])
  if (/(?:ская|цкая)$/u.test(w)) return table(cut(w, 2), ['ая', 'ой', 'ой', 'ую', 'ой', 'ой'])
  if (Object.hasOwn(STEM, w)) return c === NOM ? w : STEM[w]! + ['', 'а', 'у', 'а', 'ом', 'е'][c]!
  if (w === 'Любовь') return ['Любовь', 'Любови', 'Любови', 'Любовь', 'Любовью', 'Любови'][c]!
  if (/ия$/u.test(w)) return table(cut(w, 1), ['я', 'и', 'и', 'ю', 'ей', 'и'])
  if (/[гкхжшщч]а$/u.test(w)) {
    const hush = /[жшщч]а$/u.test(w)
    return table(cut(w, 1), ['а', 'и', 'е', 'у', hush ? 'ей' : 'ой', 'е'])
  }
  if (/ца$/u.test(w)) return table(cut(w, 1), ['а', 'ы', 'е', 'у', 'ей', 'е'])
  if (/а$/u.test(w)) return table(cut(w, 1), ['а', 'ы', 'е', 'у', 'ой', 'е'])
  if (/я$/u.test(w)) return table(cut(w, 1), ['я', 'и', 'е', 'ю', 'ей', 'е'])
  // Female surnames and names ending in a consonant do not decline: "Анны Ким".
  if (isFemale) return w
  if (/ий$/u.test(w)) return table(cut(w, 1), ['й', 'я', 'ю', 'я', 'ем', 'и'])
  if (/[йь]$/u.test(w)) return table(cut(w, 1), [Array.from(w).pop()!, 'я', 'ю', 'я', 'ем', 'е'])
  if (/[бвгдзклмнпрстфхжшщчц]$/u.test(w)) {
    const hush = /[жшщчц]$/u.test(w)
    return table(w, ['', 'а', 'у', 'а', hush ? 'ем' : 'ом', 'е'])
  }
  return w
}
