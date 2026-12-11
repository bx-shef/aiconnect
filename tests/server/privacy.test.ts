import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  ALL_KINDS, decode, holdFrom, learn, mask, MaskError, NOTE, part, privacyEnabled, Shield, StreamUnmasker, unmaskAnswer,
  unmaskData, unmaskText, Vault
} from '../../server/utils/privacy'
import { TAG_SOURCE } from '../../server/utils/privacy/kinds'
import type { ChatMessage } from '../../server/utils/privacy'
import { nameBaseCacheSize } from '../../server/utils/privacy/detectors'
import { matchAll, rx, translate } from '../../server/utils/privacy/pattern'

// Shared vectors of the Tools AI line. The canon is PHP (bx-shef/toolsai, lib/privacy,
// `php tools/privacy-vectors.php --update`); the file is copied here byte for byte.
// The hash below is the hash of the canonical file: a local edit of the copy turns this test red,
// a new canonical file means updating the port until every case passes and then the hash.
const VECTORS_SHA256 = 'fe892e8d101e6a4c7142a08ce0cdf96192bae3c8ab283f9850d9192aa0ab5b2b'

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
    expect(vectors.version).toBe(7)
    // Exact sizes: a section that silently lost its cases would leave the run green.
    const sizes = Object.fromEntries((['mask', 'limits', 'unmask', 'answer', 'stream', 'messages'] as const).map(k => [k, vectors[k].length]))
    expect(sizes).toEqual({ mask: 120, limits: 7, unmask: 16, answer: 6, stream: 10, messages: 17 })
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
    // A value that is itself a tag ("[ИМЯ_1]", "Пользователю-3" typed in the source text) is not personal data.
    const isTag = (value: string): boolean => rx(TAG_SOURCE).test(value)
    const leaks = vectors.mask.filter(c => Object.values(c.map).some(value => !isTag(value) && c.masked.includes(value))).map(c => c.name)
    expect(leaks).toEqual([])
  })

  it('the meaning of the cases: tags instead of data, values in the table, business text untouched', () => {
    const byName = Object.fromEntries(vectors.mask.map(c => [c.name, c]))
    expect(byName['всё сразу']!.masked).toBe('Это Пользовательница-1, [ТЕЛЕФОН_1], [АДРЕС_1], [EMAIL_1]')
    expect(byName['всё сразу']!.map).toEqual({ 'Пользовательница-1': 'Ольга', '[ТЕЛЕФОН_1]': '+375 29 123-45-67', '[АДРЕС_1]': 'улица Ленина 5', '[EMAIL_1]': 'ivan@example.by' })
    expect(['артикул не телефон', 'сумма с пробелами не телефон', 'дата и время не телефон', 'деловой текст — не адрес'].map(name => byName[name]!.map)).toEqual([{}, {}, {}, {}])
  })

  it('one vault gives one person one tag across texts; the tag stands in the case of the name', () => {
    const vault = new Vault()
    expect(mask('Звонила Ольга', vault).text).toBe('Звонила Пользовательница-1')
    expect(mask('Перезвонить Ольге и Сергею', vault).text).toBe('Перезвонить Пользовательнице-1 и Пользователю-2')
    expect(vault.stats()).toEqual({ ИМЯ: 2 })
    expect(mask('Позвоните Наталье Петровой').map).toEqual({ 'Пользовательница-1': 'Наталья Петрова' })
  })

  it('a person tag in the source text is hidden as a number and comes back as the same word', () => {
    const result = mask('Напишите Пользовательнице-1')
    expect(result.text).toBe('Напишите [НОМЕР_1]')
    expect(result.map).toEqual({ '[НОМЕР_1]': 'Пользовательнице-1' })
  })

  it('records behind which the rules see no letters are decoded before the search', () => {
    const escaped = String.raw`\u041e\u043b\u044c\u0433\u0430 &#1057;&#1084;&#1080;&#1088;&#1085;&#1086;&#1074;&#1072; &nbsp;+375&nbsp;29&nbsp;123-45-67`
    const result = mask(escaped)
    expect(result.text).toBe('Пользовательница-1  [ТЕЛЕФОН_1]')
    expect(result.map).toEqual({ 'Пользовательница-1': 'Ольга Смирнова', '[ТЕЛЕФОН_1]': '+375 29 123-45-67' })
    // A quote or a backslash from a record is not decoded: it would break the JSON it stood in.
    expect(decode(String.raw`{"a":"\u0022 \\u041e"}`)).toBe(String.raw`{"a":"\u0022 \\u041e"}`)
    expect(decode('&#34;&#x110000;&#55357;')).toBe('&#34;&#x110000;&#55357;')
  })

  it('a single CRM name field gets the part of the name by the kind of the word', () => {
    expect([part('Ринатовна', 'SECOND_NAME'), part('Ринатовна', 'NAME'), part('Ринатовна', 'LAST_NAME')]).toEqual(['Ринатовна', '', ''])
    expect([part('Никита', 'NAME'), part('Никита', 'LAST_NAME'), part('Никита', 'SECOND_NAME')]).toEqual(['Никита', '', ''])
    expect(unmaskAnswer('{"NAME":"Пользовательница-1","LAST_NAME":"Пользовательница-1"}', { 'Пользовательница-1': 'Анна Ким' })).toBe('{"NAME":"Анна","LAST_NAME":"Ким"}')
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
    expect(sent[1]!.content).toBe('Клиент Пользовательница-1, телефон [ТЕЛЕФОН_1], почта [EMAIL_1].')
    expect(shield.restore('Напишите Пользовательнице-1 на [EMAIL_1].')).toBe('Напишите Ольге Смирновой на olga@example.com.')
    expect(shield.stats()).toEqual({ ИМЯ: 1, ТЕЛЕФОН: 1, EMAIL: 1 })
  })

  it('an instruction keeps a single name that is not in the data; a name from the conversation is hidden there too', () => {
    const shield = new Shield()
    const sent = shield.mask([
      { role: 'system', content: 'Ты — Алиса. Тег «Ирина-тур».' },
      { role: 'user', content: 'Здравствуйте, это Ирина.' }
    ])
    expect(sent.map(m => m.content)).toEqual(['Ты — Алиса. Тег «Пользовательница-1-тур».\n\n' + NOTE, 'Здравствуйте, это Пользовательница-1.'])
    expect(shield.residual()).toEqual({})
    // "developer" is an instruction as well; nothing hidden — no note.
    const developer = [{ role: 'developer', content: 'Ты — Алиса, клиент Ирина.' }, { role: 'user', content: 'Привет' }]
    expect(new Shield().mask(developer)).toEqual(developer)
    // The same text as data is hidden.
    expect(new Shield().mask([{ role: 'user', content: 'Ты — Алиса, клиент Ирина.' }])[1]!.content).toBe('Ты — Пользовательница-1, клиент Пользовательница-2.')
  })

  it('messages are not mutated; text parts and tool-call arguments are masked, other parts are left alone', () => {
    const parts = [{ type: 'image_url', image_url: { url: 'data:x' } }, { type: 'text', text: 'Клиент Ольга Смирнова' }]
    const calls = [{ id: 'c1', type: 'function', function: { name: 'crm_find', arguments: '{"phone":"+375 29 123-45-67","name":"Смирнова"}' } }]
    const messages = [{ role: 'user', content: 'Ольга' }, { role: 'user', content: parts as unknown }, { role: 'assistant', content: null, tool_calls: calls }]
    const sent = new Shield().mask(messages)
    expect(messages[0]!.content).toBe('Ольга')
    expect(parts[1]!.text).toBe('Клиент Ольга Смирнова')
    expect(sent[1]!.content).toBe('Пользовательница-1')
    expect(sent[2]!.content).toEqual([parts[0], { type: 'text', text: 'Клиент Пользовательница-2' }])
    expect((sent[3] as typeof messages[2]).tool_calls).toEqual([{ id: 'c1', type: 'function', function: { name: 'crm_find', arguments: '{"phone":"[ТЕЛЕФОН_1]","name":"Пользовательница-2"}' } }])
    expect(calls[0]!.function.arguments).toContain('Смирнова')
  })

  it('reasoning and the legacy function call are masked; the name of a function is not', () => {
    const message = { role: 'assistant', content: '', reasoning_content: 'Ищу Ольгу Смирнову', function_call: { name: 'crm_find', arguments: '{"q":"olga@example.com"}' } }
    const sent = new Shield().mask([message])
    expect(sent[1]).toEqual({ role: 'assistant', content: '', reasoning_content: 'Ищу Пользовательницу-1', function_call: { name: 'crm_find', arguments: '{"q":"[EMAIL_1]"}' } })
    expect(message.reasoning_content).toBe('Ищу Ольгу Смирнову')
    expect(message.function_call.arguments).toBe('{"q":"olga@example.com"}')
  })

  it('a bare string among content parts is masked; a part without text goes as is, the path of its address is masked', () => {
    const image = { type: 'image_url', image_url: { url: 'https://example.com/olga@example.com.png' } }
    const sent = new Shield().mask([{ role: 'user', content: ['Ольга Смирнова', image, { type: 'text', text: '' }, { type: 'x', text: null }] }])
    expect(sent[1]!.content).toEqual(['Пользовательница-1', { type: 'image_url', image_url: { url: 'https://example.com/%5BEMAIL_1%5D' } }, { type: 'text', text: '' }, { type: 'x', text: null }])
  })

  it('an unknown message shape does not go open (fail-closed): strings at any depth are masked, service keys stay', () => {
    const messages: unknown[] = [
      { role: 'user', content: 'Клиентка Ольга Смирнова' },
      { role: 'assistant', content: null, refusal: 'Смирновой не звоню', reasoning: { text: 'тел. +375 29 123-45-67' },
        reasoning_content: [{ type: 'text', text: 'olga@example.com' }], audio: { id: 'a1', transcript: 'перезвоните Смирновой' },
        tool_calls: [{ id: 'call_375291234567', type: 'function', function: { name: 'crm_find', arguments: { phone: '+375 29 123-45-67', name: 'Ольга Смирнова', type: 'olga@example.com' } } }, '+375 29 765-43-21'],
        function_call: { name: 'crm_find', arguments: { email: 'olga@example.com' } }, x_new_field: [{ deep: ['Смирнова, улица Ленина 5'] }] },
      { role: 'tool', tool_call_id: 'call_375291234567', content: [{ type: 'tool_result', content: 'Ольга Смирнова' }, { type: 'tool_use', id: 'u1', name: 'crm_find', input: { q: 'olga@example.com' } }] },
      'Смирнова просила перезвонить'
    ]
    const copy = structuredClone(messages)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const odd = new Shield().mask(messages) as any[]
    const wire = JSON.stringify(odd)
    expect(['Смирнов', 'Ольга', '123-45-67', '765-43-21', 'olga@example.com', 'Ленина'].filter(v => wire.includes(v))).toEqual([])
    expect([odd[2].tool_calls[0].function.name, odd[3].content[1].name, odd[2].audio.id, odd[2].role]).toEqual(['crm_find', 'crm_find', 'a1', 'assistant'])
    // A run of 7+ digits in a service value becomes letters (HMAC on the key of the request): the number does not go,
    // the call and the tool answer stay linked.
    const callId: string = odd[2].tool_calls[0].id
    expect([callId.includes('375291234567'), /^call_n[a-p]{12}$/.test(callId), odd[3].tool_call_id === callId]).toEqual([false, true, true])
    // Inside the data (call arguments) "name" and "type" are data: masked as any string.
    expect(odd[2].tool_calls[0].function.arguments).toEqual({ phone: '[ТЕЛЕФОН_1]', name: 'Пользовательница-1', type: '[EMAIL_1]' })
    expect(odd[4]).toBe('Пользовательница-1 просила перезвонить')
    expect(messages).toEqual(copy)
  })

  it.each([
    ['content is a number', [{ role: 'user', content: 5 }, { role: 'user', content: 'Ольга' }], [{ role: 'user', content: 5 }, { role: 'user', content: 'Пользовательница-1' }]],
    ['content is an object', [{ role: 'user', content: { text: 'Ольга' } }], [{ role: 'user', content: { text: 'Пользовательница-1' } }]],
    ['a part is a list', [{ role: 'user', content: [['Ольга']] }], [{ role: 'user', content: [['Пользовательница-1']] }]],
    ['a part text is an object', [{ role: 'user', content: [{ type: 'text', text: { value: 'Ольга' } }] }], [{ role: 'user', content: [{ type: 'text', text: { value: 'Пользовательница-1' } }] }]],
    ['a message is null', [null, { role: 'user', content: 'Ольга' }], [null, { role: 'user', content: 'Пользовательница-1' }]],
    ['a message is a list: data, "name" too', [['Ольга', { name: 'Ольга' }]], [['Пользовательница-1', { name: 'Пользовательница-1' }]]]
  ])('an unknown shape is masked, not refused: %s', (_name, messages, expected) => {
    expect(new Shield().mask(messages as unknown[]).slice(1)).toEqual(expected)
  })

  it('a "__proto__" key of parsed JSON stays a plain field and is masked', () => {
    const sent = new Shield().mask(JSON.parse('[{"role":"user","__proto__":{"x":"Ольга"}}]') as unknown[])
    const message = sent[1] as Record<string, unknown>
    expect(Object.getPrototypeOf(message)).toBe(Object.prototype)
    expect(Object.getOwnPropertyDescriptor(message, '__proto__')?.value).toEqual({ x: 'Пользовательница-1' })
  })

  it('a service key goes as is only as a token; an object under it is walked', () => {
    const fio = 'Ольга Смирнова +375 29 123-45-67'
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const sent = new Shield().mask<any>([
      { role: 'user', name: fio, id: fio, status: fio, content: [{ type: 'text', text: 'ок', cache_control: { type: 'ephemeral', note: fio } }] },
      { role: fio, content: 'ок' },
      { role: 'assistant', content: null, tool_calls: [{ id: fio, type: 'function', function: { name: 'crm_find', arguments: '{}' } }] }
    ])
    const wire = JSON.stringify(sent)
    expect([wire.includes('Смирнов'), wire.includes('123-45-67')]).toEqual([false, false])
    expect([sent[1].role, sent[1].content[0].type, sent[1].content[0].cache_control.type, sent[3].tool_calls[0].type, sent[3].tool_calls[0].function.name])
      .toEqual(['user', 'text', 'ephemeral', 'function', 'crm_find'])
  })

  it('a picture, a sound, a file: only the content goes as is; a file name, text in a data URL, the query of an address are masked', () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const sent = new Shield().mask<any>([{ role: 'user', content: [
      { type: 'image_url', image_url: { url: 'https://olga@example.com:pw@cdn.example.com/a/photo.png?phone=%2B375%2029%20123-45-67&size=1#Смирнова', detail: 'low' } },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' } },
      { type: 'file', file: { filename: 'Договор Смирнова Ольга.pdf', file_data: 'data:text/plain;base64,' + Buffer.from('Клиентка Ольга Смирнова, тел. +375 29 123-45-67').toString('base64') } },
      { type: 'file', file: { filename: 'scan.pdf', file_data: 'data:application/pdf;base64,JVBERi0xLjQ=' } },
      { type: 'input_audio', input_audio: { data: 'UklGRiQAAABXQVZF', format: 'wav' } },
      { type: 'file', file: { file_data: 'data:application/json,%7B%22fio%22%3A%22%D0%9E%D0%BB%D1%8C%D0%B3%D0%B0%22%7D' } }
    ] }, { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'file', data: 'Ольга Смирнова', function: { name: 'f', arguments: '{"fio":"Ольга Смирнова"}' } }] }])
    const address: string = sent[1].content[0].image_url.url
    const plain = decodeURIComponent(address)
    expect([address.startsWith('https://'), address.includes('@cdn.example.com/a/photo.png?'), address.includes('size=1'), plain.includes('olga@'), plain.includes('123-45-67'), plain.includes('Смирнова')])
      .toEqual([true, true, true, false, false, false])
    // RFC 3986 as PHP rawurlencode: the tag "[EMAIL_1]" is encoded with its brackets.
    expect(address.startsWith('https://%5BEMAIL_1%5D%3Apw@cdn.example.com/')).toBe(true)
    expect([sent[1].content[1].image_url.url, sent[1].content[3].file.file_data, sent[1].content[4].input_audio.data, sent[1].content[1].image_url.detail])
      .toEqual(['data:image/png;base64,iVBORw0KGgo=', 'data:application/pdf;base64,JVBERi0xLjQ=', 'UklGRiQAAABXQVZF', undefined])
    expect([sent[1].content[2].file.filename, Buffer.from(sent[1].content[2].file.file_data.slice('data:text/plain;base64,'.length), 'base64').toString('utf8')])
      .toEqual(['Договор Пользовательница-1.pdf', 'Клиентка Пользовательница-1, тел. [ТЕЛЕФОН_1]'])
    expect(decodeURIComponent(sent[1].content[5].file.file_data.slice('data:application/json,'.length))).toBe('{"fio":"Пользовательница-2"}')
    // "type: file" outside content (a tool call) is not a file part: its data and arguments are masked.
    expect([sent[2].tool_calls[0].data, sent[2].tool_calls[0].function.arguments]).toEqual(['Пользовательница-1', '{"fio":"Пользовательница-1"}'])
  })

  it('an address part is re-encoded only when something was masked; "+" is a space, as PHP urldecode', () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const sent = new Shield().mask<any>([{ role: 'user', content: [
      { type: 'image_url', image_url: { url: 'https://cdn.example.com/a.png?q=a+b%20c&name=%D0%9E%D0%BB%D1%8C%D0%B3%D0%B0+%D0%A1%D0%BC%D0%B8%D1%80%D0%BD%D0%BE%D0%B2%D0%B0&x' } },
      { type: 'image_url', image_url: { url: 'https://cdn.example.com/b.png?who=Ольга!(клиент)' } }
    ] }])
    expect(sent[1].content[0].image_url.url).toBe('https://cdn.example.com/a.png?q=a+b%20c&name=%D0%9F%D0%BE%D0%BB%D1%8C%D0%B7%D0%BE%D0%B2%D0%B0%D1%82%D0%B5%D0%BB%D1%8C%D0%BD%D0%B8%D1%86%D0%B0-1&x')
    // RFC 3986: "!", "(" and ")" are encoded too, as PHP rawurlencode does (encodeURIComponent keeps them).
    expect(sent[1].content[1].image_url.url).toBe('https://cdn.example.com/b.png?who=%D0%9F%D0%BE%D0%BB%D1%8C%D0%B7%D0%BE%D0%B2%D0%B0%D1%82%D0%B5%D0%BB%D1%8C%D0%BD%D0%B8%D1%86%D0%B0-2%21%28%D0%BA%D0%BB%D0%B8%D0%B5%D0%BD%D1%82%29')
  })

  describe('content parts with a file: only allowed kinds, anything unclear is refused (toolsai#823, round 2)', () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const one = (part: unknown): any => (new Shield().mask([{ role: 'user', content: [part] }]).at(-1)!.content as unknown[])[0]
    const refused = (part: unknown): boolean => {
      try {
        new Shield().mask([{ role: 'user', content: [part] }])
      } catch (e) {
        return e instanceof MaskError
      }
      return false
    }
    const secret = 'Клиентка Ольга Смирнова, тел. +375 29 123-45-67'
    const hidden = 'Клиентка Пользовательница-1, тел. [ТЕЛЕФОН_1]'
    const b64 = (value: string | Uint8Array): string => Buffer.from(value as string).toString('base64')
    const bytes = (...codes: number[]): Uint8Array => Uint8Array.from(codes)
    const noSecret = (value: string): boolean => !value.includes('Смирнов') && !value.includes('123-45-67')

    it('a data URL without a type is text; a type not on the list, broken base64, non-UTF-8 — refused', () => {
      expect(Buffer.from(one({ type: 'image_url', image_url: { url: 'data:;base64,' + b64(secret) } }).image_url.url.slice('data:;base64,'.length), 'base64').toString('utf8')).toBe(hidden)
      expect([
        refused({ type: 'image_url', image_url: { url: 'data:video/mp4;base64,AAAA' } }),
        refused({ type: 'file', file: { file_data: 'data:application/octet-stream;base64,' + b64(secret) } }),
        refused({ type: 'image_url', image_url: { url: 'data:application/zip,' + encodeURIComponent(secret) } }),
        refused({ type: 'file', file: { file_data: 'data:text/plain;base64,@@@не base64@@@' } }),
        refused({ type: 'file', file: { file_data: 'data:text/plain;base64,' + b64(Buffer.concat([Buffer.from([0xC0, 0xC1, 0xFF]), Buffer.from(' Ольга')])) } }),
        refused({ type: 'image_url', image_url: { url: 'data:text/plain,%C0%C1 Ольга' } })
      ]).toEqual([true, true, true, true, true, true])
    })

    it('a byte order mark stays in decoded text, as in the canon; base64 split by \\f or \\v is not base64 (PHP strict)', () => {
      const bom = Buffer.from([0xEF, 0xBB, 0xBF])
      const withBom = Buffer.concat([bom, Buffer.from(secret)])
      const fileData: string = one({ type: 'file', file: { file_data: withBom.toString('base64') } }).file.file_data
      const dataUrl: string = one({ type: 'file', file: { file_data: 'data:text/plain;base64,' + withBom.toString('base64') } }).file.file_data
      const encoded: string = one({ type: 'image_url', image_url: { url: 'data:text/plain,%EF%BB%BF' + encodeURIComponent(secret) } }).image_url.url
      expect([Buffer.from(fileData, 'base64').toString('utf8'), Buffer.from(dataUrl.slice('data:text/plain;base64,'.length), 'base64').toString('utf8'),
        decodeURIComponent(encoded.slice('data:text/plain,'.length))]).toEqual(Array(3).fill('\uFEFF' + hidden))
      const b = b64(secret)
      const split = (sep: string): string => b.slice(0, 8) + sep + b.slice(8)
      expect([refused({ type: 'file', file: { file_data: 'data:text/plain;base64,' + split('\f') } }), refused({ type: 'file', file: { file_data: split('\v') } }),
        refused({ type: 'file', file: { file_data: 'data:text/plain;base64,' + split(' \t\r\n') } })]).toEqual([true, true, false])
    })

    it('SVG is a picture made of text: decoded, masked, put back (base64 and %-record)', () => {
      const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text>' + secret + '</text></svg>'
      const svg64: string = one({ type: 'image_url', image_url: { url: 'data:image/svg+xml;base64,' + b64(svg) } }).image_url.url
      const svgUtf: string = one({ type: 'image_url', image_url: { url: 'data:image/svg+xml;utf8,' + encodeURIComponent(svg) } }).image_url.url
      expect([Buffer.from(svg64.slice('data:image/svg+xml;base64,'.length), 'base64').toString('utf8'), decodeURIComponent(svgUtf.slice('data:image/svg+xml;utf8,'.length))])
        .toEqual(Array(2).fill('<svg xmlns="http://www.w3.org/2000/svg"><text>' + hidden + '</text></svg>'))
    })

    it('`data` goes as is only as base64 with a binary kind next to it', () => {
      const png = b64(bytes(0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0, 0, 0, 0, 0))
      expect([one({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: png } }).source.data,
        one({ type: 'input_audio', input_audio: { data: 'UklGRiQAAABXQVZF', format: 'wav' } }).input_audio.data]).toEqual([png, 'UklGRiQAAABXQVZF'])
      expect([noSecret(one({ type: 'file', source: { type: 'text', media_type: 'text/plain', data: secret } }).source.data),
        refused({ type: 'image', source: { type: 'base64', data: secret } }),
        noSecret(one({ type: 'input_audio', input_audio: { data: secret, format: 'wav' } }).input_audio.data)]).toEqual([true, true, true])
    })

    it('refuses encoded media data when its kind is missing or unsupported', () => {
      const data = b64(secret)
      for (const source of [
        { type: 'base64', data }, { encoding: 'base64', data }, { data },
        { data, type: 'base64', media_type: 'application/zip' },
        { data, mime_type: 'application/octet-stream' }, { data: [data], type: 'base64' },
        { type: 'base64', media_type: 'image/png', data: data + '!' }
      ]) expect(refused({ type: 'image', source })).toBe(true)
      const encoded = one({ type: 'file', source: { data, type: 'base64', media_type: 'text/plain' } }).source.data
      expect(Buffer.from(encoded, 'base64').toString('utf8')).toBe(hidden)
      expect(refused({ type: 'file', source: { type: 'base64', mime: 'text/plain', data: b64(bytes(0xFF)) } })).toBe(true)
    })

    it('checks decoded text even when a binary media type or audio format is declared', () => {
      for (const prefix of ['%PDF-1.4 ', 'GIF89a ', 'ID3 ']) {
        const data = b64(prefix + secret)
        const result = one({ type: 'image', source: { media_type: 'image/png', data } }).source.data
        expect(Buffer.from(result, 'base64').toString('utf8')).toBe(prefix + hidden)
      }
      const url = 'data:image/png,' + encodeURIComponent(secret)
      expect(decodeURIComponent(one({ type: 'image_url', image_url: { url } }).image_url.url)).toBe('data:image/png,' + hidden)
      expect(refused({ type: 'image_url', image_url: { url: 'data:image/png,%FF%00' } })).toBe(true)
      for (const format of ['pcm16', 'g711_ulaw', 'g711_alaw']) {
        const raw = b64(bytes(0xFE, 0x20))
        expect(one({ type: 'input_audio', input_audio: { data: raw, format } }).input_audio.data).toBe(raw)
        const encoded = one({ type: 'input_audio', input_audio: { data: b64(secret), format } }).input_audio.data
        expect(Buffer.from(encoded, 'base64').toString('utf8')).toBe(hidden)
      }
    })

    it('file_data without a data prefix: a binary file by its first bytes as is, UTF-8 text masked, anything else refused', () => {
      const pdf = b64(Buffer.concat([Buffer.from('%PDF-1.4\n%'), Buffer.from([0xE2, 0xE3, 0xCF, 0xD3, 0x0A])]))
      const asciiPdf = b64('%PDF-1.4\n1 0 obj\n(qa@example.test)\nendobj\n%%EOF')
      expect(one({ type: 'file', file: { file_data: asciiPdf } }).file.file_data).toBe(asciiPdf)
      const mp3 = b64(bytes(0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0))
      const frame = b64(bytes(0xFF, 0xFB, 0x90, 0x00))
      const webp = b64(Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEBPVP8 ')]))
      expect([pdf, mp3, frame, webp].map(data => one({ type: 'file', file: { file_data: data } }).file.file_data)).toEqual([pdf, mp3, frame, webp])
      expect(Buffer.from(one({ type: 'file', file: { file_data: b64(secret) } }).file.file_data, 'base64').toString('utf8')).toBe(hidden)
      expect([
        refused({ type: 'file', file: { file_data: secret } }),
        refused({ type: 'file', file: { file_data: b64(Buffer.concat([Buffer.from([0, 1, 2, 0xC0, 0xC1, 0xFF]), Buffer.from(secret)])) } }),
        // RIFF without WEBP/WAVE at offset 8 is not a known kind.
        refused({ type: 'file', file: { file_data: b64(Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('AVI '), Buffer.from([0xFF, 0xFE])])) } })
      ]).toEqual([true, true, true])
    })

    it('the path of an http(s) address: segments go through the rules, the host stays; "+" in the path is a plus', () => {
      const address: string = one({ type: 'image_url', image_url: { url: 'https://cdn.example.com/clients/olga.smirnova%40example.com/%D0%A1%D0%BC%D0%B8%D1%80%D0%BD%D0%BE%D0%B2%D0%B0%20%D0%9E%D0%BB%D1%8C%D0%B3%D0%B0/photo.png' } }).image_url.url
      expect([address.startsWith('https://cdn.example.com/clients/'), address.endsWith('/photo.png'), decodeURIComponent(address).includes('olga.smirnova'), decodeURIComponent(address).includes('Смирнов')])
        .toEqual([true, true, false, false])
      // rawurldecode in the path: "+" stays a plus, so "+375 29 123-45-67" is still a phone there.
      expect(one({ type: 'image_url', image_url: { url: 'https://cdn.example.com/a/+375%2029%20123-45-67/b' } }).image_url.url).toBe('https://cdn.example.com/a/%5B%D0%A2%D0%95%D0%9B%D0%95%D0%A4%D0%9E%D0%9D_1%5D/b')
    })

    it('a service token: with a finding of the rules it is replaced whole; 7+ digits in a row become letters, the same in the call and the answer', () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const tok = new Shield().mask<any>([{ role: 'user', name: '8-029-123-45-67', content: 'ок' },
        { role: 'assistant', content: null, tool_calls: [{ id: 'call_80291234567', type: 'function', function: { name: 'crm_find', arguments: '{}' } }] },
        { role: 'tool', tool_call_id: 'call_80291234567', content: 'ок' }]).filter(m => m.role !== 'system')
      expect([tok[0].name === 'author_1', /[0-9]{7}/.test(tok[1].tool_calls[0].id), tok[2].tool_call_id === tok[1].tool_calls[0].id,
        new Shield().mask([{ role: 'tool', tool_call_id: 'call_123456', content: 'ок' }])[0]!.tool_call_id]).toEqual([true, false, true, 'call_123456'])
      // A token in which the rules found something is replaced whole, not with a tag: an Anthropic id takes only ^[a-zA-Z0-9_-]+$.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const phoneId = new Shield().mask<any>([{ role: 'assistant', content: null, tool_calls: [{ id: '8-029-123-45-67', type: 'function', function: { name: 'f', arguments: '{}' } }] },
        { role: 'tool', tool_call_id: '8-029-123-45-67', content: 'ок' }]).filter(m => m.role !== 'system')
      expect([/^n[a-p]{12}$/.test(phoneId[0].tool_calls[0].id), phoneId[1].tool_call_id === phoneId[0].tool_calls[0].id]).toEqual([true, true])
      // The boundary: six digits stay, seven are replaced.
      const ids = new Shield().mask([{ role: 'tool', tool_call_id: 'call_123456', content: 'ок' }, { role: 'tool', tool_call_id: 'call_1234567', content: 'ок' }])
        .map(m => m.tool_call_id as string)
      expect([ids[0], /^call_n[a-p]{12}$/.test(ids[1]!)]).toEqual(['call_123456', true])
      // A key of its own per request: another request gives another replacement.
      const id = (): string => (new Shield().mask([{ role: 'tool', tool_call_id: 'call_80291234567', content: 'ок' }])[0]!.tool_call_id as string)
      expect(id()).not.toBe(id())
    })
  })

  it('formsOf: candidates of different stems come in the order they were accepted, not by the length of the cut ending', () => {
    const vault = new Vault()
    vault.learn('Ким', 'ким')
    vault.learn('Кимом', 'кимом')
    expect(vault.formsOf('Кимом')).toEqual(['Ким', 'Кимом'])
  })

  it('opaque values of the provider go as is; the text of reasoning is masked', () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const sent = new Shield().mask<any>([{ role: 'assistant', content: [
      { type: 'thinking', thinking: 'Ольга Смирнова просила перезвонить', signature: 'Ольга Смирнова +375 29 123-45-67' },
      { type: 'redacted_thinking', data: 'Ольга Смирнова' },
      { type: 'text', text: 'ок', signature: 'Ольга Смирнова' }
    ], reasoning_details: [{ type: 'reasoning.encrypted', data: 'Анна Петрова' }, { type: 'reasoning.text', text: 'Ольга Смирнова' }],
    encrypted_content: 'olga@example.com', audio: { id: 'audio_1', data: 'Сергей Иванов', transcript: 'Ольга Смирнова' } }])
    expect([sent[1].content[0].signature, sent[1].content[1].data, sent[1].reasoning_details[0].data, sent[1].encrypted_content, sent[1].audio.data])
      // Values with a name in them are taken here on purpose: an opaque value is not even looked at.
      .toEqual(['Ольга Смирнова +375 29 123-45-67', 'Ольга Смирнова', 'Анна Петрова', 'olga@example.com', 'Сергей Иванов'])
    expect([sent[1].content[0].thinking, sent[1].content[2].signature, sent[1].reasoning_details[1].text, sent[1].audio.transcript])
      .toEqual(['Пользовательница-1 просила перезвонить', 'Пользовательница-1', 'Пользовательница-1', 'Пользовательница-1'])
  })

  it('a message deeper than 64 levels is refused; 40 levels are masked', () => {
    const nest = (levels: number): unknown => {
      let value: unknown = 'Ольга Смирнова'
      for (let i = 0; i < levels; i++) value = { x: value }
      return value
    }
    expect(() => new Shield().mask([{ role: 'user', content: 'ок', extra: nest(70) }])).toThrow(MaskError)
    expect(() => new Shield().mask([{ role: 'user', content: [{ type: 'image_url', image_url: nest(70) }] }])).toThrow(MaskError)
    expect(JSON.stringify(new Shield().mask([{ role: 'user', content: 'ок', extra: nest(40) }]))).not.toContain('Смирнов')
  })

  it.each([
    ['messages is not a list', { role: 'user', content: 'Ольга' }],
    ['messages is null', null]
  ])('not a list of messages is refused: %s', (_name, messages) => {
    expect(() => new Shield().mask(messages as unknown as ChatMessage[])).toThrow(MaskError)
  })

  it('a broken text is refused by learn() and mask() themselves; Shield scrubs it first (see below)', () => {
    expect(() => learn('Ольга \uDC00', new Vault())).toThrow(MaskError)
    expect(() => learn('Ольга \uD83D\uDE00', new Vault())).not.toThrow()
  })

  it('a broken string in a message becomes "?", the rest is masked as usual (mb_scrub in the canon)', () => {
    const sent = new Shield().mask([{ role: 'user', content: 'Звонила Ольга ' + String.fromCharCode(0xD83D) + ', телефон +375 29 123-45-67 ' + String.fromCharCode(0xDC00) }])
    expect(sent[1]!.content).toBe('Звонила Пользовательница-1 ?, телефон [ТЕЛЕФОН_1] ?')
  })

  it('residual reports what the rules still find after the replacement', () => {
    // A detector that hides only the first of two e-mails leaves the second one for the residual pass.
    const once = (text: string) => [...text.matchAll(/\S+@\S+/g)].slice(0, 1).map(m => ({ start: m.index, end: m.index + m[0].length, kind: 'EMAIL' as const, weight: 90, key: m[0] }))
    const leaky = mask('a@b.by c@d.by', new Vault(), null, [once])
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
    expect(['Звоните Пользов', 'ательнице-', '1 завтра'].map(chunk => stream!.push(chunk)).join('') + stream!.flush()).toBe('Звоните Ольге завтра')
    const empty = new Shield()
    expect(empty.mask([{ role: 'user', content: 'Привет' }])).toEqual([{ role: 'user', content: 'Привет' }])
    expect(empty.stream()).toBeNull()
    expect(empty.restore('[ИМЯ_1]')).toBe('[ИМЯ_1]')
  })

  it('two shields share nothing', () => {
    const a = new Shield()
    const b = new Shield()
    a.mask([{ role: 'user', content: 'Клиент Ольга' }])
    expect(b.mask([{ role: 'user', content: 'Клиент Сергей, перезвонить Ольге' }])[1]!.content).toBe('Клиент Пользователь-1, перезвонить Пользовательнице-2')
    expect(a.restore('Пользовательница-1')).toBe('Ольга')
    expect(b.restore('Пользователь-1')).toBe('Сергей')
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
    expect(holdFrom('Привет, мир')).toBe('Привет, мир'.length)
    expect(holdFrom('список [1]')).toBe('список [1]'.length)
    const people = new StreamUnmasker({ '[ТЕЛЕФОН_1]': 'Ольга', 'Пользовательница-2': 'Анна' })
    const pieces = Array.from('Это [ТЕЛЕФОН_1], и ТЕЛЕФОН_1, и Пользовательнице-2.').map(ch => people.push(ch))
    pieces.push(people.flush())
    expect(pieces.join('')).toBe('Это Ольга, и Ольга, и Анне.')
    expect(pieces.filter(piece => /ТЕЛ|_1|ольз/u.test(piece))).toEqual([])
  })

  it('a prototype key in the answer is not a tag from the table', () => {
    expect(unmaskText('[ИМЯ_1]', Object.create({ '[ИМЯ_1]': 'x' }) as Record<string, string>)).toBe('(имя)')
  })
})

describe('privacy: pattern dialect and the setting', () => {
  it('translates the PCRE dialect: Unicode whitespace and scoped case-insensitivity', () => {
    expect(translate(String.raw`a\s[\s,]\S`)).toBe(String.raw`a[\t\n\v\f\r\u0085\u180E\p{Z}][\t\n\v\f\r\u0085\u180E\p{Z},][^\t\n\v\f\r\u0085\u180E\p{Z}]`)
    expect(() => translate(String.raw`[\S]`)).toThrow()
    expect(translate(String.raw`(?i:д\.|у[аб]\p{L}*)x`)).toBe(String.raw`(?:[дД]\.|[уУ][аАбБ]\p{L}*)x`)
    // NBSP separates digit groups as a plain space does (PHP `/u`), U+FEFF does not.
    expect(mask('Звоните +375\u00A029\u00A0123-45-67').text).toBe('Звоните [ТЕЛЕФОН_1]')
    expect(rx(String.raw`^\s$`).test('\uFEFF')).toBe(false)
  })

  it('\\s is exactly Rx::SPACE of the canon (U+0085 and U+180E included), \\S is its complement, over every code point', () => {
    // PHP's /u \s: the controls 9 to 13, U+0085, U+180E and \p{Z} (tests/privacy_test.php in toolsai checks it against PCRE).
    const separator = /^\p{Z}$/u
    const space = rx(String.raw`^\s$`)
    const nonSpace = rx(String.raw`^\S$`)
    const wrong: string[] = []
    for (let code = 0; code <= 0x10FFFF; code++) {
      if (code >= 0xD800 && code <= 0xDFFF) continue
      const ch = String.fromCodePoint(code)
      const expected = (code >= 9 && code <= 13) || code === 0x85 || code === 0x180E || separator.test(ch)
      if (space.test(ch) !== expected || nonSpace.test(ch) === expected) wrong.push('U+' + code.toString(16).toUpperCase())
    }
    expect(wrong).toEqual([])
  })

  // Hostile text must neither hang the event loop nor switch a detector off for the data next to it.
  it.each([
    ['dots after an e-mail', 'a@' + 'a.'.repeat(10000) + ' Клиент Иван Петров, ivan.petrov@example.com', ['ivan.petrov@example.com', 'Петров']],
    ['a long number after a street', 'ул. Ленина ' + '1'.repeat(16) + '_ и ещё ул. Широкая, 46', ['Широкая, 46']],
    ['a long number after a street, longer', 'ул. Ленина ' + '1'.repeat(40) + '_ и ещё ул. Широкая, 46', ['Широкая, 46']],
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

  // Thousands of DIFFERENT surnames (security review of this port): going over every accepted word and every person
  // of the request for each word took quadratic time — 150 KB in 15–30 s; by the index (Vault.formsOf, the surname
  // index of Vault.person, one anchored pattern of the dictionary) — well under a second. The same case as in the
  // canon (tests/privacy_test.php), the same 5 s limit.
  const surname = (i: number): string => {
    const consonants = ['б', 'в', 'г', 'д', 'ж', 'з', 'к', 'л', 'м', 'н', 'п', 'р', 'с', 'т', 'ф', 'х']
    const vowels = ['а', 'о', 'у', 'е', 'и']
    let out = ''
    do {
      out += consonants[i % 16]! + vowels[Math.floor(i / 16) % 5]!
      i = Math.floor(i / 80)
    } while (i > 0)
    return out[0]!.toUpperCase() + out.slice(1)
  }
  it.each([
    ['next to a first name', (i: number) => 'Иван ' + surname(i) + 'ов, '],
    ['in a "фамилия:" field', (i: number) => 'фамилия: ' + surname(i) + '\n']
  ])('hostile text, thousands of different surnames %s (150 KB): fast and none leaks', (_name, line) => {
    let text = ''
    let bytes = 0
    let i = 0
    for (; bytes < 150 * 1024; i++) {
      const piece = line(i)
      text += piece
      bytes += Buffer.byteLength(piece)
    }
    const cacheBefore = nameBaseCacheSize()
    const started = Date.now()
    const masked = mask(text).text
    expect(Date.now() - started).toBeLessThan(5000)
    expect(i).toBeGreaterThan(6000)
    expect([surname(0), surname(1234), surname(i - 1)].filter(secret => masked.includes(secret))).toEqual([])
    // The process-wide cache keeps forms of dictionary names only (some generated surnames are such forms: "Нина"),
    // not every word of a "ФИО:" field: surnames of every portal do not pile up in it.
    expect(nameBaseCacheSize() - cacheBefore).toBeLessThan(500)
  })

  it('the vault finds accepted words by stem: every form, in the order they were accepted, and only real forms', () => {
    const vault = new Vault()
    expect(vault.formsOf('Гульнаре')).toEqual([])
    for (const word of ['Гульнара', 'Абдрахманова', 'Гульнар', 'Ким', 'ким']) vault.learn(word, word.toLowerCase())
    expect(vault.formsOf('Гульнарой')).toEqual(['Гульнара'])
    expect(vault.formsOf('Гульнару')).toEqual(['Гульнара', 'Гульнар'])
    expect(vault.formsOf('Абдрахмановыми')).toEqual(['Абдрахманова'])
    expect(vault.formsOf('Кимом')).toEqual(['Ким'])
    expect(vault.formsOf('ким')).toEqual(['Ким', 'ким'])
    expect([vault.formsOf('кима'), vault.formsOf('Гульна'), vault.formsOf('Гульнарище'), vault.formsOf('Петрова')]).toEqual([['Ким'], [], [], []])
  })

  // Thousands of people with a SHARED surname or patronymic (review of toolsai#823): the candidates for one person
  // were all the namesakes — quadratic time. The indexes of the word set and of a word with a cap — linear.
  it.each([
    ['with a shared surname', (i: number) => 'Иван ' + surname(i) + 'ович Петров, ', 'Петров'],
    ['with a shared patronymic', (i: number) => surname(i) + 'ар Сергеевич, ', 'Сергеевич']
  ])('hostile text, thousands of people %s (200 KB): fast and none leaks', (_name, line, shared) => {
    let text = ''
    let bytes = 0
    let i = 0
    for (; bytes < 200 * 1024; i++) {
      const piece = line(i)
      text += piece
      bytes += Buffer.byteLength(piece)
    }
    const started = Date.now()
    const masked = mask(text).text
    expect(Date.now() - started).toBeLessThan(2000)
    expect([shared, surname(0), surname(i - 1)].filter(secret => masked.includes(secret))).toEqual([])
  })

  it('a form with a three-letter ending is hidden too; a form shared by two accepted words gives both, in order', () => {
    for (const [text, form] of [['Иван Петров звонил. Встреча с Петровыми завтра.', 'Петровыми'], ['Иван Донской звонил. Встреча с Донскими завтра.', 'Донскими'],
      ['Сергей Павловский звонил. Передайте Павловскому.', 'Павловскому']] as const) {
      expect(mask(text).text).not.toContain(form)
    }
    const vault = new Vault()
    vault.learn('Валерий', 'валерий')
    vault.learn('Валерия', 'валерия')
    vault.learn('Петров', 'петров')
    const reversed = new Vault()
    reversed.learn('Валерия', 'валерия')
    reversed.learn('Валерий', 'валерий')
    expect([vault.formsOf('Валерию'), reversed.formsOf('Валерию'), vault.formsOf('Валерием'), vault.formsOf('Петровыми'), vault.formsOf('Петр')])
      .toEqual([['Валерий', 'Валерия'], ['Валерия', 'Валерий'], ['Валерий'], ['Петров'], []])
  })

  it('words of a name across a line break are two people, the line break stays', () => {
    const split = mask('Ольга \nСмирнова')
    expect([split.text, Object.keys(split.map).length]).toEqual(['Пользовательница-1 \nПользовательница-2', 2])
  })

  it('more than 64 namesakes: a single surname is not merged into a full name, it gets a tag of its own', () => {
    // Men "Смирнов" do not fit a woman: without the cap the single surname would go to the only woman.
    const fill = (vault: Vault, men: number): string => {
      const first = vault.person('ольга смирнова', 'Ольга Смирнова', true, ['смирнова'])
      for (let n = 0; n < men; n++) vault.person('имя' + n + ' смирнова', 'Имя Смирнова', false, ['смирнова'])
      return first
    }
    const few = new Vault()
    const fewFirst = fill(few, 63)
    expect(few.person('смирнова', 'Смирнова', true, ['смирнова'])).toBe(fewFirst)
    const many = new Vault()
    const manyFirst = fill(many, 64)
    expect(many.person('смирнова', 'Смирнова', true, ['смирнова'])).not.toBe(manyFirst)
    // Two fit — no guessing: a tag of its own.
    const two = new Vault()
    const olga = two.person('ольга смирнова', 'Ольга Смирнова', true, ['смирнова'])
    const anna = two.person('анна смирнова', 'Анна Смирнова', true, ['смирнова'])
    expect([olga, anna]).not.toContain(two.person('смирнова', 'Смирнова', true, ['смирнова']))
  })

  it('the surname index of the vault learns the surnames a person gains when the tags are merged', () => {
    const vault = new Vault()
    const tag = vault.person('смирнова', 'Смирнова', true, ['смирнова'])
    expect(vault.person('ольга смирнова ринатовна', 'Ольга Смирнова Ринатовна', true, ['смирнова', 'ринатовна'])).toBe(tag)
    // Found by the patronymic that came only with the merge.
    expect(vault.person('ринатовна', 'Ринатовна', true, ['ринатовна'])).toBe(tag)
    expect(vault.person('петрова', 'Петрова', true, ['петрова'])).not.toBe(tag)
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
