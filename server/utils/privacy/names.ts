// The name dictionary of the name detector (shef.toolsai lib/privacy/namedetector.php): first names with their
// case forms and diminutives. Shared by the detector and by PersonName, which needs to tell a first name from
// a surname.

export const NAMES = ('Александр Алексей Анатолий Андрей Антон Аркадий Артём Артем Артур Богдан Борис Вадим Валентин Валерий Василий '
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
export const AMBIGUOUS_NAMES = new Set(['Вера', 'Надежда', 'Любовь', 'Роман', 'Лев', 'Марк', 'Ян', 'Мирон', 'Кира', 'Алла', 'Ева', 'Дар', 'Слава', 'Стас', 'Макс', 'Рома', 'Саша'])

/** Names whose case forms are not built by the general rule. */
export const SPECIAL: Record<string, string> = {
  Павел: 'Павл|Павел',
  Пётр: 'Петр|Пётр',
  Лев: 'Льв|Лев',
  Любовь: 'Любов|Любовь',
  Илья: 'Ил(?:ья|ьи|ье|ью|ьёй|ьей)'
}

/** Case forms of a name as one expression. */
export function nameForms(name: string): string {
  const special = Object.hasOwn(SPECIAL, name) ? SPECIAL[name] : undefined
  if (special !== undefined) {
    if (special.includes('(?:')) return special
    return '(?:' + special.split('|').map(stem => stem + '(?:а|у|ом|е|ы|и|ью|)').join('|') + ')'
  }
  if (/[ая]$/u.test(name)) return name.slice(0, -1) + '(?:а|я|ы|и|е|у|ю|ой|ей|ою|ею)'
  if (/[йь]$/u.test(name)) return name.slice(0, -1) + '(?:й|ь|я|ю|ем|ём|е|и)'
  return name + '(?:|а|у|ом|ем|е|ы)'
}

let index: Map<string, string> | null = null

/** Dictionary form of a name by the key of a span ("наталья" → "Наталья"); null — the key is not a dictionary name. */
export function dictionaryBase(key: string): string | null {
  if (index === null) {
    index = new Map()
    for (const name of [...NAMES, ...Object.keys(SPECIAL)]) {
      const lower = name.toLowerCase()
      if (!index.has(lower)) index.set(lower, name)
    }
  }
  return index.get(key) ?? null
}
