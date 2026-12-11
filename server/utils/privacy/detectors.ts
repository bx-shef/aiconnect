// Detectors of personal data in Russian business text. A port of shef.toolsai lib/privacy
// (tagdetector.php, emaildetector.php, longnumberdetector.php, phonedetector.php, addressdetector.php,
// namedetector.php): the patterns are the same text, see pattern.ts for the dialect.
// Detector order and the order of spans inside one detector are part of the contract: they
// break ties between overlapping spans of equal weight and length.

import { KIND, TAG_SOURCE, WEIGHT } from './kinds'
import type { Kind, Span } from './kinds'
import { AMBIGUOUS_NAMES, NAMES, nameForms, SPECIAL } from './names'
import { after, before, matchAll, rtrimChars, rx, SPACE_CLASS } from './pattern'

export type Detector = (text: string) => Span[]

const lower = (value: string): string => value.toLowerCase()
const digits = (value: string): string => value.replace(/[^0-9]/g, '')
const SPACE_G = new RegExp(SPACE_CLASS, 'gu')
const noSpace = (value: string): string => value.replace(SPACE_G, '')

function span(start: number, value: string, kind: Kind, key: string, weight: number = WEIGHT[kind]): Span {
  return { start, end: start + value.length, kind, weight, key }
}

// ---------------------------------------------------------------- e-mail

// Bounded and anchored to the start of a run: a long run without "@" is tried once, not from every position.
const EMAIL = rx(String.raw`(?<![\p{L}\p{N}._%+\-])[\p{L}\p{N}._%+\-]{1,64}@[\p{L}\p{N}\-]{1,63}(?:\.[\p{L}\p{N}\-]{1,63}){1,8}`)

const detectEmail: Detector = (text) => {
  return matchAll(EMAIL, text).map((m) => {
    const value = rtrimChars(m[0], '.-')
    return span(m.index, value, KIND.EMAIL, lower(value))
  })
}

// ---------------------------------------------------------------- long numbers

const IBAN = rx(String.raw`(?<![\p{L}\p{N}\[_])(?:BY|RU|UA|PL|LT|LV|KZ|DE)[0-9]{2}(?:\s?[A-Z0-9]{4}){3,7}(?:\s?[A-Z0-9]{1,4})?(?![\p{L}\p{N}\]_])`)
const TAXID = rx(String.raw`(?:УНП|ИНН|ОКПО)\s*[:№#]?\s*((?:[0-9][ ]?){8,11}[0-9])(?![\p{L}\p{N}])`)
const PASSPORT_BY = rx(String.raw`(?<![\p{L}\p{N}\[_])[A-ZА-Я]{2}\s?[0-9]{7}(?![\p{L}\p{N}\]_])`)
const PASSPORT_RU = rx(String.raw`паспорт\p{L}*[^0-9]{0,20}([0-9]{2}\s?[0-9]{2}\s?[0-9]{6})`, 'i')
// 12–21 digits, spaces and dashes allowed: a card, an account and other long numbers.
const LONG_NUMBER = rx(String.raw`(?<![\p{L}\p{N}\[_])(?:[0-9][ \-]?){11,20}[0-9](?![\p{L}\p{N}\]_])`)
/** The text right before a bare number in data: `"key":` or `"key": `. */
const JSON_VALUE_BEFORE = /": ?$/
/** A word before a long number after which the number belongs to a thing, not a person. An account and a contract are not here. */
const NOT_PERSONAL = rx(String.raw`(?<!\p{L})(?:заказ\p{L}*|накладн\p{L}*|арт\p{L}*\.?|модел\p{L}*|позици\p{L}*|трек\p{L}*|отправлени\p{L}*|штрих-?код\p{L}*|ean|sku|gtin)(?:\s+номер)?\s*[:№#]?\s*$`, 'i')

function luhn(value: string): boolean {
  let sum = 0
  let alt = false
  for (let i = value.length - 1; i >= 0; i--) {
    let n = value.charCodeAt(i) - 48
    if (alt) {
      n *= 2
      if (n > 9) n -= 9
    }
    sum += n
    alt = !alt
  }
  return sum % 10 === 0
}

const detectLongNumber: Detector = (text) => {
  const out: Span[] = []
  for (const m of matchAll(IBAN, text)) {
    const key = noSpace(m[0]).toUpperCase()
    if (key.length >= 15 && key.length <= 34) out.push(span(m.index, m[0], KIND.IBAN, key))
  }
  for (const m of matchAll(TAXID, text)) {
    out.push(span(m.indices![1]![0], m[1]!, KIND.TAXID, noSpace(m[1]!)))
  }
  for (const m of matchAll(PASSPORT_BY, text)) {
    out.push(span(m.index, m[0], KIND.DOC, noSpace(m[0])))
  }
  for (const m of matchAll(PASSPORT_RU, text)) {
    out.push(span(m.indices![1]![0], m[1]!, KIND.DOC, noSpace(m[1]!)))
  }
  for (const m of matchAll(LONG_NUMBER, text)) {
    const d = digits(m[0])
    const isCard = d.length >= 13 && d.length <= 19 && luhn(d)
    // A bare number right after `":` in data is a field value (a timestamp, an ID): left alone unless it is a card number.
    if (!isCard && JSON_VALUE_BEFORE.test(before(text, m.index, 3))) continue
    // An order, a waybill, a tracking number, an article, a barcode are not personal data; a card number is hidden here too.
    if (!isCard && NOT_PERSONAL.test(before(text, m.index, 40))) continue
    out.push(span(m.index, m[0], isCard ? KIND.CARD : KIND.NUMBER, d))
  }
  return out
}

// ---------------------------------------------------------------- phones

// A run of numbers on one line: a line break ends it — a number and a figure from the next line are different things.
const PHONE_RUN = rx(String.raw`(?<![\p{L}\p{N}\[_.])\+?\(?[0-9]+(?:(?:\)?[ \t\p{Zs}\-]+\(?|,[ \t\p{Zs}]+|\)|\()[0-9]+){0,40}(?![\p{L}\p{N}\]_]|[.,][0-9])`)
/** A phone has at most 15 digits: a piece of a run is not grown beyond that, or a table of numbers takes long to parse. */
const MAX_DIGITS = 15
/** Mobile operators and Minsk: seven more digits must follow. */
const BY_CODES = ['25', '29', '33', '44', '17']
const BEFORE_STOP = rx(String.raw`(?:арт\p{L}*\.?|модел\p{L}*|код\p{L}*|заказ\p{L}*|накладн\p{L}*|счёт\p{L}*|счет\p{L}*|позици\p{L}*|№)(?:\s+номер)?\s*[:№#]?\s*$`, 'i')
/** A word about a phone before a number: "тел.", "моб:", "номер", "звоните", "Viber". */
const PHONE_CUE = rx(String.raw`(?<!\p{L})(?:тел\p{L}*\.?|моб\p{L}*\.?|номер\p{L}*|звон\p{L}*|позвон\p{L}*|набер\p{L}*|viber|вайбер|whatsapp|ватсап|telegram|телеграм)\s*[:№#]?\s*$`, 'i')
const AFTER_STOP = rx(String.raw`^\s*(?:руб|byn|br(?![\p{L}\p{N}_])|р\.|usd|eur|\$|€|долл|евро|шт|кг|мм|см|%)`, 'i')
/** Nine digits in one piece with an operator code ("291234567"): a phone only next to a word about a phone. */
const SOLID_MOBILE = rx(String.raw`(?<![\p{L}\p{N}\[_.+\-])(?:25|29|33|44)[0-9]{7}(?![\p{L}\p{N}\]_]|[.,\-][0-9])`)

/** Key "375291234567": "+375 29 123-45-67" and "80291234567" are one number. */
function phoneKey(run: string): string {
  const d = digits(run)
  if (d.length === 11 && d.startsWith('80')) return '375' + d.slice(2)
  if (d.length === 11 && d.startsWith('8')) return '7' + d.slice(1)
  if (d.length === 9) return '375' + d
  return d
}

const SEVEN_DASHED = /^[0-9]{3}-[0-9]{2}-[0-9]{2}$/

/** @param whole the run as a whole; a seven-digit number without a code is taken as a piece of a run only in the shape "123-45-67" */
function isPhone(run: string, whole: boolean): boolean {
  const d = digits(run)
  const len = d.length
  const groups = (run.match(/[0-9]+/g) ?? []).map(g => g.length)
  const shape = groups.join('-')
  if (run.startsWith('+')) {
    // A known country code fixes the length: "+375291234567 3 раза" is a number and a figure.
    if (d.startsWith('375') || d.startsWith('380')) return len === 12
    if (d.startsWith('7')) return len === 11
    return len >= 10 && len <= 15
  }
  if (len === 12 && d.startsWith('375')) return true
  if (len === 11 && d.startsWith('80') && (groups.length >= 2 || BY_CODES.includes(d.slice(2, 4)))) return true
  if (len === 11 && (d.startsWith('7') || d.startsWith('8')) && groups.length >= 3) return true
  if (len === 12 && d.startsWith('380')) return true
  if (len === 9 && BY_CODES.includes(d.slice(0, 2)) && groups.length >= 2 && groups[0] === 2) return true
  // 017 123 45 67, 029 123-45-67
  if (len === 10 && d.startsWith('0') && BY_CODES.includes(d.slice(1, 3)) && groups.length >= 2) return true
  // 123-45-67 — as a piece of a run too: "123-45-67, 29 123 45 67"
  if (len === 7 && SEVEN_DASHED.test(run)) return true
  return whole && len === 7 && ['3-2-2', '3-4', '2-2-3'].includes(shape)
}

/**
 * Phones inside a run of numbers: the whole run or its pieces. "80291234567, 80447654321" is two numbers,
 * "1) 8 029 123 45 67" is a number without the list marker, "+375291234567 3" is a number without the figure.
 * From every group of digits the longest piece that passes as a phone is taken.
 */
function phonePieces(run: string): Array<[number, number]> {
  const whole = rtrimChars(run, ' \t,-(')
  if (isPhone(whole, true)) return [[0, whole.length]]
  const groups = [...run.matchAll(/[0-9]+/g)]
  const out: Array<[number, number]> = []
  for (let i = 0; i < groups.length; i++) {
    let from = groups[i]!.index
    if (from > 0 && run[from - 1] === '+') from--
    let last = i
    let count = groups[i]![0].length
    while (last + 1 < groups.length && count + groups[last + 1]![0].length <= MAX_DIGITS) {
      last++
      count += groups[last]![0].length
    }
    for (let j = last; j >= i; j--) {
      if (count < 7) break // nothing shorter is a phone
      const len = groups[j]![0].length
      count -= len
      const to = groups[j]!.index + len
      if (isPhone(run.slice(from, to), false)) {
        out.push([from, to])
        i = j
        break
      }
    }
  }
  return out
}

const detectPhone: Detector = (text) => {
  const out: Span[] = []
  for (const m of matchAll(PHONE_RUN, text)) {
    for (const [from, to] of phonePieces(m[0])) {
      const piece = m[0].slice(from, to)
      const start = m.index + from
      if (!piece.startsWith('+') && (BEFORE_STOP.test(before(text, start, 40)) || AFTER_STOP.test(after(text, start + piece.length, 20)))) continue
      out.push(span(start, piece, KIND.PHONE, phoneKey(piece)))
    }
  }
  // Nine digits in one piece: without a word about a phone such a number is an article or a document number.
  for (const m of matchAll(SOLID_MOBILE, text)) {
    if (PHONE_CUE.test(before(text, m.index, 30))) out.push(span(m.index, m[0], KIND.PHONE, phoneKey(m[0])))
  }
  return out
}

// ---------------------------------------------------------------- addresses

const BOUND = String.raw`(?<![\p{L}\p{N}\[_])`
const MARK = String.raw`(?i:улиц[аеуыи]|ул\.|проспект\p{L}*|пр-т\.?|переул\p{L}*|пер\.|бульвар\p{L}*|тракт\p{L}*|проезд\p{L}*|шоссе|площад[ьи]|микрорайон\p{L}*|мкр\.?|деревн[яеиюь]\p{L}*|дер\.|посёл\p{L}*|посел\p{L}*|пос\.|агрогород\p{L}*|аг\.)`
/** A space inside a line: an address does not run over a line break. */
const H = String.raw`[ \t\p{Zs}]`
const HOUSE = String.raw`(?:[ \t\p{Zs},]*(?i:дом|д\.|корпус|корп\.|к\.|квартир\p{L}*|кв\.|подъезд\p{L}*|этаж\p{L}*)?[ \t\p{Zs}]*(?<![0-9])[0-9]+(?![0-9]|\.[0-9]|%)\p{L}?(?:\/[0-9]+)?(?![ \t\p{Zs}]*(?i:этаж|подъезд|год|лет|раз|шт|комнат)))`
/** After "дом 5", "кв. 3" these words mean a term, a count or a quarter, not an address. */
const NOT_HOUSE = String.raw`(?![ \t\p{Zs}]*(?i:год|лет|этаж|комнат|квартал|раз|месяц|недел|дн|шт|м2|кв\.?[ \t\p{Zs}]*м))`
// A word of a street name: "Ленина", "Я." (a dot only after an initial: "ул. Ленина. 5 человек" is the end of a sentence).
const STREET_WORD = String.raw`(?:\p{Lu}\p{L}?\.|[\p{Lu}0-9][\p{L}0-9\-]*(?![\p{L}0-9\-]))`
const ADDRESS_FULL = rx(BOUND + MARK + H + String.raw`+(?:[0-9]+` + H + String.raw`+)?(?:\p{Lu}\p{L}?\.` + H + String.raw`*)?\p{Lu}[\p{L}0-9\-]*(?![\p{L}0-9\-])` + H + '*(?:' + STREET_WORD + H + '*){0,2}?' + HOUSE + String.raw`{0,4}(?=[\s,.!?;)]|$)`)
const ADDRESS_HOUSE = rx(BOUND + String.raw`(?<![0-9][ ])(?i:дом|квартир\p{L}*|кв\.)` + H + '*(?:номер' + H + String.raw`*)?[0-9]{1,4}\p{L}?(?:\/[0-9]+)?(?![\p{L}\p{N}\]_%])` + NOT_HOUSE)
const ADDRESS_STREET_HOUSE = rx(BOUND + String.raw`\p{Lu}\p{Ll}{2,}` + H + String.raw`+(?i:д\.|дом)` + H + String.raw`*[0-9]{1,4}\p{L}?(?:\/[0-9]+)?(?:[ \t\p{Zs},]*(?i:кв\.|квартир\p{L}*)` + H + String.raw`*[0-9]{1,4})?(?![\p{L}\p{N}\]_])` + NOT_HOUSE)
const ADDRESS_WEAK = rx(BOUND + String.raw`(\p{Lu}\p{Ll}{2,}(?:ая|яя|ого|его|ова|ева|ёва|ина|ына|ской|цкой|ского|цкого|ной|ули))` + H + String.raw`+([0-9]{1,3}\p{L}?(?:\/[0-9]{1,3})?)(?=` + H + String.raw`*(?:[.,;!?](?![0-9])|(?![^\n])))`)

/** Capitalised words after which a number is not a house: brands, months, service words. */
const NOT_STREET = new Set([
  'итоговая', 'общая', 'средняя', 'минимальная', 'максимальная', 'полная', 'новая', 'старая', 'первая', 'вторая', 'третья', 'последняя', 'следующая', 'текущая',
  'машина', 'корзина', 'витрина', 'половина', 'причина', 'величина', 'глубина', 'ширина', 'длина', 'толщина', 'цена',
  'модель', 'артикул', 'серия', 'страница', 'номер', 'заказ', 'минус', 'плюс', 'стига', 'хускварна',
  'керхер', 'карчер', 'гардена', 'бош', 'макита', 'штиль', 'хонда', 'мтд',
  'январь', 'февраль', 'март', 'апрель', 'май', 'мая', 'июнь', 'июня', 'июль', 'июля', 'август', 'сентябрь',
  'октябрь', 'ноябрь', 'декабрь', 'января', 'февраля', 'марта', 'апреля', 'августа', 'сентября', 'октября',
  'ноября', 'декабря'
])

const detectAddress: Detector = (text) => {
  const out: Span[] = []
  const w = WEIGHT[KIND.ADDRESS]
  for (const m of matchAll(ADDRESS_FULL, text)) {
    const value = rtrimChars(m[0], ' \t,.;')
    out.push(span(m.index, value, KIND.ADDRESS, lower(value), w))
  }
  for (const m of matchAll(ADDRESS_HOUSE, text)) {
    out.push(span(m.index, m[0], KIND.ADDRESS, lower(m[0]), w))
  }
  for (const m of matchAll(ADDRESS_STREET_HOUSE, text)) {
    out.push(span(m.index, m[0], KIND.ADDRESS, lower(m[0]), w))
  }
  for (const m of matchAll(ADDRESS_WEAK, text)) {
    if (NOT_STREET.has(lower(m[1]!))) continue
    out.push(span(m.index, m[0], KIND.ADDRESS, lower(m[0]), w - 5))
  }
  return out
}

// ---------------------------------------------------------------- names

/** Plain words that the case-form pattern takes for a form of a name, while the name has no such form. */
const NOT_NAME = new Set(['жена', 'жену', 'женой', 'жены'])

const CUE = rx(String.raw`(?:зовут|это|клиент\p{L}*|менеджер\p{L}*|директор\p{L}*|бухгалтер\p{L}*|обращайтесь\s+к|передайте|попросите|спросите|здравствуйте|добрый\s+(?:день|вечер)|доброе\s+утро|уважаем\p{L}+|меня|мне)[,:]?\s+$`, 'i')
const SURNAME = String.raw`\p{Lu}\p{Ll}+(?:ов|ев|ёв|ин|ын|ский|цкий|ской|цкой|енко|ук|юк|ич|ова|ева|ёва|ина|ына|ская|цкая|ск(?:ого|ому|им|ом|ую)|цк(?:ого|ому|им|ом|ую))(?:а|у|ым|ом|е|ой|ую|ого|ому)?`
const PATRONYMIC = String.raw`\p{Lu}\p{Ll}+(?:ович|евич|ьич|ична|инична|овна|евна)(?:а|у|ем|ём|е|ы|ой)?`
/** Plain words with a surname ending: next to a name they are not a surname. */
const NOT_SURNAME = new Set(['один', 'одна', 'господин', 'гражданин', 'магазин', 'причина', 'половина', 'снова', 'основа', 'готов', 'готова', 'здоров', 'машина', 'картина'])
/** Values of "Имя", "Фамилия", "NAME" fields that are not a person's name: a caption, a stub, a position, a department. */
const NOT_PERSON = new Set(['имя', 'отчество', 'фамилия', 'фио', 'клиент', 'клиента', 'контакт', 'компания', 'отдел', 'продаж', 'администратор',
  'менеджер', 'директор', 'сотрудник', 'пользователь', 'покупатель', 'гость', 'аноним', 'неизвестно', 'неизвестный', 'неизвестна',
  'не', 'нет', 'без', 'указан', 'указано', 'указана', 'отсутствует', 'тест', 'поддержка', 'система', 'робот', 'бот', 'битрикс',
  'test', 'admin', 'user', 'bitrix', 'guest', 'support', 'system'])

/** The word is a caption or a stub of a field, not a name: neither hidden nor remembered for the request. */
export const notPerson = (word: string): boolean => NOT_PERSON.has(lower(word))
const plain = (word: string): boolean => NOT_SURNAME.has(lower(word))

const WORD_END = String.raw`(?![\p{L}\p{N}\]_])`

const NAME_FORMS = '(?:' + [...new Set(NAMES)].map(nameForms).join('|') + ')'
const NAME_RE = rx(BOUND + NAME_FORMS + WORD_END)
/** A form of some dictionary name, the whole word: one pattern instead of going over the dictionary. */
const NAME_WORD = rx('^' + NAME_FORMS + '$')
const EXACT_NAMES = new Set(NAMES)
const BASE_CANDIDATES = [...NAMES, ...Object.keys(SPECIAL)].map(name => ({ name, re: rx('^(?:' + nameForms(name) + ')$') }))
/**
 * Process-wide cache of dictionary forms, only for forms of dictionary names: a word that is not one is refused by
 * one pattern (NAME_WORD) and not kept — words from "ФИО:" fields are thousands per text, and a process serves
 * every portal, so their surnames must not pile up here. The forms of dictionary names are a bounded set.
 */
const bases = new Map<string, string | null>()

/** Size of the process-wide cache of dictionary forms: for the test that it does not grow with surnames. */
export const nameBaseCacheSize = (): number => bases.size

/** Dictionary form of a name for the key ("Натальи" → "Наталья"); null when unknown. */
function base(word: string): string | null {
  let found = bases.get(word)
  if (found === undefined) {
    if (EXACT_NAMES.has(word)) {
      found = word
    } else if (!NAME_WORD.test(word)) {
      // Not a form of any name: one anchored pattern, not the dictionary one by one.
      return null
    } else {
      // A form that fits two names ("Валерию": Валерий and Валерия) has no base: two people must not share a tag.
      // "Петр" and "Пётр" are one name.
      const fits = new Map<string, string>()
      for (const c of BASE_CANDIDATES) {
        const id = c.name.replace(/ё/g, 'е')
        if (!fits.has(id) && c.re.test(word)) fits.set(id, c.name)
      }
      found = fits.size === 1 ? [...fits.values()][0]! : null
    }
    bases.set(word, found)
  }
  return found
}

const AFTER_SURNAME_OR_PATRONYMIC = rx(String.raw`^\s+(?:` + SURNAME + '|' + PATRONYMIC + ')')
const SURNAME_BEFORE = rx('(?:' + SURNAME + String.raw`)\s+$`)
const PATRONYMIC_RE = rx(BOUND + PATRONYMIC + WORD_END)
const WORD_BEFORE_PATRONYMIC = rx(BOUND + String.raw`(\p{Lu}\p{Ll}+)\s+$`, 'd')
const SURNAME_WORD = rx(String.raw`(?i:фамили[яиюей]\p{L}*)[\s:,—\-]+(\p{Lu}\p{Ll}+(?:-\p{Lu}\p{Ll}+)*)`)
const CLIENT_PAIR = rx(BOUND + String.raw`(?i:клиент(?:ка)?)[ \t]+(\p{Lu}\p{Ll}+)[ \t]+(\p{Lu}\p{Ll}+)` + WORD_END)
const CARD_FIELD = rx(BOUND + String.raw`(?i:имя|отчество|фамилия|фио|ф\.и\.о\.)\s*[:—\-]\s*((?:\p{Lu}\p{Ll}+\s+){0,2}\p{Lu}\p{Ll}+)`)
const CAPITAL_WORD = rx(String.raw`\p{Lu}\p{Ll}+`)
const DATA_FIELD = rx(String.raw`"(?i:last_?name|second_?name|first_?name|full_?name|user_?name|responsible_?name|fio)"\s*:\s*"((?:\p{Lu}\p{Ll}+[\s\-]+){0,2}\p{Lu}\p{Ll}+)"`)
const NAME_BEFORE_SIBLING = rx(String.raw`"(?i:name)"\s*:\s*"(\p{Lu}\p{Ll}+)"(?=[^{}]{0,300}"(?i:last_?name|second_?name)"\s*:\s*"[^"])`)
const NAME_AFTER_SIBLING = rx(String.raw`"(?i:last_?name|second_?name)"\s*:\s*"[^"][^{}]{0,300}?"(?i:name)"\s*:\s*"(\p{Lu}\p{Ll}+)"`)
const SURNAME_AFTER_NAME = rx(String.raw`^\s+(` + SURNAME + String.raw`(?:-\p{Lu}\p{Ll}+)*)` + WORD_END, 'd')
const SURNAME_BEFORE_NAME = rx(BOUND + String.raw`((?:\p{Lu}\p{Ll}+-)*` + SURNAME + String.raw`)\s+$`, 'd')

const detectName: Detector = (text) => {
  const out: Span[] = []
  const w = WEIGHT[KIND.NAME]
  const accepted = new Set<string>()
  const pending: Array<{ word: string, pos: number, base: string }> = []

  for (const m of matchAll(NAME_RE, text)) {
    const word = m[0]
    // "Жена", "Жену" are words, not forms of "Женя" (the name has no such forms).
    if (NOT_NAME.has(lower(word))) continue
    const b = base(word)
    if (b !== null && AMBIGUOUS_NAMES.has(b)) {
      pending.push({ word, pos: m.index, base: b })
      continue
    }
    accepted.add(b ?? word)
    out.push(span(m.index, word, KIND.NAME, lower(b ?? word), w))
  }
  // Look-alikes: by a cue, by a neighbouring surname, or when the word was already taken as a name.
  for (const p of pending) {
    const prefix = before(text, p.pos, 40)
    const suffix = after(text, p.pos + p.word.length, 40)
    if (accepted.has(p.base) || CUE.test(prefix) || AFTER_SURNAME_OR_PATRONYMIC.test(suffix) || SURNAME_BEFORE.test(prefix)) {
      accepted.add(p.base)
      out.push(span(p.pos, p.word, KIND.NAME, lower(p.base), w))
    }
  }
  // Patronymics and "фамилия X".
  for (const m of matchAll(PATRONYMIC_RE, text)) {
    out.push(span(m.index, m[0], KIND.NAME, lower(m[0]), w))
    // A capitalised word right before a patronymic is a first name, even outside the dictionary: "Гульнара Ринатовна".
    const prefix = before(text, m.index, 40)
    const prev = WORD_BEFORE_PATRONYMIC.exec(prefix)
    if (prev !== null && !notPerson(prev[1]!) && !plain(prev[1]!)) {
      const q = m.index - prefix.length + prev.indices![1]![0]
      out.push(span(q, prev[1]!, KIND.NAME, lower(base(prev[1]!) ?? prev[1]!), w))
    }
  }
  for (const m of matchAll(SURNAME_WORD, text)) {
    for (const word of matchAll(CAPITAL_WORD, m[1]!)) {
      if (!notPerson(word[0])) out.push(span(m.indices![1]![0] + word.index, word[0], KIND.NAME, lower(word[0]), w))
    }
  }
  for (const m of matchAll(CLIENT_PAIR, text)) {
    for (const i of [1, 2]) {
      const word = m[i]!
      if (!notPerson(word) && !plain(word)) out.push(span(m.indices![i]![0], word, KIND.NAME, lower(base(word) ?? word), w))
    }
  }
  // Card fields: "Имя: Гульнара", "ФИО: Абдрахманова Гульнара Ринатовна" — up to three capitalised words.
  // Data fields: "LAST_NAME":"Абдрахманова", "lastName": "Петров", "fullName":"Анна Ким" — up to three capitalised words.
  for (const re of [CARD_FIELD, DATA_FIELD]) {
    for (const m of matchAll(re, text)) {
      const start = m.indices![1]![0]
      for (const word of matchAll(CAPITAL_WORD, m[1]!)) {
        if (notPerson(word[0])) continue
        out.push(span(start + word.index, word[0], KIND.NAME, lower(base(word[0]) ?? word[0]), w))
      }
    }
  }
  // "NAME" next to a non-empty surname or patronymic field of the same record is a name even when it is not in the dictionary.
  for (const re of [NAME_BEFORE_SIBLING, NAME_AFTER_SIBLING]) {
    for (const m of matchAll(re, text)) {
      if (notPerson(m[1]!)) continue
      out.push(span(m.indices![1]![0], m[1]!, KIND.NAME, lower(base(m[1]!) ?? m[1]!), w))
    }
  }
  // A surname next to an accepted name.
  return [...out, ...surnamesNear(text, out)]
}

/**
 * Surnames next to accepted names: "Иван Петров", "Петрова Анна". The masker calls it for names recognised by
 * the request table too ("Гульнара" from a card field, then "Гульнара Ахметова" in another message).
 */
export function surnamesNear(text: string, names: Span[]): Span[] {
  const out: Span[] = []
  const w = WEIGHT[KIND.NAME]
  for (const name of names) {
    const suffix = after(text, name.end, 60)
    const next = SURNAME_AFTER_NAME.exec(suffix)
    if (next !== null) {
      for (const word of matchAll(CAPITAL_WORD, next[1]!)) {
        if (!plain(word[0])) out.push(span(name.end + next.indices![1]![0] + word.index, word[0], KIND.NAME, lower(word[0]), w))
      }
    }
    const prefix = before(text, name.start, 60)
    const prev = SURNAME_BEFORE_NAME.exec(prefix)
    if (prev !== null) {
      for (const word of matchAll(CAPITAL_WORD, prev[1]!)) {
        if (!plain(word[0])) out.push(span(name.start - prefix.length + prev.indices![1]![0] + word.index, word[0], KIND.NAME, lower(word[0]), w))
      }
    }
  }
  return out
}

// ---------------------------------------------------------------- ready-made tags

const TAG = rx(TAG_SOURCE)

/**
 * Tags already present in the source text ("[ИМЯ_1]", "[телефон 2]", "EMAIL_1", "Пользователю-3") — what the
 * restore step would take for ours. Such a fragment gets a tag of its own (the value is the fragment itself),
 * otherwise a tag typed by a person or stored in CRM would turn into somebody else's value in the answer.
 * A person tag in the source is hidden as a number: it comes back as the same word, not as a stranger's name.
 */
const detectTag: Detector = (text) => {
  if (!text.includes('_') && !text.includes('[') && !text.includes('-')) return []
  return matchAll(TAG, text).map((m) => {
    const kind = m[5] !== undefined && m[5] !== '' ? KIND.NUMBER : (m[1] ?? m[3]!).toUpperCase() as Kind
    return span(m.index, m[0], kind, 'tag:' + m[0], 100)
  })
}

/** Canonical detector order. */
export const DETECTORS: Detector[] = [detectTag, detectEmail, detectLongNumber, detectPhone, detectAddress, detectName]
