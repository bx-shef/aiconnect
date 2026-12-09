// Detectors of personal data in Russian business text. A port of shef.toolsai lib/privacy
// (emaildetector.php, longnumberdetector.php, phonedetector.php, addressdetector.php,
// namedetector.php): the patterns are the same text, see pattern.ts for the dialect.
// Detector order and the order of spans inside one detector are part of the contract: they
// break ties between overlapping spans of equal weight and length.

import { ANY_TAG_SOURCE, KIND, WEIGHT } from './kinds'
import type { Kind, Span } from './kinds'
import { after, before, matchAll, rtrimChars, rx } from './pattern'

export type Detector = (text: string) => Span[]

const ANY_TAG = rx(ANY_TAG_SOURCE)

const lower = (value: string): string => value.toLowerCase()
const digits = (value: string): string => value.replace(/\D/g, '')
const noSpace = (value: string): string => value.replace(/[\t\n\v\f\r\x85\u180E\p{Z}]/gu, '')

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

const IBAN = rx(String.raw`(?<![\p{L}\p{N}\[_])(?:BY|RU|UA|PL|LT|LV|KZ|DE)\d{2}(?:\s?[A-Z0-9]{4}){3,7}(?:\s?[A-Z0-9]{1,4})?(?![\p{L}\p{N}\]_])`)
const TAXID = rx(String.raw`(?:УНП|ИНН|ОКПО)\s*[:№#]?\s*((?:\d[ ]?){8,11}\d)(?![\p{L}\p{N}])`)
const PASSPORT_BY = rx(String.raw`(?<![\p{L}\p{N}\[_])[A-ZА-Я]{2}\s?\d{7}(?![\p{L}\p{N}\]_])`)
const PASSPORT_RU = rx(String.raw`паспорт\p{L}*[^\d]{0,20}(\d{2}\s?\d{2}\s?\d{6})`, 'i')
// 12–21 digits, spaces and dashes allowed: a card, an account and other long numbers.
const LONG_NUMBER = rx(String.raw`(?<![\p{L}\p{N}\[_])(?:\d[ \-]?){11,20}\d(?![\p{L}\p{N}\]_])`)
/** The text right before a bare number in data: `"key":` or `"key": `. */
const JSON_VALUE_BEFORE = /": ?$/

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
    out.push(span(m.index, m[0], isCard ? KIND.CARD : KIND.NUMBER, d))
  }
  return out
}

// ---------------------------------------------------------------- phones

// A run of numbers on one line: a line break ends it — a number and a figure from the next line are different things.
const PHONE_RUN = rx(String.raw`(?<![\p{L}\p{N}\[_.])\+?\(?\d+(?:(?:\)?[ \t\p{Zs}\-]+\(?|,[ \t\p{Zs}]+|\)|\()\d+){0,40}(?![\p{L}\p{N}\]_]|[.,]\d)`)
/** A phone has at most 15 digits: a piece of a run is not grown beyond that, or a table of numbers takes long to parse. */
const MAX_DIGITS = 15
/** Mobile operators and Minsk: seven more digits must follow. */
const BY_CODES = ['25', '29', '33', '44', '17']
const BEFORE_STOP = rx(String.raw`(?:арт\p{L}*\.?|модел\p{L}*|код\p{L}*|заказ\p{L}*|накладн\p{L}*|счёт\p{L}*|счет\p{L}*|позици\p{L}*|№)(?:\s+номер)?\s*[:№#]?\s*$`, 'i')
const AFTER_STOP = rx(String.raw`^\s*(?:руб|byn|br(?![\p{L}\p{N}_])|р\.|usd|eur|\$|€|долл|евро|шт|кг|мм|см|%)`, 'i')

/** Key "375291234567": "+375 29 123-45-67" and "80291234567" are one number. */
function phoneKey(run: string): string {
  const d = digits(run)
  if (d.length === 11 && d.startsWith('80')) return '375' + d.slice(2)
  if (d.length === 11 && d.startsWith('8')) return '7' + d.slice(1)
  if (d.length === 9) return '375' + d
  return d
}

const SEVEN_DASHED = /^\d{3}-\d{2}-\d{2}$/

/** @param whole the run as a whole; a seven-digit number without a code is taken as a piece of a run only in the shape "123-45-67" */
function isPhone(run: string, whole: boolean): boolean {
  const d = digits(run)
  const len = d.length
  const groups = (run.match(/\d+/g) ?? []).map(g => g.length)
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
  const groups = [...run.matchAll(/\d+/g)]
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
  return out
}

// ---------------------------------------------------------------- addresses

const BOUND = String.raw`(?<![\p{L}\p{N}\[_])`
const MARK = String.raw`(?i:улиц[аеуыи]|ул\.|проспект\p{L}*|пр-т\.?|переул\p{L}*|пер\.|бульвар\p{L}*|тракт\p{L}*|проезд\p{L}*|шоссе|площад[ьи]|микрорайон\p{L}*|мкр\.?|деревн[яеиюь]\p{L}*|дер\.|посёл\p{L}*|посел\p{L}*|пос\.|агрогород\p{L}*|аг\.)`
/** A space inside a line: an address does not run over a line break. */
const H = String.raw`[ \t\p{Zs}]`
const HOUSE = String.raw`(?:[ \t\p{Zs},]*(?i:дом|д\.|корпус|корп\.|к\.|квартир\p{L}*|кв\.|подъезд\p{L}*|этаж\p{L}*)?[ \t\p{Zs}]*(?<!\d)\d+(?!\d|\.\d|%)\p{L}?(?:\/\d+)?(?![ \t\p{Zs}]*(?i:этаж|подъезд|год|лет|раз|шт|комнат)))`
/** After "дом 5", "кв. 3" these words mean a term, a count or a quarter, not an address. */
const NOT_HOUSE = String.raw`(?![ \t\p{Zs}]*(?i:год|лет|этаж|комнат|квартал|раз|месяц|недел|дн|шт|м2|кв\.?[ \t\p{Zs}]*м))`
// A word of a street name: "Ленина", "Я." (a dot only after an initial: "ул. Ленина. 5 человек" is the end of a sentence).
const STREET_WORD = String.raw`(?:\p{Lu}\p{L}?\.|[\p{Lu}\d][\p{L}\d\-]*(?![\p{L}\d\-]))`
const ADDRESS_FULL = rx(BOUND + MARK + H + String.raw`+(?:\d+` + H + String.raw`+)?(?:\p{Lu}\p{L}?\.` + H + String.raw`*)?\p{Lu}[\p{L}\d\-]*(?![\p{L}\d\-])` + H + '*(?:' + STREET_WORD + H + '*){0,2}?' + HOUSE + String.raw`{0,4}(?=[\s,.!?;)]|$)`)
const ADDRESS_HOUSE = rx(BOUND + String.raw`(?<!\d[ ])(?i:дом|квартир\p{L}*|кв\.)` + H + '*(?:номер' + H + String.raw`*)?\d{1,4}\p{L}?(?:\/\d+)?(?![\p{L}\p{N}\]_%])` + NOT_HOUSE)
const ADDRESS_STREET_HOUSE = rx(BOUND + String.raw`\p{Lu}\p{Ll}{2,}` + H + String.raw`+(?i:д\.|дом)` + H + String.raw`*\d{1,4}\p{L}?(?:\/\d+)?(?:[ \t\p{Zs},]*(?i:кв\.|квартир\p{L}*)` + H + String.raw`*\d{1,4})?(?![\p{L}\p{N}\]_])` + NOT_HOUSE)
const ADDRESS_WEAK = rx(BOUND + String.raw`(\p{Lu}\p{Ll}{2,}(?:ая|яя|ого|его|ова|ева|ёва|ина|ына|ской|цкой|ского|цкого|ной|ули))` + H + String.raw`+(\d{1,3}\p{L}?(?:\/\d{1,3})?)(?=` + H + String.raw`*(?:[.,;!?](?!\d)|(?![^\n])))`)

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

const NAMES = ('Александр Алексей Анатолий Андрей Антон Аркадий Артём Артем Артур Богдан Борис Вадим Валентин Валерий Василий '
  + 'Виктор Виталий Владимир Владислав Вячеслав Геннадий Георгий Глеб Григорий Даниил Данила Денис Дмитрий Евгений Егор Захар Иван '
  + 'Игнат Игорь Илья Кирилл Константин Леонид Максим Матвей Михаил Назар Никита Николай Олег Павел Пётр Петр Руслан Семён Семен '
  + 'Сергей Станислав Степан Тимофей Тимур Фёдор Федор Филипп Эдуард Юрий Ярослав Алесь Арсений Всеволод Яков Эрик Дима Саша Лёша '
  + 'Леша Ваня Вова Володя Гена Гриша Женя Костя Коля Макс Миша Паша Петя Рома Серёжа Сережа Слава Стас Толя Федя Юра Ярик Андрюша '
  + 'Александра Алина Алёна Алена Алеся Алиса Анастасия Ангелина Анжела Анна Антонина Арина Валентина Валерия Варвара Вероника '
  + 'Виктория Виолетта Галина Дарья Диана Евгения Екатерина Елена Елизавета Жанна Зинаида Зоя Инна Ирина Карина Кристина Ксения '
  + 'Лариса Лидия Лилия Людмила Маргарита Марина Мария Милана Наталья Наталия Нина Оксана Олеся Ольга Полина Раиса Регина Светлана '
  + 'София Софья Стефания Таисия Тамара Татьяна Ульяна Элеонора Эльвира Юлия Яна Янина Ядвига Аня Варя Вика Галя Даша Ира Катя '
  + 'Ксюша Лена Лиза Люда Маша Надя Наташа Оля Света Соня Таня Юля Ната Аля '
  + 'Вера Надежда Любовь Роман Лев Марк Ян Мирон Кира Алла Ева').split(' ')

/** Plain words that are also names: hidden only with a cue around. */
const AMBIGUOUS = new Set(['Вера', 'Надежда', 'Любовь', 'Роман', 'Лев', 'Марк', 'Ян', 'Мирон', 'Кира', 'Алла', 'Ева', 'Дар', 'Слава', 'Стас', 'Макс', 'Рома', 'Саша'])

const SPECIAL: Record<string, string> = {
  Павел: 'Павл|Павел',
  Пётр: 'Петр|Пётр',
  Петр: 'Петр',
  Лев: 'Льв|Лев',
  Любовь: 'Любов|Любовь',
  Илья: 'Ил(?:ья|ьи|ье|ью|ьёй|ьей)'
}

const CUE = rx(String.raw`(?:зовут|это|клиент\p{L}*|менеджер\p{L}*|директор\p{L}*|бухгалтер\p{L}*|обращайтесь\s+к|передайте|попросите|спросите|здравствуйте|добрый\s+(?:день|вечер)|доброе\s+утро|уважаем\p{L}+|меня|мне)[,:]?\s+$`, 'i')
const SURNAME = String.raw`\p{Lu}\p{Ll}+(?:ов|ев|ёв|ин|ын|ский|цкий|ской|цкой|енко|ук|юк|ич|ова|ева|ёва|ина|ына|ская|цкая)(?:а|у|ым|ом|е|ой|ую|ого|ому)?`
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

const WORD_END = String.raw`(?![\p{L}\p{N}\]_])`

/** Case forms of a name as one expression. */
function forms(name: string): string {
  const special = SPECIAL[name]
  if (special !== undefined) {
    if (special.includes('(?:')) return special
    return '(?:' + special.split('|').map(stem => stem + '(?:а|у|ом|е|ы|и|ью|)').join('|') + ')'
  }
  if (/[ая]$/.test(name)) return name.slice(0, -1) + '(?:а|я|ы|и|е|у|ю|ой|ей|ою|ею)'
  if (/[йь]$/.test(name)) return name.slice(0, -1) + '(?:й|ь|я|ю|ем|ём|е|и)'
  return name + '(?:|а|у|ом|ем|е|ы)'
}

const UNIQUE_NAMES = [...new Set(NAMES)]
const NAME_RE = rx(BOUND + '(?:' + UNIQUE_NAMES.map(forms).join('|') + ')' + WORD_END)
const BASE_CANDIDATES = [...NAMES, ...Object.keys(SPECIAL)].map(name => ({ name, re: rx('^(?:' + forms(name) + ')$') }))
const EXACT_NAMES = new Set(NAMES)
const bases = new Map<string, string | null>()

/** Dictionary form of a name for the key ("Натальи" → "Наталья"); null when unknown. */
function base(word: string): string | null {
  let found = bases.get(word)
  if (found === undefined) {
    if (EXACT_NAMES.has(word)) {
      found = word
    } else {
      // A form that fits two names ("Валерию": Валерий and Валерия) has no base: two people must not share a tag.
      const fits = new Set(BASE_CANDIDATES.filter(c => c.re.test(word)).map(c => c.name))
      found = fits.size === 1 ? [...fits][0]! : null
    }
    bases.set(word, found)
  }
  return found
}

const AFTER_SURNAME_OR_PATRONYMIC = rx(String.raw`^\s+(?:` + SURNAME + '|' + PATRONYMIC + ')')
const SURNAME_BEFORE = rx('(?:' + SURNAME + String.raw`)\s+$`)
const PATRONYMIC_RE = rx(BOUND + PATRONYMIC + WORD_END)
const SURNAME_WORD = rx(String.raw`(?i:фамили[яиюей]\p{L}*)[\s:,—\-]+(\p{Lu}\p{Ll}+)`)
const CARD_FIELD = rx(BOUND + String.raw`(?i:имя|отчество|фамилия|фио|ф\.и\.о\.)\s*[:—\-]\s*((?:\p{Lu}\p{Ll}+\s+){0,2}\p{Lu}\p{Ll}+)`)
const CAPITAL_WORD = rx(String.raw`\p{Lu}\p{Ll}+`)
const DATA_FIELD = rx(String.raw`"(?i:last_?name|second_?name|first_?name|full_?name|user_?name|responsible_?name|fio)"\s*:\s*"((?:\p{Lu}\p{Ll}+[\s\-]+){0,2}\p{Lu}\p{Ll}+)"`)
const NAME_BEFORE_SIBLING = rx(String.raw`"(?i:name)"\s*:\s*"(\p{Lu}\p{Ll}+)"(?=[^{}]{0,300}"(?i:last_?name|second_?name)"\s*:\s*"[^"])`)
const NAME_AFTER_SIBLING = rx(String.raw`"(?i:last_?name|second_?name)"\s*:\s*"[^"][^{}]{0,300}?"(?i:name)"\s*:\s*"(\p{Lu}\p{Ll}+)"`)
const SURNAME_AFTER_NAME = rx(String.raw`^\s+(` + SURNAME + ')' + WORD_END, 'd')
const SURNAME_BEFORE_NAME = rx(BOUND + '(' + SURNAME + String.raw`)\s+$`, 'd')

const detectName: Detector = (text) => {
  const out: Span[] = []
  const w = WEIGHT[KIND.NAME]
  const accepted = new Set<string>()
  const pending: Array<{ word: string, pos: number, base: string }> = []

  for (const m of matchAll(NAME_RE, text)) {
    const word = m[0]
    const b = base(word)
    if (b !== null && AMBIGUOUS.has(b)) {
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
  for (const m of matchAll(PATRONYMIC_RE, text)) {
    out.push(span(m.index, m[0], KIND.NAME, lower(m[0]), w))
  }
  for (const m of matchAll(SURNAME_WORD, text)) {
    if (notPerson(m[1]!)) continue
    out.push(span(m.indices![1]![0], m[1]!, KIND.NAME, lower(m[1]!), w))
  }
  // Card fields: "Имя: Гульнара", "ФИО: Абдрахманова Гульнара Ринатовна" — up to three capitalised words.
  for (const m of matchAll(CARD_FIELD, text)) {
    const start = m.indices![1]![0]
    for (const word of matchAll(CAPITAL_WORD, m[1]!)) {
      if (notPerson(word[0])) continue
      out.push(span(start + word.index, word[0], KIND.NAME, lower(base(word[0]) ?? word[0]), w))
    }
  }
  // Data fields: "LAST_NAME":"Абдрахманова", "lastName": "Петров", "fullName":"Анна Ким" — up to three capitalised words.
  for (const m of matchAll(DATA_FIELD, text)) {
    const start = m.indices![1]![0]
    for (const word of matchAll(CAPITAL_WORD, m[1]!)) {
      if (notPerson(word[0])) continue
      out.push(span(start + word.index, word[0], KIND.NAME, lower(base(word[0]) ?? word[0]), w))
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
  for (const name of [...out]) {
    const suffix = after(text, name.end, 60)
    const next = SURNAME_AFTER_NAME.exec(suffix)
    if (next !== null && !NOT_SURNAME.has(lower(next[1]!))) {
      out.push(span(name.end + next.indices![1]![0], next[1]!, KIND.NAME, lower(next[1]!), w))
    }
    const prefix = before(text, name.start, 60)
    const prev = SURNAME_BEFORE_NAME.exec(prefix)
    if (prev !== null && !NOT_SURNAME.has(lower(prev[1]!))) {
      out.push(span(name.start - prefix.length + prev.indices![1]![0], prev[1]!, KIND.NAME, lower(prev[1]!), w))
    }
  }
  return out
}

// ---------------------------------------------------------------- ready-made tags

/**
 * Tags already present in the source text ("[ИМЯ_1]", "[телефон 2]", "EMAIL_1") — what the restore step would
 * take for ours. Such a fragment gets a tag of its own (the value is the fragment itself), otherwise a tag typed
 * by a person or stored in CRM would turn into somebody else's value in the answer.
 */
const detectTag: Detector = (text) => {
  if (!text.includes('_') && !text.includes('[')) return []
  return matchAll(ANY_TAG, text).map(m => span(m.index, m[0], (m[1] ?? m[3]!).toUpperCase() as Kind, 'tag:' + m[0], 100))
}

/** Canonical detector order. */
export const DETECTORS: Detector[] = [detectTag, detectEmail, detectLongNumber, detectPhone, detectAddress, detectName]
