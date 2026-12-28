import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { changeProductSettings, getProductSettings } from '../../server/utils/productSettings'
import { enqueueProductRequest, processTextJob, productJobSummary } from '../../server/utils/productQueue'
import { productSettingsKey, saveInstall, type KeyValue } from '../../server/utils/tokenStore'

const records = new Map<string, unknown>()
const kv: KeyValue = {
  getItem: async key => records.get(key) ?? null,
  setItem: async (key, value) => void records.set(key, value),
  removeItem: async key => void records.delete(key)
}
const base = 'https://ser.example.test/internal/v1'
const model = 'fixture/ser'
const key = 'fixture-ser-secret'
const media = 'https://cdn-ru.bitrix24.ru/private/video'
const asr = 'https://asr.example.test/v1/audio/transcriptions'
const callback = 'https://one.bitrix24.ru/ai/callback'
const errorCallback = 'https://one.bitrix24.ru/ai/error'
const transcript = 'Синтетическая расшифровка.'
const prefix = '[i][color=#828B95]Эмоции: злость[/color][/i]\n'
const sample = {
  emotion: 'anger', score: 0.8, scores: [{ emotion: 'neutral', score: 0.2 }, { emotion: 'anger', score: 0.8 }],
  duration_ms: 30_000, inference_ms: 40, model, revision: 'fixture-v1', uncertain: false
}

async function configureSer() {
  await changeProductSettings(kv, 'one', { action: 'saveSerProvider', baseUrl: base, key, model })
  await changeProductSettings(kv, 'one', { action: 'setEmotionMode', mode: 'ser' })
}

beforeEach(async () => {
  records.clear()
  vi.stubEnv('B24_TOKEN_ENC_KEY', 'a'.repeat(64))
  vi.stubEnv('AICONNECT_SER_ENABLED', '')
  vi.stubEnv('AICONNECT_SER_URLS', base)
  vi.stubEnv('AICONNECT_STAND_ASR_URL', 'https://asr.example.test/v1')
  await saveInstall(kv, { memberId: 'one', domain: 'one.bitrix24.ru', accessToken: 'AT', refreshToken: 'RT', expiresIn: 3600, applicationToken: 'app' })
  const text = await changeProductSettings(kv, 'one', { action: 'saveConnection', provider: 'deepseek', name: 'Text', key: 'fixture-text-secret' })
  await changeProductSettings(kv, 'one', { action: 'saveModel', name: 'Text', model: 'deepseek-flash', connectionId: text.connections[0]!.id })
  const speech = await changeProductSettings(kv, 'one', { action: 'saveConnection', provider: 'standAsr', name: 'ASR', baseUrl: 'https://asr.example.test/v1', key: 'fixture-asr-secret' })
  await changeProductSettings(kv, 'one', { action: 'saveModel', name: 'ASR', model: 'large-v3-turbo', connectionId: speech.connections[1]!.id })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

describe('SER v1 opt-in configuration', () => {
  it('defaults to text, stores independent settings encrypted and refuses activation without operator gate', async () => {
    expect((await getProductSettings(kv, 'one')).ser).toMatchObject({ mode: 'text', available: false, configured: false })
    const saved = await changeProductSettings(kv, 'one', { action: 'saveSerProvider', baseUrl: base, key, model })
    expect(saved.ser).toMatchObject({ mode: 'text', configured: true, assigned: false, model })
    expect(JSON.stringify(saved)).not.toContain(base)
    expect(JSON.stringify(saved)).not.toContain(key)
    expect(JSON.stringify(records.get(productSettingsKey('one')))).not.toContain(base)
    expect(JSON.stringify(records.get(productSettingsKey('one')))).not.toContain(key)
    await expect(changeProductSettings(kv, 'one', { action: 'setEmotionMode', mode: 'ser' })).rejects.toMatchObject({ status: 409 })
    expect((await changeProductSettings(kv, 'one', { action: 'setEmotionMode', mode: 'off' })).ser).toMatchObject({ mode: 'off', available: false })
  })

  it('requires a dedicated exact HTTPS allowlist', async () => {
    vi.stubEnv('AICONNECT_PROVIDER_URLS', 'https://not-ser.example/v1')
    await expect(changeProductSettings(kv, 'one', { action: 'saveSerProvider', baseUrl: 'https://not-ser.example/v1', key, model })).rejects.toMatchObject({ status: 400 })
    vi.stubEnv('AICONNECT_SER_URLS', 'http://ser:8080/v1 https://ser.example.test/other')
    for (const baseUrl of ['http://ser:8080/v1', 'https://ser.example.test/other']) {
      await expect(changeProductSettings(kv, 'one', { action: 'saveSerProvider', baseUrl, key, model })).rejects.toMatchObject({ status: 400 })
    }
  })
})

interface Case {
  name: string
  marker?: unknown
  withoutMarker?: boolean
  invalidMedia?: boolean
  call?: boolean
  duration?: unknown
  response?: unknown
  status?: number
  expectedSer?: number
  labeled?: boolean
  disable?: boolean
  off?: boolean
  removed?: boolean
  replaced?: boolean
  revoke?: boolean
  noSpeech?: boolean
  timeout?: boolean
  size?: number
  retry?: boolean
  nearExpiry?: boolean
  shortBudget?: boolean
  interrupted?: boolean
}

const cases: Case[] = [
  { name: 'exactly 30 s, 30000 ms, unique winner', labeled: true, retry: true },
  { name: '30.001 seconds', duration: 30.001, expectedSer: 0 },
  { name: 'missing duration', duration: null, expectedSer: 0 },
  { name: '10 MiB plus one byte', size: 10 * 1024 * 1024 + 1, expectedSer: 0 },
  { name: 'exactly 10 MiB', size: 10 * 1024 * 1024, labeled: true },
  { name: 'response longer than 30000 ms', response: { ...sample, duration_ms: 30_001 } },
  { name: 'unknown and silence', response: { ...sample, emotion: 'unknown', score: 0, scores: [], uncertain: true } },
  { name: 'uncertain boolean', response: { ...sample, uncertain: true } },
  { name: 'uncertain string', response: { ...sample, uncertain: 'false' } },
  { name: 'higher competing score', response: { ...sample, scores: [{ emotion: 'anger', score: 0.8 }, { emotion: 'neutral', score: 0.9 }] } },
  { name: 'equal maxima', response: { ...sample, scores: [{ emotion: 'anger', score: 0.8 }, { emotion: 'neutral', score: 0.8 }] } },
  { name: 'duplicate class', response: { ...sample, scores: [{ emotion: 'anger', score: 0.8 }, { emotion: 'anger', score: 0.7 }] } },
  { name: 'winner score mismatch', response: { ...sample, score: 0.7 } },
  { name: 'unassigned model returned', response: { ...sample, model: 'other' } },
  { name: '503 busy', status: 503, response: { error: { code: 'busy', message: 'synthetic-private' } } },
  { name: '504 timeout', status: 504, response: { error: { code: 'timeout', message: 'synthetic-private' } } },
  { name: 'network timeout', timeout: true },
  { name: 'four seconds remain, deliver ASR immediately', nearExpiry: true, expectedSer: 0 },
  { name: 'two second SER budget', shortBudget: true, labeled: true },
  { name: 'interrupted before enriched callback is saved', interrupted: true },
  { name: 'malformed result', response: 'not-json-private' },
  { name: 'oversized response', response: { ...sample, padding: 'x'.repeat(65_536) } },
  { name: 'false marker', marker: false, expectedSer: 0 },
  { name: 'explicit off with true marker', off: true, expectedSer: 0 },
  { name: 'string marker', marker: 'true', expectedSer: 0 },
  { name: 'missing marker', withoutMarker: true, expectedSer: 0 },
  { name: 'call with marker', call: true, expectedSer: 0 },
  { name: 'invalid container', invalidMedia: true, expectedSer: 0 },
  { name: 'gate disabled after assignment', disable: true, expectedSer: 0 },
  { name: 'provider removed', removed: true, expectedSer: 0 },
  { name: 'provider replaced without reassignment', replaced: true, expectedSer: 0 },
  { name: 'allowlist revoked', revoke: true, expectedSer: 0 },
  { name: 'ASR no speech', noSpeech: true, expectedSer: 0 }
]

describe('SER v1 queue and native callback format (mocked transport)', () => {
  it.each(cases)('$name', async (test) => {
    vi.stubEnv('AICONNECT_SER_ENABLED', '1')
    await configureSer()
    if (test.disable) vi.stubEnv('AICONNECT_SER_ENABLED', '')
    if (test.off) await changeProductSettings(kv, 'one', { action: 'setEmotionMode', mode: 'off' })
    if (test.removed) await changeProductSettings(kv, 'one', { action: 'deleteSerProvider' })
    if (test.replaced) await changeProductSettings(kv, 'one', { action: 'saveSerProvider', baseUrl: base, key, model })
    if (test.revoke) vi.stubEnv('AICONNECT_SER_URLS', '')

    const time = Date.now()
    const date = vi.spyOn(Date, 'now').mockReturnValue(time)
    const timeouts = vi.spyOn(AbortSignal, 'timeout')
    const save = vi.spyOn(kv, 'setItem')
    const bytes = new Uint8Array(test.size ?? 8)
    if (!test.invalidMedia) bytes.set([0, 0, 0, 8, 0x66, 0x74, 0x79, 0x70])
    const requests: string[] = []
    const callbackBodies: unknown[] = []
    const serRequests: { names: string[], auth: unknown, size: number, mime: string, bytes: Uint8Array }[] = []
    const send = (async (url: string, init: RequestInit) => {
      requests.push(url)
      if (url === media) return new Response(bytes, { headers: { 'Content-Type': 'video/mp4' } })
      if (url === asr) {
        if (test.noSpeech) return Response.json({ error: { code: 'no_speech' } }, { status: 422 })
        if (test.nearExpiry) date.mockReturnValue(time + 116_000)
        if (test.shortBudget) date.mockReturnValue(time + 107_000)
        return Response.json({ text: transcript, segments: [{ text: transcript, start: 0, end: 3 }], duration: test.duration === undefined ? 30 : test.duration })
      }
      if (url === base + '/audio/emotions') {
        const form = init.body as FormData
        const file = form.get('file') as File
        serRequests.push({ names: [...form.keys()], auth: new Headers(init.headers).get('Authorization'), size: file.size, mime: file.type, bytes: new Uint8Array(await file.arrayBuffer()) })
        expect(timeouts).toHaveBeenLastCalledWith(test.shortBudget ? 2000 : 5000)
        if (test.timeout) throw new DOMException('timeout', 'TimeoutError')
        if (test.interrupted) save.mockRejectedValueOnce(new Error('worker interrupted'))
        const payload = test.response ?? sample
        if (typeof payload === 'string') return new Response(payload)
        return Response.json(payload, { status: test.status ?? 200 })
      }
      if (url === callback || url === errorCallback) {
        callbackBodies.push(JSON.parse(String(init.body)))
        return new Response(null, { status: test.retry && callbackBodies.length === 1 ? 503 : 200 })
      }
      throw new Error('Unexpected destination')
    }) as typeof fetch

    await enqueueProductRequest(kv, 'one', JSON.stringify({
      payload_provider: 'audio', prompt: { file: media, fileExtension: '' },
      payload_markers: { type: 'video/mp4', language: 'Русский', ...(test.withoutMarker ? {} : { detectEmotions: test.marker ?? true }) },
      callbackUrl: callback, errorCallbackUrl: errorCallback, ttl: 120
    }), test.call ? 'call' : 'audio')
    if (test.interrupted) {
      await expect(processTextJob(kv, 'one', send)).rejects.toThrow('worker interrupted')
      expect(callbackBodies).toHaveLength(0)
      expect((await productJobSummary(kv, 'one'))[0]).toMatchObject({ state: 'callback', outcome: 'success', emotionStatus: 'fallback' })
    } else {
      await processTextJob(kv, 'one', send)
    }
    if (test.nearExpiry) {
      expect(callbackBodies).toHaveLength(1)
      expect(timeouts).toHaveBeenLastCalledWith(4000)
    }
    await processTextJob(kv, 'one', send, Date.now() + 6000)
    const expectedSer = test.expectedSer ?? 1
    expect(requests.filter(url => url === media)).toHaveLength(1)
    expect(requests.filter(url => url === asr)).toHaveLength(test.invalidMedia ? 0 : 1)
    expect(requests.filter(url => url.includes('/chat/completions'))).toHaveLength(0)
    expect(serRequests).toHaveLength(expectedSer)
    if (expectedSer) {
      const sent = serRequests[0]!
      expect(sent).toMatchObject({ names: ['file'], auth: 'Bearer ' + key, size: bytes.length, mime: 'audio/mp4' })
      expect(Buffer.from(sent.bytes).equals(Buffer.from(bytes))).toBe(true)
    }
    if (test.noSpeech || test.invalidMedia) {
      expect(requests.at(-1)).toBe(errorCallback)
      expect(callbackBodies).toHaveLength(1)
      expect(callbackBodies[0]).toMatchObject({ code: 503, api_request_completed: !test.invalidMedia })
    } else if (test.call) {
      expect(callbackBodies).toHaveLength(1)
      const result = JSON.parse((callbackBodies[0] as { result: string }).result)
      expect(result.transcriptions[0].text).toBe(transcript)
    } else {
      const expected = { result: (test.labeled ? prefix : '') + transcript }
      expect(callbackBodies).toEqual(test.retry ? [expected, expected] : [expected])
      expect((await productJobSummary(kv, 'one'))[0]).toMatchObject({ state: 'delivered', outcome: 'success', modelAttempts: 1 + expectedSer, callbackAttempts: test.retry ? 2 : 1 })
    }
    expect(JSON.stringify(callbackBodies)).not.toContain('synthetic-private')
  })
})
