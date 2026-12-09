import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  ALL_KINDS, holdFrom, learn, mask, MaskError, NOTE, privacyEnabled, Shield, StreamUnmasker, unmaskAnswer, unmaskData,
  unmaskText, Vault
} from '../../server/utils/privacy'
import type { ChatMessage } from '../../server/utils/privacy'
import { matchAll, rx, translate } from '../../server/utils/privacy/pattern'

// Shared vectors of the Tools AI line. The canon is PHP (bx-shef/toolsai, lib/privacy,
// `php tools/privacy-vectors.php --update`); the file is copied here byte for byte.
// The hash below is the hash of the canonical file: a local edit of the copy turns this test red,
// a new canonical file means updating the port until every case passes and then the hash.
const VECTORS_SHA256 = '4cf83aa72122de7d339af9e816ff5de8382cfe95513cc6df8eac066128d4aa38'

interface MaskCase { name: string, text: string, masked: string, map: Record<string, string>, stats: Record<string, number>, residual: Record<string, number> }
interface UnmaskCase { name: string, text: string, map: Record<string, string>, json?: boolean, restored: string }
interface StreamCase { name: string, chunks: string[], map: Record<string, string>, out: string[] }
interface MessagesCase { name: string, messages: ChatMessage[], answer: string, masked: ChatMessage[], stats: Record<string, number>, restored: string }
interface Vectors { version: number, mask: MaskCase[], limits: MaskCase[], unmask: UnmaskCase[], answer: UnmaskCase[], stream: StreamCase[], messages: MessagesCase[] }

const raw = readFileSync(fileURLToPath(new URL('../fixtures/privacy-vectors.json', import.meta.url)))
const vectors = JSON.parse(raw.toString('utf8')) as Vectors

describe('privacy: shared vectors', () => {
  it('the fixture is the canonical file', () => {
    expect(createHash('sha256').update(raw).digest('hex')).toBe(VECTORS_SHA256)
    expect(vectors.version).toBe(1)
    // Exact sizes: a section that silently lost its cases would leave the run green.
    const sizes = Object.fromEntries((['mask', 'limits', 'unmask', 'answer', 'stream', 'messages'] as const).map(k => [k, vectors[k].length]))
    expect(sizes).toEqual({ mask: 98, limits: 6, unmask: 8, answer: 5, stream: 8, messages: 8 })
  })

  describe.each(['mask', 'limits'] as const)('%s', (section) => {
    it.each(vectors[section].map(c => [c.name, c] as const))('%s', (_name, c) => {
      const result = mask(c.text)
      expect(result.text).toBe(c.masked)
      expect(result.map).toEqual(c.map)
      expect(Object.keys(result.map)).toEqual(Object.keys(c.map))
      expect(result.stats).toEqual(c.stats)
      expect(result.residual).toEqual(c.residual)
    })
  })

  it.each(vectors.unmask.map(c => [c.name, c] as const))('unmask: %s', (_name, c) => {
    expect(unmaskText(c.text, c.map, c.json ?? false)).toBe(c.restored)
  })

  it.each(vectors.answer.map(c => [c.name, c] as const))('answer: %s', (_name, c) => {
    expect(unmaskAnswer(c.text, c.map)).toBe(c.restored)
  })

  it.each(vectors.stream.map(c => [c.name, c] as const))('stream: %s', (_name, c) => {
    const stream = new StreamUnmasker(c.map)
    const out = c.chunks.map(chunk => stream.push(chunk))
    out.push(stream.flush())
    expect(out).toEqual(c.out)
  })

  it.each(vectors.messages.map(c => [c.name, c] as const))('messages: %s', (_name, c) => {
    const shield = new Shield()
    expect(shield.mask(c.messages)).toEqual(c.masked)
    expect(shield.stats()).toEqual(c.stats)
    expect(shield.restore(c.answer)).toBe(c.restored)
  })
})

describe('privacy: what the vectors mean', () => {
  it('a hidden value never stays in the masked text', () => {
    // A value that is itself a tag ("[ИМЯ_1]" typed in the source text) is not personal data.
    const isTag = (value: string): boolean => /^\[\p{L}+_\d+\]$/u.test(value)
    const leaks = vectors.mask.filter(c => Object.values(c.map).some(value => !isTag(value) && c.masked.includes(value))).map(c => c.name)
    expect(leaks).toEqual([])
  })

  it('one vault gives one person one tag across texts', () => {
    const vault = new Vault()
    expect(mask('Звонила Ольга', vault).text).toBe('Звонила [ИМЯ_1]')
    expect(mask('Перезвонить Ольге и Сергею', vault).text).toBe('Перезвонить [ИМЯ_1] и [ИМЯ_2]')
    expect(vault.stats()).toEqual({ ИМЯ: 2 })
  })

  it('kind order is the canonical one', () => {
    expect(ALL_KINDS).toEqual(['EMAIL', 'СЧЁТ', 'КАРТА', 'ДОКУМЕНТ', 'УНП', 'ТЕЛЕФОН', 'НОМЕР', 'АДРЕС', 'ИМЯ'])
  })

  it('a broken string is refused, not sent as is', () => {
    expect(() => mask('Ольга \uD83D')).toThrow(MaskError)
  })

  it('the request keeps no name, phone or e-mail; the answer gets them back', () => {
    const shield = new Shield()
    const sent = shield.mask([
      { role: 'system', content: 'Ты помощник.' },
      { role: 'user', content: 'Клиент Ольга Смирнова, телефон +375 29 123-45-67, почта olga@example.com.' }
    ])
    const wire = JSON.stringify(sent)
    for (const secret of ['Ольга', 'Смирнова', '123-45-67', 'olga@']) expect(wire).not.toContain(secret)
    expect(sent[0]!.content).toBe('Ты помощник.\n\n' + NOTE)
    expect(shield.restore('Напишите [ИМЯ_1] на [EMAIL_1].')).toBe('Напишите Ольга на olga@example.com.')
    expect(shield.stats()).toEqual({ ИМЯ: 2, ТЕЛЕФОН: 1, EMAIL: 1 })
  })

  it('messages are not mutated; text parts and tool-call arguments are masked, other parts are left alone', () => {
    const parts = [{ type: 'image_url', image_url: { url: 'data:x' } }, { type: 'text', text: 'Клиент Ольга Смирнова' }]
    const calls = [{ id: 'c1', type: 'function', function: { name: 'crm_find', arguments: '{"phone":"+375 29 123-45-67","name":"Смирнова"}' } }]
    const messages = [{ role: 'user', content: 'Ольга' }, { role: 'user', content: parts as unknown }, { role: 'assistant', content: null, tool_calls: calls }]
    const sent = new Shield().mask(messages)
    expect(messages[0]!.content).toBe('Ольга')
    expect(parts[1]!.text).toBe('Клиент Ольга Смирнова')
    expect(sent[2]!.content).toEqual([parts[0], { type: 'text', text: 'Клиент [ИМЯ_1] [ИМЯ_2]' }])
    expect((sent[3] as typeof messages[2]).tool_calls).toEqual([{ id: 'c1', type: 'function', function: { name: 'crm_find', arguments: '{"phone":"[ТЕЛЕФОН_1]","name":"[ИМЯ_2]"}' } }])
    expect(calls[0]!.function.arguments).toContain('Смирнова')
  })

  it('reasoning and the legacy function call are masked; the name of a function is not', () => {
    const message = { role: 'assistant', content: '', reasoning_content: 'Ищу Ольгу Смирнову', function_call: { name: 'crm_find', arguments: '{"q":"olga@example.com"}' } }
    const sent = new Shield().mask([message])
    expect(sent[1]).toEqual({ role: 'assistant', content: '', reasoning_content: 'Ищу [ИМЯ_1] [ИМЯ_2]', function_call: { name: 'crm_find', arguments: '{"q":"[EMAIL_1]"}' } })
    expect(message.reasoning_content).toBe('Ищу Ольгу Смирнову')
    expect(message.function_call.arguments).toBe('{"q":"olga@example.com"}')
  })

  it('a bare string among content parts is masked; a part without text goes as is', () => {
    const image = { type: 'image_url', image_url: { url: 'https://example.com/olga@example.com.png' } }
    const sent = new Shield().mask([{ role: 'user', content: ['Ольга Смирнова', image, { type: 'text', text: '' }, { type: 'x', text: null }] }])
    expect(sent[1]!.content).toEqual(['[ИМЯ_1] [ИМЯ_2]', image, { type: 'text', text: '' }, { type: 'x', text: null }])
  })

  it.each([
    ['content is a number', [{ role: 'user', content: 5 }]],
    ['content is an object', [{ role: 'user', content: { text: 'Ольга' } }]],
    ['a part is a number', [{ role: 'user', content: [5] }]],
    ['a part is null', [{ role: 'user', content: [null] }]],
    ['a part is a list', [{ role: 'user', content: [['Ольга']] }]],
    ['a part text is not a string', [{ role: 'user', content: [{ type: 'text', text: { value: 'Ольга' } }] }]],
    ['a message is null', [null]],
    ['a message is a string', ['Ольга']],
    ['a message is a list', [[]]],
    ['messages is not a list', { role: 'user', content: 'Ольга' }],
    ['messages is null', null]
  ])('an unknown shape is refused, not passed through: %s', (_name, messages) => {
    expect(() => new Shield().mask(messages as unknown as ChatMessage[])).toThrow(MaskError)
  })

  it('a refusal in the middle of a request leaves the caller\'s messages as they were', () => {
    const messages = [
      { role: 'system', content: 'Ты помощник.' },
      { role: 'user', content: 'Клиент Ольга Смирнова' },
      { role: 'user', content: [{ type: 'text', text: 'Сергей \uD83D' }] }
    ]
    const copy = structuredClone(messages)
    expect(() => new Shield().mask(messages)).toThrow(MaskError)
    expect(messages).toEqual(copy)
    // A broken text in the last message is caught while names are learnt, too.
    expect(() => learn('Ольга \uDC00', new Vault())).toThrow(MaskError)
    expect(() => learn('Ольга \uD83D\uDE00', new Vault())).not.toThrow()
  })

  it('residual reports what the rules still find after the replacement', () => {
    // A detector that hides only the first of two e-mails leaves the second one for the residual pass.
    const once = (text: string) => [...text.matchAll(/\S+@\S+/g)].slice(0, 1).map(m => ({ start: m.index, end: m.index + m[0].length, kind: 'EMAIL' as const, weight: 90, key: m[0] }))
    const leaky = mask('a@b.by c@d.by', new Vault(), [once])
    expect(leaky.text).toBe('[EMAIL_1] c@d.by')
    expect(leaky.residual).toEqual({ EMAIL: 1 })
    // The real rules (checked against the PHP canon): the phone wins the overlap, and what is left around the tag reads as an address.
    const real = mask('Лесная 4;123-45-67')
    expect(real.text).toBe('Лесная 4;[ТЕЛЕФОН_1]')
    expect(real.residual).toEqual({ АДРЕС: 1 })
    expect(mask('Ольга').residual).toEqual({})
    // The shield adds the counts up over the messages of the request.
    const shield = new Shield()
    shield.mask([{ role: 'user', content: 'Лесная 4;123-45-67' }, { role: 'user', content: 'Ольга' }, { role: 'user', content: 'Лесная 4;123-45-67' }])
    expect(shield.residual()).toEqual({ АДРЕС: 2 })
    const clean = new Shield()
    clean.mask([{ role: 'user', content: 'Ольга' }])
    expect(clean.residual()).toEqual({})
    // A copy: the caller cannot change the counters of the shield.
    clean.residual().EMAIL = 5
    expect(clean.residual()).toEqual({})
  })

  it('stream() restores a streamed answer when something was hidden, and is null when nothing was', () => {
    const shield = new Shield()
    shield.mask([{ role: 'user', content: 'Клиент Ольга' }])
    const stream = shield.stream()
    expect(stream).toBeInstanceOf(StreamUnmasker)
    expect(['Звоните [ИМ', 'Я_1] завтра'].map(chunk => stream!.push(chunk)).join('') + stream!.flush()).toBe('Звоните Ольга завтра')
    const empty = new Shield()
    expect(empty.mask([{ role: 'user', content: 'Привет' }])).toEqual([{ role: 'user', content: 'Привет' }])
    expect(empty.stream()).toBeNull()
    expect(empty.restore('[ИМЯ_1]')).toBe('[ИМЯ_1]')
  })

  it('two shields share nothing', () => {
    const a = new Shield()
    const b = new Shield()
    a.mask([{ role: 'user', content: 'Клиент Ольга' }])
    expect(b.mask([{ role: 'user', content: 'Клиент Сергей, перезвонить Ольге' }])[1]!.content).toBe('Клиент [ИМЯ_1], перезвонить [ИМЯ_2]')
    expect(a.restore('[ИМЯ_1]')).toBe('Ольга')
    expect(b.restore('[ИМЯ_1]')).toBe('Сергей')
    expect(a.stats()).toEqual({ ИМЯ: 1 })
    expect(b.stats()).toEqual({ ИМЯ: 2 })
  })

  it('parsed data: tags are restored in string values, keys stay as they are', () => {
    const map = { '[ИМЯ_1]': 'Ольга' }
    expect(unmaskData({ '[ИМЯ_1]': '[ИМЯ_1]', 'list': [{ ИМЯ_1: 'для [ИМЯ_1]' }], 'n': 1, 'no': null, 'ok': true }, map))
      .toEqual({ '[ИМЯ_1]': 'Ольга', 'list': [{ ИМЯ_1: 'для Ольга' }], 'n': 1, 'no': null, 'ok': true })
    expect(unmaskData('[ИМЯ_1]', map)).toBe('Ольга')
  })

  it('a quote in a value keeps a JSON answer parseable', () => {
    const answer = unmaskAnswer('{"a":"[ИМЯ_1]"}', { '[ИМЯ_1]': 'О"Нил' })
    expect(JSON.parse(answer)).toEqual({ a: 'О"Нил' })
    expect(unmaskData({ a: ['[ИМЯ_1]'], n: 1 }, { '[ИМЯ_1]': 'О"Нил' })).toEqual({ a: ['О"Нил'], n: 1 })
  })

  it('char by char the caller never sees a piece of a tag', () => {
    const stream = new StreamUnmasker({ '[ИМЯ_1]': 'Ольга' })
    const seen = Array.from('Это [ИМЯ_1], и ИМЯ_1.').map(ch => stream.push(ch))
    seen.push(stream.flush())
    expect(seen.join('')).toBe('Это Ольга, и Ольга.')
    expect(seen.filter(piece => /ИМЯ|_1/.test(piece))).toEqual([])
    expect(holdFrom('Привет, [ИМ')).toBe('Привет, '.length)
    expect(holdFrom('список [1]')).toBe('список [1]'.length)
  })

  it('a prototype key in the answer is not a tag from the table', () => {
    expect(unmaskText('[ИМЯ_1]', Object.create({ '[ИМЯ_1]': 'x' }) as Record<string, string>)).toBe('(имя)')
  })
})

describe('privacy: pattern dialect and the setting', () => {
  it('translates the PCRE dialect: Unicode whitespace and scoped case-insensitivity', () => {
    expect(translate(String.raw`a\s[\s,]`)).toBe('a[\\t\\n\\v\\f\\r\\x85\\u180E\\p{Z}][\\t\\n\\v\\f\\r\\x85\\u180E\\p{Z},]')
    expect(translate(String.raw`(?i:д\.|у[аб]\p{L}*)x`)).toBe(String.raw`(?:[дД]\.|[уУ][аАбБ]\p{L}*)x`)
    // NBSP separates digit groups as a plain space does (PHP `/u`), U+FEFF does not.
    expect(mask('Звоните +375\u00A029\u00A0123-45-67').text).toBe('Звоните [ТЕЛЕФОН_1]')
    expect(rx(String.raw`^\s$`).test('\uFEFF')).toBe(false)
  })

  // Hostile text must neither hang the event loop nor switch a detector off for the data next to it.
  it.each([
    ['dots after an e-mail', 'a@' + 'a.'.repeat(10000) + ' Клиент Иван Петров, ivan.petrov@example.com', ['ivan.petrov@example.com', 'Петров']],
    ['a long number after a street', 'ул. Ленина ' + '1'.repeat(40) + '_ и ещё ул. Широкая, 46', ['Широкая, 46']],
    ['a long row of digit groups', '1 '.repeat(20000) + 'x. Звоните 8 (029) 123-45-67 или +375 29 765-43-21.', ['123-45-67', '765-43-21']],
    ['a solid run of letters', 'a'.repeat(60000) + ' Ольга Смирнова, olga@example.com', ['Смирнова', 'olga@example.com']],
    ['rows of dashes', ('1 ' + '-'.repeat(2000) + 'x ').repeat(50) + 'тел. +375 29 123-45-67', ['123-45-67']],
    ['many names', 'Иван Петров '.repeat(30000), ['Петров']]
  ])('hostile text, %s: fast and nothing next to it leaks', (_name, text, secrets) => {
    const started = Date.now()
    const masked = mask(text).text
    expect(secrets.filter(secret => masked.includes(secret))).toEqual([])
    expect(Date.now() - started).toBeLessThan(5000)
  })

  it('one compiled pattern serves every call and every scan starts from the beginning', () => {
    const re = rx(String.raw`\d+`)
    expect(matchAll(re, 'a 1 b 22').map(m => [m.index, m[0]])).toEqual([[2, '1'], [6, '22']])
    expect(matchAll(re, '333').map(m => [m.index, m[0]])).toEqual([[0, '333']])
    expect(mask('Ольга, +375 29 123-45-67').text).toBe(mask('Ольга, +375 29 123-45-67').text)
  })

  it('a table of numbers is parsed in time and the phone after it is hidden', () => {
    const started = Date.now()
    const masked = mask('1 '.repeat(150000) + '8 029 123 45 67').text
    expect(masked.endsWith(' 1 [ТЕЛЕФОН_1]')).toBe(true)
    expect(Date.now() - started).toBeLessThan(5000)
  })

  it('PRIVACY_MASK is on unless explicitly switched off', () => {
    expect([undefined, '', '1', 'true', 'yes', 'что-то'].map(privacyEnabled)).toEqual([true, true, true, true, true, true])
    expect(['0', 'false', 'OFF', ' no ', 'n', 'N', 'Off'].map(privacyEnabled)).toEqual([false, false, false, false, false, false, false])
  })
})
