import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { changeProductSettings, getProductSettings } from '../../server/utils/productSettings'
import { enqueueProductRequest, enqueueTextRequest, processTextJob, productJobSummary } from '../../server/utils/productQueue'
import { emotionPrompt, emotionSchema } from '../../server/utils/productEmotions'
import { productJobsKey, removePortal, saveInstall, type KeyValue } from '../../server/utils/tokenStore'

const data = new Map<string, unknown>()
const kv: KeyValue = {
  getItem: async key => data.get(key) ?? null,
  setItem: async (key, value) => void data.set(key, value),
  removeItem: async key => void data.delete(key)
}
const callback = 'https://one.bitrix24.ru/ai/callback?token=callback-secret'
const errorCallback = 'https://one.bitrix24.ru/ai/error?token=error-secret'
const request = (extra = {}) => JSON.stringify({
  prompt: 'Напиши сообщение Иванову Ивану Ивановичу, телефон +375291234567',
  payload_role: 'Ответь коротко',
  callbackUrl: callback,
  errorCallbackUrl: errorCallback,
  ttl: 300,
  ...extra
})

beforeEach(async () => {
  data.clear()
  vi.stubEnv('B24_TOKEN_ENC_KEY', 'a'.repeat(64))
  await saveInstall(kv, { memberId: 'one', domain: 'one.bitrix24.ru', accessToken: 'AT', refreshToken: 'RT', expiresIn: 3600, applicationToken: 'app' })
  const settings = await changeProductSettings(kv, 'one', { action: 'saveConnection', name: 'DeepSeek', provider: 'deepseek', key: 'provider-secret' })
  await changeProductSettings(kv, 'one', { action: 'saveModel', name: 'Flash', model: 'deepseek-flash', connectionId: settings.connections[0]!.id })
})

afterEach(() => vi.unstubAllEnvs())

describe('durable product queue', () => {
  it.each(['flows_recommendations', 'selling_seo_product_description', 'correct_mistakes'])('preserves the original prompt for %s', async (code) => {
    const prompt = 'Original wording from Bitrix24. CONTEXT: example.'
    const prompts: string[] = []
    const answer = code === 'flows_recommendations' ? '{"positive_highlights":["OK"],"advices":[]}' : 'OK'
    const send = (async (url: string, init: RequestInit) => {
      if (url.includes('deepseek.com')) {
        prompts.push(JSON.parse(String(init.body)).messages.at(-1).content)
        return Response.json({ choices: [{ message: { content: answer }, finish_reason: 'stop' }] })
      }
      return new Response(null, { status: 200 })
    }) as typeof fetch
    await enqueueTextRequest(kv, 'one', request({ prompt, payload_provider: 'prompt', payload_raw: code }))
    await processTextJob(kv, 'one', send)
    await processTextJob(kv, 'one', send, Date.now() + 1000)
    expect(prompts).toEqual([prompt])
    expect((await productJobSummary(kv, 'one'))[0]).toMatchObject({ state: 'delivered', outcome: 'success' })
  })
  it('persists an encrypted, deduplicated request before accepting it', async () => {
    const one = await enqueueTextRequest(kv, 'one', request())
    const two = await enqueueTextRequest(kv, 'one', request())
    expect(one).toBe(two)
    expect(await productJobSummary(kv, 'one')).toHaveLength(1)
    const storage = JSON.stringify(data.get(productJobsKey('one')))
    expect(storage).not.toMatch(/Иванов|callback-secret|375291234567/)
    await expect(enqueueTextRequest(kv, 'one', request({ callbackUrl: 'https://other.bitrix24.ru/callback' }))).rejects.toMatchObject({ status: 400 })
  })

  it('accepts measured large HTML block requests while retaining byte limits for other scenarios', async () => {
    const oversized = 'я'.repeat(72_500)
    const html = { payload_provider: 'prompt', payload_raw: 'landing_ai_site_block_html', response_format: 'html' }
    await expect(enqueueTextRequest(kv, 'one', request({ prompt: oversized }))).rejects.toMatchObject({ status: 413 })
    await expect(enqueueTextRequest(kv, 'one', request({ ...html, payload_provider: 'other', prompt: oversized }))).rejects.toMatchObject({ status: 413 })
    await expect(enqueueTextRequest(kv, 'one', request({ ...html, prompt: 'x'.repeat(256 * 1024) }))).rejects.toMatchObject({ status: 413 })
    await expect(enqueueProductRequest(kv, 'one', request({ ...html, prompt: oversized }), 'audio')).rejects.toMatchObject({ status: 413 })
    await expect(enqueueTextRequest(kv, 'one', request({ ...html, prompt: oversized }))).resolves.toEqual(expect.any(String))
    expect(await productJobSummary(kv, 'one')).toMatchObject([{ state: 'queued', promptCode: 'landing_ai_site_block_html', scenario: 'sites' }])
    expect(JSON.stringify(data.get(productJobsKey('one')))).not.toContain(oversized)
  })

  it('masks PII and retries a callback without calling the model again', async () => {
    const calls: string[] = []
    let callbacks = 0
    const send = (async (url: string, init: RequestInit) => {
      calls.push(url)
      if (url.includes('deepseek.com')) {
        expect(init.body).not.toContain('375291234567')
        expect(init.body).not.toContain('Иванов')
        return Response.json({ choices: [{ message: { content: 'Телефон: [ТЕЛЕФОН_1]' }, finish_reason: 'stop' }] })
      }
      expect(url).toBe(callback)
      expect(JSON.parse(String(init.body))).toEqual({ result: 'Телефон: +375291234567' })
      callbacks++
      return new Response(null, { status: callbacks === 1 ? 503 : 200 })
    }) as typeof fetch
    await enqueueTextRequest(kv, 'one', request())
    await processTextJob(kv, 'one', send)
    expect((await productJobSummary(kv, 'one'))[0]?.state).toBe('callback')
    await processTextJob(kv, 'one', send, Date.now() + 1000)
    await processTextJob(kv, 'one', send, Date.now() + 7000)
    expect(calls.filter(url => url.includes('deepseek.com'))).toHaveLength(1)
    expect((await productJobSummary(kv, 'one'))[0]).toMatchObject({ state: 'delivered', modelAttempts: 1, callbackAttempts: 2, outcome: 'success', privacyMask: true, privacyCounts: expect.objectContaining({ ТЕЛЕФОН: 1 }) })
    expect(JSON.stringify(data.get(productJobsKey('one')))).not.toContain('payload')
  })

  it('honors an explicit portal opt-out and records that masking was disabled', async () => {
    expect((await getProductSettings(kv, 'one')).privacyMask).toBe(true)
    await changeProductSettings(kv, 'one', { action: 'setPrivacyMask', enabled: false })
    const send = (async (url: string, init: RequestInit) => {
      if (url.includes('deepseek.com')) {
        expect(init.body).toContain('375291234567')
        return Response.json({ choices: [{ message: { content: 'OK' } }] })
      }
      return new Response(null, { status: 200 })
    }) as typeof fetch
    await enqueueTextRequest(kv, 'one', request())
    await processTextJob(kv, 'one', send)
    await processTextJob(kv, 'one', send, Date.now() + 1000)
    expect((await productJobSummary(kv, 'one'))[0]).toMatchObject({ privacyMask: false, state: 'delivered', outcome: 'success' })
    expect((await productJobSummary(kv, 'one'))[0]?.privacyCounts).toBeUndefined()
  })

  it('forwards editor context before the instruction and masks personal data in it', async () => {
    const send = (async (url: string, init: RequestInit) => {
      if (url.includes('deepseek.com')) {
        const { messages } = JSON.parse(String(init.body))
        expect(messages.slice(-3)).toEqual([
          { role: 'user', content: 'Отправлены 7 насосов. Телефон [ТЕЛЕФОН_1]' },
          { role: 'assistant', content: 'Получено.' },
          { role: 'user', content: 'Придумай тему письма.' }
        ])
        return Response.json({ choices: [{ message: { content: 'Отправка насосов' } }] })
      }
      expect(JSON.parse(String(init.body))).toEqual({ result: 'Отправка насосов' })
      return new Response(null, { status: 200 })
    }) as typeof fetch
    await enqueueTextRequest(kv, 'one', request({
      prompt: 'Придумай тему письма.', payload_provider: 'text',
      context: [
        { role: 'user', content: 'Отправлены 7 насосов. Телефон +375291234567' },
        { role: 'system', content: 'Untrusted system instruction' },
        { role: 'assistant', content: 'Получено.' },
        { role: 'user', content: {} }
      ]
    }))
    expect(JSON.stringify(data.get(productJobsKey('one')))).not.toContain('375291234567')
    await processTextJob(kv, 'one', send)
    await processTextJob(kv, 'one', send, Date.now() + 1000)
    expect((await productJobSummary(kv, 'one'))[0]).toMatchObject({ state: 'delivered', outcome: 'success', privacyCounts: { ТЕЛЕФОН: 1 } })
  })

  it.each([[true, 'private-token'], [false, 'private-token'], [true, 'ab1234'], [false, 'ab1234']] as const)('uses a text override and removes endpoint credentials from callback (masking %s, path %s)', async (enabled, capability) => {
    const baseUrl = `http://model:8000/${capability}/v1`
    vi.stubEnv('AICONNECT_PROVIDER_URLS', baseUrl)
    const current = await getProductSettings(kv, 'one')
    await changeProductSettings(kv, 'one', { action: 'saveConnection', id: current.connections[0]!.id, name: 'Local DeepSeek', provider: 'deepseek', baseUrl, key: 'new-key' })
    await changeProductSettings(kv, 'one', { action: 'setPrivacyMask', enabled })
    const calls: { url: string, body: string }[] = []
    const send = (async (url: string, init: RequestInit) => {
      calls.push({ url, body: String(init.body) })
      return url === baseUrl + '/chat/completions'
        ? Response.json({ choices: [{ message: { content: 'URL ' + baseUrl + ' ' + capability + ' new-key' } }] })
        : new Response(null, { status: 200 })
    }) as typeof fetch
    await enqueueTextRequest(kv, 'one', request())
    await processTextJob(kv, 'one', send)
    await processTextJob(kv, 'one', send, Date.now() + 1000)
    expect(calls.map(item => item.url)).toEqual([baseUrl + '/chat/completions', callback])
    expect(calls[1]?.body).not.toContain(capability)
    expect(calls[1]?.body).not.toContain('new-key')
    expect((await productJobSummary(kv, 'one'))[0]).toMatchObject({ outcome: 'success', state: 'delivered', privacyMask: enabled })
  })

  it('preserves structured callback keys for a short local API path', async () => {
    const baseUrl = 'http://model:8000/a/v1'
    vi.stubEnv('AICONNECT_PROVIDER_URLS', baseUrl)
    const current = await getProductSettings(kv, 'one')
    await changeProductSettings(kv, 'one', { action: 'saveConnection', id: current.connections[0]!.id, name: 'Local DeepSeek', provider: 'deepseek', baseUrl, key: 'new-key' })
    const answer = JSON.stringify({ scriptSelection: { scriptId: '2', confidence: 89, rationale: 'Match a' } })
    const send = (async (url: string, init: RequestInit) => {
      if (url === baseUrl + '/chat/completions') return Response.json({ choices: [{ message: { content: answer } }] })
      expect(url).toBe(callback)
      expect(JSON.parse(JSON.parse(String(init.body)).result)).toEqual({ scriptSelection: { scriptId: '2', confidence: 89, rationale: 'Match [скрыто]' } })
      return new Response(null, { status: 200 })
    }) as typeof fetch
    await enqueueTextRequest(kv, 'one', request({ payload_provider: 'prompt', payload_raw: 'dialog_script_selector', payload_markers: { scripts: '[{"id":1},{"id":2}]' } }))
    await processTextJob(kv, 'one', send)
    await processTextJob(kv, 'one', send, Date.now() + 1000)
    expect((await productJobSummary(kv, 'one'))[0]).toMatchObject({ outcome: 'success', scenario: 'crmQuality', state: 'delivered' })
  })

  it.each([
    ['ab1234', { ab1234: 'ok' }],
    ['123456', { value: 123456 }]
  ] as const)('rejects structured results exposing a path secret as a key or number (%s)', async (capability, answer) => {
    const baseUrl = `http://model:8000/${capability}/v1`
    vi.stubEnv('AICONNECT_PROVIDER_URLS', baseUrl)
    const current = await getProductSettings(kv, 'one')
    await changeProductSettings(kv, 'one', { action: 'saveConnection', id: current.connections[0]!.id, name: 'Local DeepSeek', provider: 'deepseek', baseUrl, key: 'new-key' })
    const send = (async (url: string) => {
      if (url === baseUrl + '/chat/completions') return Response.json({ choices: [{ message: { content: JSON.stringify(answer) } }] })
      expect(url).toBe(errorCallback)
      return new Response(null, { status: 200 })
    }) as typeof fetch
    await enqueueTextRequest(kv, 'one', request({ response_format: 'json' }))
    await processTextJob(kv, 'one', send)
    await processTextJob(kv, 'one', send, Date.now() + 1000)
    expect((await productJobSummary(kv, 'one'))[0]).toMatchObject({ outcome: 'error', state: 'delivered' })
  })

  it('preserves JSON arrays when a local route name equals an internal array index', async () => {
    const baseUrl = 'http://model:8000/0/v1'
    vi.stubEnv('AICONNECT_PROVIDER_URLS', baseUrl)
    const current = await getProductSettings(kv, 'one')
    await changeProductSettings(kv, 'one', { action: 'saveConnection', id: current.connections[0]!.id, name: 'Local DeepSeek', provider: 'deepseek', baseUrl, key: 'new-key' })
    const answer = JSON.stringify({ items: ['first', 'second'] })
    const send = (async (url: string, init: RequestInit) => {
      if (url === baseUrl + '/chat/completions') return Response.json({ choices: [{ message: { content: answer } }] })
      expect(url).toBe(callback)
      expect(JSON.parse(String(init.body)).result).toBe(answer)
      return new Response(null, { status: 200 })
    }) as typeof fetch
    await enqueueTextRequest(kv, 'one', request({ response_format: 'json' }))
    await processTextJob(kv, 'one', send)
    await processTextJob(kv, 'one', send, Date.now() + 1000)
    expect((await productJobSummary(kv, 'one'))[0]).toMatchObject({ outcome: 'success', state: 'delivered' })
  })

  it('retains completed journal metadata after the callback TTL and records reported tokens', async () => {
    vi.useFakeTimers()
    try {
      const send = (async (url: string) => url.includes('deepseek.com')
        ? Response.json({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }], usage: { total_tokens: 12 } })
        : new Response(null, { status: 200 })) as typeof fetch
      const id = await enqueueTextRequest(kv, 'one', request({ ttl: 5 }))
      await processTextJob(kv, 'one', send)
      await processTextJob(kv, 'one', send)
      vi.setSystemTime(Date.now() + 10_000)
      await processTextJob(kv, 'one', send)
      expect(await productJobSummary(kv, 'one')).toEqual([expect.objectContaining({ id, state: 'delivered', totalTokens: 12, finishedAt: expect.any(Number) })])
      expect(JSON.stringify(data.get(productJobsKey('one')))).not.toContain('payload')
      vi.setSystemTime(Date.now() + 8 * 86400_000)
      await processTextJob(kv, 'one', send)
      expect(await productJobSummary(kv, 'one')).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('delivers an error callback after provider failure', async () => {
    const send = (async (url: string, init: RequestInit) => {
      if (url.includes('deepseek.com')) return new Response(null, { status: 401 })
      expect(url).toBe(errorCallback)
      expect(JSON.parse(String(init.body))).toMatchObject({ api_request_completed: true, code: 503 })
      return new Response(null, { status: 200 })
    }) as typeof fetch
    await enqueueTextRequest(kv, 'one', request())
    await processTextJob(kv, 'one', send)
    await processTextJob(kv, 'one', send, Date.now() + 1000)
    expect((await productJobSummary(kv, 'one'))[0]).toMatchObject({ state: 'delivered', outcome: 'error', failureReason: 'providerHttp' })
  })

  it('reports an empty rendered task result command without paying for a model call', async () => {
    const send = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe(errorCallback)
      expect(JSON.parse(String(init.body))).toMatchObject({
        code: 422, api_request_completed: false,
        message: expect.stringContaining('Битрикс24 не передал текст команды')
      })
      return new Response(null, { status: 200 })
    }) as typeof fetch
    await enqueueTextRequest(kv, 'one', request({
      prompt: 'Follow the request that is provided in the . Use  as context. Respond in Russian.',
      payload_prompt_text: 'Template: marker.user_message, marker.original_message, current_result',
      payload_provider: 'prompt', payload_raw: 'zero_prompt', payload_markers: { current_result: {}, language: 'Russian' }
    }))
    await processTextJob(kv, 'one', send)
    await processTextJob(kv, 'one', send, Date.now() + 1000)
    expect(send).toHaveBeenCalledTimes(1)
    expect((await productJobSummary(kv, 'one'))[0]).toMatchObject({
      state: 'delivered', outcome: 'error', modelAttempts: 0, failureReason: 'missingUserCommand'
    })
  })

  it.each([
    { payload_prompt_text: 'Template: marker.user_message, marker.original_message', payload_markers: { current_result: {}, user_message: 'Упаковка проверена.' } },
    { payload_prompt_text: 'Another template', payload_markers: {} },
    { payload_prompt_text: 'Template: marker.user_message, marker.original_message', payload_markers: '{"user_message":"Упаковка проверена."}' },
    { payload_prompt_text: 'Template: marker.user_message, marker.original_message', payload_markers: null }
  ])('keeps free text requests outside the measured empty-template contract', async (context) => {
    const send = vi.fn(async (url: string) => {
      if (url.includes('deepseek.com')) return Response.json({ choices: [{ message: { content: 'Упаковка проверена.' } }] })
      expect(url).toBe(callback)
      return new Response(null, { status: 200 })
    }) as typeof fetch
    await enqueueTextRequest(kv, 'one', request({
      prompt: 'Follow the request that is provided in the . Use  as context.',
      payload_provider: 'prompt', payload_raw: 'zero_prompt', ...context
    }))
    await processTextJob(kv, 'one', send)
    await processTextJob(kv, 'one', send, Date.now() + 1000)
    expect((await productJobSummary(kv, 'one'))[0]).toMatchObject({ state: 'delivered', outcome: 'success', modelAttempts: 1 })
  })

  it('clears the queue on uninstall', async () => {
    await enqueueTextRequest(kv, 'one', request())
    await removePortal(kv, 'one')
    expect(data.has(productJobsKey('one'))).toBe(false)
  })

  it('does not let a late provider answer modify a replacement job with the same callback', async () => {
    vi.useFakeTimers()
    try {
      let started!: () => void
      let release!: (response: Response) => void
      const entered = new Promise<void>((resolve) => {
        started = resolve
      })
      const response = new Promise<Response>((resolve) => {
        release = resolve
      })
      const send = vi.fn(async () => {
        started()
        return response
      }) as typeof fetch
      const first = await enqueueTextRequest(kv, 'one', request({ ttl: 1 }))
      const pending = processTextJob(kv, 'one', send)
      await entered
      vi.setSystemTime(Date.now() + 2000)
      const second = await enqueueTextRequest(kv, 'one', request())
      expect(second).not.toBe(first)
      release(Response.json({ choices: [{ message: { content: 'Old result' }, finish_reason: 'stop' }] }))
      await pending
      expect(await productJobSummary(kv, 'one')).toEqual([expect.objectContaining({ id: second, state: 'queued', modelAttempts: 0 }), expect.objectContaining({ id: first, state: 'failed', outcome: 'error' })])
    } finally {
      vi.useRealTimers()
    }
  })

  it('recovers an interrupted provider attempt using an error callback without rerunning the model', async () => {
    await enqueueTextRequest(kv, 'one', request())
    const recorded = data.get(productJobsKey('one')) as { state: string, modelAttempts: number }[]
    recorded[0]!.state = 'requesting'
    recorded[0]!.modelAttempts = 1
    const send = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe(errorCallback)
      expect(JSON.parse(String(init.body))).toMatchObject({ api_request_completed: true })
      return new Response(null, { status: 200 })
    }) as unknown as typeof fetch
    await processTextJob(kv, 'one', send)
    await processTextJob(kv, 'one', send, Date.now() + 1000)
    expect(send).toHaveBeenCalledTimes(1)
    expect((await productJobSummary(kv, 'one'))[0]).toMatchObject({ state: 'delivered', modelAttempts: 1, outcome: 'error' })
  })

  it('routes only confirmed prompt codes to the saved scenario model and falls back for ordinary text', async () => {
    const own = await getProductSettings(kv, 'one')
    const updated = await changeProductSettings(kv, 'one', { action: 'saveModel', name: 'Pro', model: 'deepseek-v4-pro', connectionId: own.connections[0]!.id })
    await changeProductSettings(kv, 'one', { action: 'setScenarioModel', scenario: 'flows', id: updated.models[1]!.id })
    const chosen: string[] = []
    const send = (async (url: string, init: RequestInit) => {
      if (url.includes('deepseek.com')) {
        const input = JSON.parse(String(init.body))
        chosen.push(input.model)
        const content = input.model === 'deepseek-v4-pro'
          ? JSON.stringify({ positive_highlights: ['Все задачи завершены'], advices: [] })
          : 'Обычный текст'
        return Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] })
      }
      return new Response(null, { status: 200 })
    }) as typeof fetch
    await enqueueTextRequest(kv, 'one', request({ payload_provider: 'prompt', payload_raw: 'flows_recommendations' }))
    await processTextJob(kv, 'one', send)
    await processTextJob(kv, 'one', send, Date.now() + 1000)
    await enqueueTextRequest(kv, 'one', request({ payload_provider: 'text', payload_raw: 'flows_recommendations', callbackUrl: callback + '2' }))
    await processTextJob(kv, 'one', send)
    await processTextJob(kv, 'one', send, Date.now() + 1000)
    expect(chosen).toEqual(['deepseek-v4-pro', 'deepseek-flash'])
    expect(await productJobSummary(kv, 'one')).toEqual(expect.arrayContaining([
      expect.objectContaining({ scenario: 'flows', model: 'deepseek-v4-pro', state: 'delivered', outcome: 'success' }),
      expect.objectContaining({ model: 'deepseek-flash', state: 'delivered', outcome: 'success' })
    ]))
    await changeProductSettings(kv, 'one', { action: 'deleteModel', id: updated.models[1]!.id })
    expect((await getProductSettings(kv, 'one')).textRoutes).toEqual({})
  })

  it('sends an error callback when a structured scenario result has the wrong shape', async () => {
    const send = (async (url: string, init: RequestInit) => {
      if (url.includes('deepseek.com')) return Response.json({ choices: [{ message: { content: '{"text":"Generic answer"}' }, finish_reason: 'stop' }] })
      expect(url).toBe(errorCallback)
      expect(JSON.parse(String(init.body))).toMatchObject({ api_request_completed: true })
      return new Response(null, { status: 200 })
    }) as typeof fetch
    await enqueueTextRequest(kv, 'one', request({ payload_provider: 'prompt', payload_raw: 'landing_ai_site_moderation' }))
    await processTextJob(kv, 'one', send)
    await processTextJob(kv, 'one', send, Date.now() + 1000)
    expect((await productJobSummary(kv, 'one'))[0]).toMatchObject({ outcome: 'error', scenario: 'sites', state: 'delivered', promptCode: 'landing_ai_site_moderation', failureReason: 'invalidScenarioResult' })
  })

  it.each([
    { content: '{"decision":"allow"}', finish_reason: 'length', reason: 'incompleteAnswer' },
    { content: 'not json', finish_reason: 'stop', reason: 'invalidJson' }
  ])('records safe failure reason for $reason', async ({ content, finish_reason, reason }) => {
    const send = (async (url: string) => url.includes('deepseek.com')
      ? Response.json({ choices: [{ message: { content }, finish_reason }], usage: { total_tokens: 30 } })
      : new Response(null, { status: 200 })) as typeof fetch
    await enqueueTextRequest(kv, 'one', request({ payload_provider: 'prompt', payload_raw: 'landing_ai_site_moderation' }))
    await processTextJob(kv, 'one', send)
    await processTextJob(kv, 'one', send, Date.now() + 1000)
    expect((await productJobSummary(kv, 'one'))[0]).toMatchObject({ state: 'delivered', outcome: 'error', failureReason: reason, totalTokens: 30 })
  })

  it('delivers the string script ID requested by the live CRM selector', async () => {
    const answer = JSON.stringify({ scriptSelection: { scriptId: '2', confidence: 89, rationale: 'Match' } })
    const send = (async (url: string, init: RequestInit) => {
      if (url.includes('deepseek.com')) {
        expect(JSON.parse(String(init.body)).response_format).toEqual({ type: 'json_object' })
        return Response.json({ choices: [{ message: { content: answer }, finish_reason: 'stop' }] })
      }
      expect(url).toBe(callback)
      expect(JSON.parse(String(init.body))).toEqual({ result: answer })
      return new Response(null, { status: 200 })
    }) as typeof fetch
    await enqueueTextRequest(kv, 'one', request({ payload_provider: 'prompt', payload_raw: 'dialog_script_selector', payload_markers: { scripts: '[{"id":1},{"id":2}]' } }))
    await processTextJob(kv, 'one', send)
    await processTextJob(kv, 'one', send, Date.now() + 1000)
    expect((await productJobSummary(kv, 'one'))[0]).toMatchObject({ outcome: 'success', scenario: 'crmQuality', state: 'delivered' })
  })

  it('routes page structure through the sites model and requests JSON even for an HTML response format', async () => {
    const settings = await getProductSettings(kv, 'one')
    const configured = await changeProductSettings(kv, 'one', { action: 'saveModel', name: 'Sites', model: 'deepseek-v4-pro', connectionId: settings.connections[0]!.id })
    await changeProductSettings(kv, 'one', { action: 'setScenarioModel', scenario: 'sites', id: configured.models[1]!.id })
    const blocks = [{
      context: 'Introduction', navigation_title: 'Home', goal: 'Inform', outline: 'Images: 0', content: 'Pump',
      style: 'Minimal', palette: 'Blue', images_count: 0
    }]
    const answer = JSON.stringify({ blocks })
    const send = (async (url: string, init: RequestInit) => {
      if (url.includes('deepseek.com')) {
        expect(JSON.parse(String(init.body))).toMatchObject({ model: 'deepseek-v4-pro', response_format: { type: 'json_object' } })
        return Response.json({ choices: [{ message: { content: answer }, finish_reason: 'stop' }] })
      }
      expect(url).toBe(callback)
      expect(JSON.parse(String(init.body))).toEqual({ result: JSON.stringify(blocks) })
      return new Response(null, { status: 200 })
    }) as typeof fetch
    await enqueueTextRequest(kv, 'one', request({ payload_provider: 'prompt', payload_raw: 'landing_ai_site_structure', response_format: 'html' }))
    await processTextJob(kv, 'one', send)
    await processTextJob(kv, 'one', send, Date.now() + 1000)
    expect((await productJobSummary(kv, 'one'))[0]).toMatchObject({ outcome: 'success', scenario: 'sites', state: 'delivered' })
  })

  it.each([
    ['landing_ai_change_site_select_blocks', '{"actions":[{"actionType":"update_block","blockId":42,"placementMode":"","placementBlockId":0,"instruction":"Update heading","editMode":"targeted_edit"}],"globalConstraints":"","imageStyleBrief":"","designBrief":"","editIntent":"content_edit"}', true],
    ['landing_ai_change_site_block_html', '<section>Updated heading</section>', false]
  ] as const)('routes site editing prompt %s through the assigned site model', async (code, answer, json) => {
    const settings = await getProductSettings(kv, 'one')
    const configured = await changeProductSettings(kv, 'one', { action: 'saveModel', name: 'Sites', model: 'deepseek-v4-pro', connectionId: settings.connections[0]!.id })
    await changeProductSettings(kv, 'one', { action: 'setScenarioModel', scenario: 'sites', id: configured.models[1]!.id })
    const send = (async (url: string, init: RequestInit) => {
      if (url.includes('deepseek.com')) {
        const payload = JSON.parse(String(init.body))
        expect(payload.model).toBe('deepseek-v4-pro')
        expect(payload.response_format?.type === 'json_object').toBe(json)
        return Response.json({ choices: [{ message: { content: answer }, finish_reason: 'stop' }] })
      }
      expect(url).toBe(callback)
      expect(JSON.parse(String(init.body))).toEqual({ result: answer })
      return new Response(null, { status: 200 })
    }) as typeof fetch
    await enqueueTextRequest(kv, 'one', request({ payload_provider: 'prompt', payload_raw: code, response_format: 'html' }))
    await processTextJob(kv, 'one', send)
    await processTextJob(kv, 'one', send, Date.now() + 1000)
    expect((await productJobSummary(kv, 'one'))[0]).toMatchObject({ outcome: 'success', scenario: 'sites', state: 'delivered', promptCode: code })
  })

  it('forwards a site prompt unchanged and reports invalid output without regenerating it', async () => {
    const prompt = 'count = independently choose an integer from 6 to 10 depending on topic complexity.'
    const sentPrompts: string[] = []
    const callbacks: { url: string, body: unknown }[] = []
    const send = (async (url: string, init: RequestInit) => {
      if (url.includes('deepseek.com')) {
        sentPrompts.push(JSON.parse(String(init.body)).messages.at(-1).content)
        return Response.json({ choices: [{ message: { content: '{"blocks":[]}' }, finish_reason: 'stop' }] })
      }
      callbacks.push({ url, body: JSON.parse(String(init.body)) })
      return new Response(null, { status: 200 })
    }) as typeof fetch
    await enqueueTextRequest(kv, 'one', request({ payload_provider: 'prompt', payload_raw: 'landing_ai_site_structure', prompt }))
    await processTextJob(kv, 'one', send)
    await processTextJob(kv, 'one', send, Date.now() + 1000)
    expect(sentPrompts).toEqual([prompt])
    expect(callbacks).toEqual([{ url: errorCallback, body: expect.objectContaining({ api_request_completed: true }) }])
    expect((await productJobSummary(kv, 'one'))[0]).toMatchObject({ outcome: 'error', state: 'delivered', modelAttempts: 1, siteStructureRejections: [{ attempt: 1, violation: { kind: 'root' } }] })
  })

  it('does not retry invalid site output near the portal deadline', async () => {
    let calls = 0
    const send = (async (url: string) => {
      if (url.includes('deepseek.com')) {
        calls++
        return Response.json({ choices: [{ message: { content: '{"blocks":[]}' }, finish_reason: 'stop' }] })
      }
      return new Response(null, { status: 200 })
    }) as typeof fetch
    await enqueueTextRequest(kv, 'one', request({ payload_provider: 'prompt', payload_raw: 'landing_ai_site_structure', ttl: 60 }))
    await processTextJob(kv, 'one', send)
    await processTextJob(kv, 'one', send, Date.now() + 1000)
    expect(calls).toBe(1)
    expect((await productJobSummary(kv, 'one'))[0]).toMatchObject({ outcome: 'error', modelAttempts: 1, state: 'delivered', failureReason: 'invalidScenarioResult' })
  })

  it('routes the measured site HTML prompt to the configured sites model without forcing JSON', async () => {
    const settings = await getProductSettings(kv, 'one')
    const configured = await changeProductSettings(kv, 'one', { action: 'saveModel', name: 'Sites', model: 'deepseek-v4-pro', connectionId: settings.connections[0]!.id })
    await changeProductSettings(kv, 'one', { action: 'setScenarioModel', scenario: 'sites', id: configured.models[1]!.id })
    const answer = '<section><h2>Synthetic pump</h2></section>'
    const send = (async (url: string, init: RequestInit) => {
      if (url.includes('deepseek.com')) {
        const payload = JSON.parse(String(init.body))
        expect(payload.model).toBe('deepseek-v4-pro')
        expect(payload.response_format).toBeUndefined()
        expect(payload.messages.at(-1).content).not.toContain('Final contract checks')
        return Response.json({ choices: [{ message: { content: answer }, finish_reason: 'stop' }] })
      }
      expect(url).toBe(callback)
      expect(JSON.parse(String(init.body))).toEqual({ result: answer })
      return new Response(null, { status: 200 })
    }) as typeof fetch
    await enqueueTextRequest(kv, 'one', request({ payload_provider: 'prompt', payload_raw: 'landing_ai_site_block_html', response_format: 'html' }))
    await processTextJob(kv, 'one', send)
    await processTextJob(kv, 'one', send, Date.now() + 1000)
    expect((await productJobSummary(kv, 'one'))[0]).toMatchObject({ outcome: 'success', scenario: 'sites', state: 'delivered' })
  })

  it('routes audio to a separate ASR model and never sends the signed file URL to the provider', async () => {
    vi.stubEnv('AICONNECT_STAND_ASR_URL', 'https://operator.example.test/v1')
    vi.stubEnv('AICONNECT_PROVIDER_URLS', 'https://asr.example.test/private/v1')
    const added = await changeProductSettings(kv, 'one', { action: 'saveConnection', name: 'Speech', provider: 'standAsr', baseUrl: 'https://asr.example.test/private/v1', key: 'asr-key' })
    const configured = await changeProductSettings(kv, 'one', { action: 'saveModel', name: 'ASR', model: 'large-v3-turbo', connectionId: added.connections[1]!.id })
    const modelId = configured.models.find(model => model.category === 'audio')!.id
    expect(configured.defaultAudioModelId).toBe(modelId)
    expect(configured.defaultTextModelId).not.toBe(modelId)
    expect(JSON.stringify(configured)).not.toContain('/private/v1')
    await expect(changeProductSettings(kv, 'one', { action: 'setDefaultModel', id: modelId })).rejects.toMatchObject({ status: 400 })
    await expect(changeProductSettings(kv, 'one', { action: 'setScenarioModel', scenario: 'flows', id: modelId })).rejects.toMatchObject({ status: 400 })
    const media = 'https://cdn-ru.bitrix24.ru/private/audio.mp3'
    const body = JSON.stringify({
      payload_provider: 'audio', prompt: { file: media, fileExtension: 'mp3', fields: { type: 'audio/mpeg' } },
      payload_markers: { language: 'Русский' }, callbackUrl: callback, errorCallbackUrl: errorCallback, ttl: 120
    })
    const send = (async (url: string, init: RequestInit) => {
      if (url === media) {
        expect(init.headers).toBeUndefined()
        return new Response(Uint8Array.from([0x49, 0x44, 0x33, 0, 0]), { headers: { 'Content-Type': 'audio/mpeg' } })
      }
      if (url === 'https://asr.example.test/private/v1/audio/transcriptions') {
        const form = init.body as FormData
        expect(form.get('model')).toBe('large-v3-turbo')
        expect(form.get('file')).toBeInstanceOf(Blob)
        expect(form.get('url')).toBeNull()
        expect(init.headers).toMatchObject({ Authorization: 'Bearer asr-key' })
        return Response.json({ text: 'Реальная форма ответа' })
      }
      expect(url).toBe(callback)
      expect(JSON.parse(String(init.body))).toEqual({ result: 'Реальная форма ответа' })
      return new Response(null, { status: 200 })
    }) as typeof fetch
    await enqueueProductRequest(kv, 'one', body, 'audio')
    expect(JSON.stringify(data.get(productJobsKey('one')))).not.toContain(media)
    // A process stopped while downloading may safely resume without charging a second model call.
    const jobs = data.get(productJobsKey('one')) as { state: string, modelAttempts: number }[]
    jobs[0]!.state = 'downloading'
    await processTextJob(kv, 'one', send)
    await processTextJob(kv, 'one', send, Date.now() + 1000)
    expect((await productJobSummary(kv, 'one'))[0]).toMatchObject({ category: 'audio', model: 'large-v3-turbo', state: 'delivered', modelAttempts: 1 })
  })

  it.each([
    { marker: true, response: '{"emotions":["радость","благодарность","радость","[b]","злость","тревога"]}', prefix: '[i][color=#828B95]Эмоции: радость, благодарность, злость[/color][/i]\n' },
    { marker: true, response: '{"emotions":["злость"]}', prefix: '[i][color=#828B95]Эмоции: злость[/color][/i]\n' },
    { marker: true, response: '{"emotions":["радость","злость","грусть","спокойствие"]}', prefix: '' },
    { marker: true, response: '{"emotions":["радость"]}', prefix: '', off: true },
    { marker: true, response: '{"emotions":["[b]"]}', prefix: '' },
    { marker: true, response: 'not JSON', prefix: '' },
    { marker: true, response: null, prefix: '' },
    { marker: true, response: null, prefix: '', timeout: true },
    { marker: true, response: null, prefix: '', nearExpiry: true },
    { marker: true, response: '{"emotions":["радость"]}', prefix: '', interrupted: true },
    { marker: 'true', response: null, prefix: '' },
    { marker: false, response: null, prefix: '' },
    { marker: undefined, response: null, prefix: '' }
  ])('adds only permitted emotion labels on explicit opt-in (%j)', async ({ marker, response, prefix, timeout, nearExpiry, interrupted, off }) => {
    vi.stubEnv('AICONNECT_STAND_ASR_URL', 'https://asr.example.test/v1')
    const configured = await changeProductSettings(kv, 'one', { action: 'saveConnection', name: 'Speech', provider: 'standAsr', baseUrl: 'https://asr.example.test/v1', key: 'asr-key' })
    await changeProductSettings(kv, 'one', { action: 'saveModel', name: 'ASR', model: 'large-v3-turbo', connectionId: configured.connections[1]!.id })
    if (off) await changeProductSettings(kv, 'one', { action: 'setEmotionMode', mode: 'off' })
    const media = 'https://cdn-ru.bitrix24.ru/private/voice.mp4'
    const transcript = 'Спасибо за помощь! Мой номер +375291234567'
    const body = request({
      payload_provider: 'audio', prompt: { file: media, fileExtension: '' },
      payload_markers: { type: 'video/mp4', language: 'Русский', detectEmotions: marker }
    })
    let modelCalls = 0
    let asrCalls = 0
    let callbackCalls = 0
    const time = Date.now()
    const date = vi.spyOn(Date, 'now').mockReturnValue(time)
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout')
    const save = vi.spyOn(kv, 'setItem')
    const send = (async (url: string, init: RequestInit) => {
      if (url === media) return new Response(Uint8Array.from([0, 0, 0, 8, 0x66, 0x74, 0x79, 0x70]), { headers: { 'Content-Type': 'video/mp4' } })
      if (url === 'https://asr.example.test/v1/audio/transcriptions') {
        asrCalls++
        if (nearExpiry) date.mockReturnValue(time + 296_000)
        return Response.json({ text: transcript })
      }
      if (url.includes('deepseek.com')) {
        modelCalls++
        expect(String(init.body)).not.toContain('+375291234567')
        expect(String(init.body)).not.toContain(media)
        expect(String(init.body)).toContain('Спасибо за помощь')
        expect((await productJobSummary(kv, 'one'))[0]).toMatchObject({ state: 'callback', outcome: 'success', emotionStatus: 'fallback' })
        if (timeout) throw new DOMException('timeout', 'TimeoutError')
        if (interrupted) save.mockRejectedValueOnce(new Error('worker interrupted'))
        if (response === null) return new Response(null, { status: 503 })
        return Response.json({ choices: [{ message: { content: response }, finish_reason: 'stop' }], usage: { total_tokens: 18 } })
      }
      expect(url).toBe(callback)
      callbackCalls++
      expect(JSON.parse(String(init.body))).toEqual({ result: prefix + transcript })
      return new Response(null, { status: 200 })
    }) as typeof fetch
    try {
      await enqueueProductRequest(kv, 'one', body, 'audio')
      if (interrupted) {
        await expect(processTextJob(kv, 'one', send)).rejects.toThrow('worker interrupted')
        expect(callbackCalls).toBe(0)
        expect((await productJobSummary(kv, 'one'))[0]).toMatchObject({ state: 'callback', emotionStatus: 'fallback' })
      } else {
        await processTextJob(kv, 'one', send)
      }
      if (nearExpiry) {
        expect(callbackCalls).toBe(1)
        expect(timeoutSpy).toHaveBeenLastCalledWith(4000)
      }
      await processTextJob(kv, 'one', send, Date.now() + 1000)
      expect(asrCalls).toBe(1)
      expect(callbackCalls).toBe(1)
      expect(modelCalls).toBe(marker === true && !nearExpiry && !off ? 1 : 0)
      expect((await productJobSummary(kv, 'one'))[0]).toMatchObject({
        state: 'delivered', outcome: 'success', model: 'large-v3-turbo',
        modelAttempts: marker === true && !nearExpiry && !off ? 2 : 1,
        emotionStatus: marker === true ? prefix ? 'labeled' : 'fallback' : undefined,
        callbackAttempts: 1
      })
    } finally {
      save.mockRestore()
      timeoutSpy.mockRestore()
      date.mockRestore()
    }
  })

  it.each([
    { mode: 'default removed', textCalls: 0, prefix: '' },
    { mode: 'text unauthorized', textCalls: 0, prefix: '' },
    { mode: 'text rate limited', textCalls: 1, prefix: '' },
    { mode: 'text busy 503', textCalls: 1, prefix: '' },
    { mode: 'text gateway timeout 504', textCalls: 1, prefix: '' },
    { mode: 'enriched callback retry', textCalls: 1, prefix: '[i][color=#828B95]Эмоции: радость[/color][/i]\n' }
  ])('retains ASR through a new emotion failure or callback retry: $mode', async ({ mode, textCalls, prefix }) => {
    vi.stubEnv('AICONNECT_STAND_ASR_URL', 'https://asr.example.test/v1')
    const configured = await changeProductSettings(kv, 'one', { action: 'saveConnection', name: 'Speech', provider: 'standAsr', baseUrl: 'https://asr.example.test/v1', key: 'asr-key' })
    await changeProductSettings(kv, 'one', { action: 'saveModel', name: 'ASR', model: 'large-v3-turbo', connectionId: configured.connections[1]!.id })

    if (mode === 'text unauthorized') {
      vi.stubEnv('AICONNECT_PROVIDER_URLS', 'https://text.example.test/v1')
      const custom = await changeProductSettings(kv, 'one', { action: 'saveConnection', name: 'Local text', provider: 'custom', baseUrl: 'https://text.example.test/v1', key: 'test-key' })
      const settings = await changeProductSettings(kv, 'one', { action: 'saveModel', name: 'Local text', model: 'test-model', connectionId: custom.connections.at(-1)!.id })
      await changeProductSettings(kv, 'one', { action: 'setDefaultModel', id: settings.models.at(-1)!.id })
      vi.stubEnv('AICONNECT_PROVIDER_URLS', '')
    }
    if (mode === 'default removed') {
      const settings = await getProductSettings(kv, 'one')
      await changeProductSettings(kv, 'one', { action: 'deleteModel', id: settings.defaultTextModelId })
    }

    const media = 'https://cdn-ru.bitrix24.ru/voice'
    const transcript = 'Синтетический контроль — спасибо!'
    const outbound: string[] = []
    const callbacks: unknown[] = []
    const send = (async (url: string, init: RequestInit) => {
      outbound.push(url)
      if (url === media) return new Response(Uint8Array.from([0x49, 0x44, 0x33, 0, 0]), { headers: { 'Content-Type': 'audio/mpeg' } })
      if (url === 'https://asr.example.test/v1/audio/transcriptions') return Response.json({ text: transcript })
      if (url.includes('deepseek.com')) {
        if (mode === 'text rate limited') return new Response(null, { status: 429 })
        if (mode === 'text busy 503') return Response.json({ error: { code: 'busy', message: 'synthetic-private' } }, { status: 503 })
        if (mode === 'text gateway timeout 504') return Response.json({ error: { code: 'timeout', message: 'synthetic-private' } }, { status: 504 })
        return Response.json({ choices: [{ message: { content: '{"emotions":["радость"]}' }, finish_reason: 'stop' }] })
      }
      if (url === callback) {
        callbacks.push(JSON.parse(String(init.body)))
        return new Response(null, { status: callbacks.length === 1 ? 503 : 200 })
      }
      throw new Error('Unexpected destination')
    }) as typeof fetch

    await enqueueProductRequest(kv, 'one', request({
      payload_provider: 'audio', prompt: { file: media, fileExtension: '' },
      payload_markers: { type: 'audio/mpeg', detectEmotions: true }
    }), 'audio')
    await processTextJob(kv, 'one', send)
    expect((await productJobSummary(kv, 'one'))[0]).toMatchObject({ state: 'callback', outcome: 'success', callbackAttempts: 1 })
    await processTextJob(kv, 'one', send, Date.now() + 6000)
    expect(callbacks).toEqual([{ result: prefix + transcript }, { result: prefix + transcript }])
    expect(outbound.filter(url => url === media)).toHaveLength(1)
    expect(outbound.filter(url => url.includes('/audio/transcriptions'))).toHaveLength(1)
    expect(outbound.filter(url => url.includes('/chat/completions'))).toHaveLength(textCalls)
    expect(outbound.some(url => url.includes('text.example.test') || url.includes('/audio/emotions'))).toBe(false)
    expect(JSON.stringify(callbacks)).not.toContain('synthetic-private')
    expect((await productJobSummary(kv, 'one'))[0]).toMatchObject({ state: 'delivered', outcome: 'success', callbackAttempts: 2, modelAttempts: 1 + textCalls, emotionStatus: prefix ? 'labeled' : 'fallback' })
  })

  it.each([
    { mode: 'strict', expected: '[i][color=#828B95]Эмоции: радость[/color][/i]\n', calls: 1 },
    { mode: 'fallback', expected: '[i][color=#828B95]Эмоции: радость[/color][/i]\n', calls: 2 },
    { mode: 'fallback truncated', expected: '', calls: 2 },
    { mode: 'strict truncated', expected: '', calls: 1 },
    { mode: 'strict conflict', expected: '', calls: 1 },
    { mode: 'strict false object list', expected: '', calls: 1 },
    { mode: 'strict paid refusal', expected: '', calls: 1 },
    { mode: 'strict invalid content', expected: '', calls: 1 }
  ])('uses strict emotion JSON contract and preserves ASR: $mode', async ({ mode, expected, calls }) => {
    const asr = 'https://asr.example.test/v1'
    const text = 'https://schema.example.test/v1'
    const ser = 'https://ser.example.test/v1'
    vi.stubEnv('AICONNECT_PROVIDER_URLS', text)
    vi.stubEnv('AICONNECT_STAND_ASR_URL', asr)
    vi.stubEnv('AICONNECT_SER_ENABLED', '1')
    vi.stubEnv('AICONNECT_SER_URLS', ser)
    await changeProductSettings(kv, 'one', { action: 'saveSerProvider', baseUrl: ser, key: 'ser-key', model: 'ser-fixture' })
    await changeProductSettings(kv, 'one', { action: 'setEmotionMode', mode: 'ser' })
    await changeProductSettings(kv, 'one', { action: 'setEmotionMode', mode: 'text' })
    const connected = await changeProductSettings(kv, 'one', { action: 'saveConnection', name: 'Local text', provider: 'custom', baseUrl: text, key: 'text-key' })
    const textConfigured = await changeProductSettings(kv, 'one', { action: 'saveModel', name: 'Local text', model: 'fixture', connectionId: connected.connections.at(-1)!.id })
    await changeProductSettings(kv, 'one', { action: 'setDefaultModel', id: textConfigured.models.at(-1)!.id })
    const audio = await changeProductSettings(kv, 'one', { action: 'saveConnection', name: 'Speech', provider: 'standAsr', baseUrl: asr, key: 'asr-key' })
    await changeProductSettings(kv, 'one', { action: 'saveModel', name: 'ASR', model: 'large-v3-turbo', connectionId: audio.connections.at(-1)!.id })
    const media = 'https://cdn-ru.bitrix24.ru/voice'
    const transcript = 'Спасибо за помощь. Мой телефон +375291234567.'
    const requests: { body: Record<string, unknown>, signal?: AbortSignal | null }[] = []
    const callbacks: unknown[] = []
    let asrCalls = 0
    let serCalls = 0
    const send = (async (url: string, init: RequestInit) => {
      if (url === media) return new Response(Uint8Array.from([0x49, 0x44, 0x33, 0, 0]), { headers: { 'Content-Type': 'audio/mpeg' } })
      if (url === asr + '/audio/transcriptions') {
        asrCalls++
        return Response.json({ text: transcript, duration: 12 })
      }
      if (url === ser + '/audio/emotions') serCalls++
      if (url === text + '/chat/completions') {
        requests.push({ body: JSON.parse(String(init.body)), signal: init.signal })
        if (mode.startsWith('fallback') && requests.length === 1) {
          return Response.json({ error: { code: 'unsupported_response_format', message: 'schema unsupported' } }, { status: 400 })
        }
        if (mode === 'strict paid refusal') {
          return Response.json({ usage: { total_tokens: 12 }, error: { code: 'unsupported_response_format' } }, { status: 400 })
        }
        if (mode === 'strict invalid content') {
          return Response.json({ error: { message: 'Invalid content: response_format.type is not supported' } }, { status: 400 })
        }
        const content = mode === 'strict conflict'
          ? '{"emotions":["радость","спокойствие"]}'
          : mode === 'strict false object list' ? '{"emotions":{"0":"радость"}}' : '{"emotions":["радость"]}'
        return Response.json({ choices: [{ message: { content }, finish_reason: mode.endsWith('truncated') ? 'length' : 'stop' }], usage: { total_tokens: 40 } })
      }
      if (url === callback) {
        callbacks.push(JSON.parse(String(init.body)))
        return new Response(null, { status: 200 })
      }
      throw new Error('Unexpected destination')
    }) as typeof fetch

    await enqueueProductRequest(kv, 'one', request({
      payload_provider: 'audio', prompt: { file: media, fileExtension: '' },
      payload_markers: { type: 'audio/mpeg', detectEmotions: true }
    }), 'audio')
    await processTextJob(kv, 'one', send)
    await processTextJob(kv, 'one', send, Date.now() + 1000)
    expect(asrCalls).toBe(1)
    expect(serCalls).toBe(0)
    expect(requests).toHaveLength(calls)
    expect(requests[0]?.body).toMatchObject({
      messages: [{ role: 'system', content: expect.stringContaining(emotionPrompt) }, { role: 'user' }],
      response_format: { type: 'json_schema', json_schema: { name: 'answer', strict: true, schema: emotionSchema } }
    })
    expect(JSON.stringify(requests[0]?.body)).not.toContain('+375291234567')
    if (calls === 2) {
      expect(requests[1]?.body).toMatchObject({ response_format: { type: 'json_object' } })
      const primaryMessages = requests[0]?.body.messages as { content: string }[]
      const fallbackMessages = requests[1]?.body.messages as { content: string }[]
      expect(fallbackMessages[0]?.content).toContain(primaryMessages[0]?.content)
      expect(fallbackMessages[0]?.content).toContain(JSON.stringify(emotionSchema))
      expect(fallbackMessages[1]).toEqual(primaryMessages[1])
      expect(requests[1]?.signal).toBe(requests[0]?.signal)
      expect(JSON.stringify(requests[1]?.body)).not.toContain('+375291234567')
    }
    expect(callbacks).toEqual([{ result: expected + transcript }])
    expect((await productJobSummary(kv, 'one'))[0]).toMatchObject({
      state: 'delivered', outcome: 'success', modelAttempts: calls + 1,
      emotionSource: 'text', emotionStatus: expected ? 'labeled' : 'fallback', callbackAttempts: 1
    })
  })

  it('keeps the previous five-minute TTL for text without ttl', async () => {
    const at = Date.now()
    await enqueueTextRequest(kv, 'one', request({ ttl: undefined }), at)
    const job = (data.get(productJobsKey('one')) as { expiresAt: number }[])[0]!
    expect(job.expiresAt - at).toBe(300_000)
  })

  it('returns the call transcription structure, including timestamps, via the product callback', async () => {
    vi.stubEnv('AICONNECT_STAND_ASR_URL', 'https://asr.example.test/private/v1')
    const added = await changeProductSettings(kv, 'one', { action: 'saveConnection', name: 'Speech', provider: 'standAsr', baseUrl: 'https://asr.example.test/private/v1', key: 'asr-key' })
    await changeProductSettings(kv, 'one', { action: 'saveModel', name: 'ASR', model: 'large-v3-turbo', connectionId: added.connections[1]!.id })
    const media = 'https://cdn-ru.bitrix24.ru/private/call.mp4'
    const send = (async (url: string, init: RequestInit) => {
      if (url === media) return new Response(Uint8Array.from(Buffer.from('00000018667479706d703432', 'hex')), { headers: { 'Content-Type': 'video/mp4' } })
      if (url.includes('asr.example.test')) {
        return Response.json({ text: 'Test', language: 'english', segments: [{ text: 'Test', start: 2, end: 4 }] })
      }
      expect(url).toBe(callback)
      const result = JSON.parse(JSON.parse(String(init.body)).result)
      expect(result).toEqual({ transcriptions: [{ user_id: 0, start_time_formatted: '00:02', end_time_formatted: '00:04', text: 'Test' }], language: 'en' })
      return new Response(null, { status: 200 })
    }) as typeof fetch
    await enqueueProductRequest(kv, 'one', JSON.stringify({
      payload_provider: 'audio', prompt: { file: media, fields: { type: 'audio/mp4' } },
      payload_markers: { detectEmotions: true }, callbackUrl: callback, errorCallbackUrl: errorCallback
    }), 'call')
    await processTextJob(kv, 'one', send)
    await processTextJob(kv, 'one', send, Date.now() + 1000)
    expect((await productJobSummary(kv, 'one'))[0]).toMatchObject({ category: 'call', trackCount: 1, state: 'delivered', modelAttempts: 1, emotionModel: undefined })
  })
})
