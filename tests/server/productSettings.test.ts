import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkProductModel, changeProductSettings, getProductSettings, resolveAudioModel, resolveTextModel } from '../../server/utils/productSettings'
import { providerBaseUrl } from '../../server/utils/productProvider'
import { mediaProviderUrl } from '../../server/utils/productMedia'
import { removePortal, saveInstall, productSettingsKey, type KeyValue } from '../../server/utils/tokenStore'

const data = new Map<string, unknown>()
const kv: KeyValue = {
  getItem: async key => data.get(key) ?? null,
  setItem: async (key, value) => void data.set(key, value),
  removeItem: async key => void data.delete(key)
}

const secret = 'test-provider-key'

beforeEach(async () => {
  data.clear()
  vi.stubEnv('B24_TOKEN_ENC_KEY', 'a'.repeat(64))
  for (const memberId of ['one', 'two']) {
    await saveInstall(kv, { memberId, domain: `${memberId}.bitrix24.ru`, accessToken: 'AT', refreshToken: 'RT', expiresIn: 3600, applicationToken: 'app' })
  }
})

afterEach(() => vi.unstubAllEnvs())

async function configure() {
  const connections = await changeProductSettings(kv, 'one', { action: 'saveConnection', name: 'DeepSeek', provider: 'deepseek', key: secret })
  const connection = connections.connections[0]!
  const settings = await changeProductSettings(kv, 'one', { action: 'saveModel', name: 'Chat', model: 'deepseek-chat', connectionId: connection.id })
  return { connection, model: settings.models[0]! }
}

describe('tenant product settings', () => {
  it('supports explicit transcription-only mode per tenant without acoustic settings', async () => {
    expect((await getProductSettings(kv, 'one')).emotionMode).toBe('text')
    expect((await changeProductSettings(kv, 'one', { action: 'setEmotionMode', mode: 'off' })).emotionMode).toBe('off')
    expect((await getProductSettings(kv, 'two')).emotionMode).toBe('text')
    await expect(changeProductSettings(kv, 'one', { action: 'setEmotionMode', mode: 'ser' })).rejects.toMatchObject({ status: 409 })
    expect((await getProductSettings(kv, 'one')).emotionMode).toBe('off')
    expect((await changeProductSettings(kv, 'one', { action: 'setEmotionMode', mode: 'text' })).emotionMode).toBe('text')
  })

  it('persists encrypted keys and isolates tenants', async () => {
    const { connection, model } = await configure()
    const own = await getProductSettings(kv, 'one')
    expect(own.defaultTextModelId).toBe(model.id)
    expect(connection.hasKey).toBe(true)
    expect(JSON.stringify(own)).not.toContain(secret)
    expect(JSON.stringify(data.get(productSettingsKey('one')))).not.toContain(secret)
    expect((await getProductSettings(kv, 'two')).connections).toEqual([])
    await expect(changeProductSettings(kv, 'two', { action: 'setDefaultModel', id: model.id })).rejects.toMatchObject({ status: 404 })
    await expect(changeProductSettings(kv, 'one', { action: 'deleteConnection', id: connection.id })).rejects.toMatchObject({ status: 409 })
  })

  it('requires a new key before changing provider', async () => {
    const { connection } = await configure()
    await expect(changeProductSettings(kv, 'one', { action: 'saveConnection', id: connection.id, name: 'OpenAI', provider: 'openai' })).rejects.toMatchObject({ status: 400 })
    expect((await getProductSettings(kv, 'one')).connections[0]?.provider).toBe('deepseek')
  })

  it.each(['deepseek', 'openai', 'custom'] as const)('allows a configured local API address for %s', async (provider) => {
    const baseUrl = 'http://local-model:8000/v1'
    vi.stubEnv('AICONNECT_PROVIDER_URLS', baseUrl)
    const settings = await changeProductSettings(kv, 'one', { action: 'saveConnection', provider, name: 'Local', baseUrl, key: secret })
    const connection = settings.connections[0]!
    expect(connection).toMatchObject({ baseUrl, hasBaseUrl: true })
    const withModel = await changeProductSettings(kv, 'one', { action: 'saveModel', name: 'Local model', model: 'local', connectionId: connection.id })
    expect(await resolveTextModel(kv, 'one')).toMatchObject({ baseUrl, provider: 'custom', key: secret })
    const send = vi.fn(async () => Response.json({ choices: [{ message: { content: 'OK' } }] })) as unknown as typeof fetch
    expect((await checkProductModel(kv, 'one', { id: withModel.models[0]!.id }, send)).test.ok).toBe(true)
    expect(send).toHaveBeenCalledWith(baseUrl + '/chat/completions', expect.objectContaining({ body: expect.stringContaining('"max_tokens"') }))
    expect(JSON.stringify(data.get(productSettingsKey('one')))).not.toContain(baseUrl)
  })

  it('sends the selected model to the approved endpoint and stores its test outcome', async () => {
    const { model } = await configure()
    const send = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: 'AI Connect OK' } }] }))) as unknown as typeof fetch
    const result = await checkProductModel(kv, 'one', { id: model.id }, send)
    expect(send).toHaveBeenCalledWith('https://api.deepseek.com/v1/chat/completions', expect.objectContaining({
      redirect: 'error',
      headers: expect.objectContaining({ Authorization: `Bearer ${secret}` }),
      body: expect.stringContaining('"thinking":{"type":"disabled"}')
    }))
    expect(result.test).toMatchObject({ ok: true, message: 'AI Connect OK' })
    expect((await getProductSettings(kv, 'one')).models[0]?.test?.ok).toBe(true)
  })

  it('deletes settings with the installation', async () => {
    await configure()
    await removePortal(kv, 'one')
    expect(data.has(productSettingsKey('one'))).toBe(false)
    await expect(getProductSettings(kv, 'one')).rejects.toMatchObject({ status: 409 })
  })

  it('keeps file extraction as a separate diagnostic connection and does not persist the file contents', async () => {
    vi.stubEnv('AICONNECT_STAND_EXTRACT_URL', 'https://operator.example.test/v1')
    vi.stubEnv('AICONNECT_PROVIDER_URLS', 'https://extract.example.test/secret/v1')
    const { model } = await configure()
    const connected = await changeProductSettings(kv, 'one', { action: 'saveConnection', name: 'Files', provider: 'standExtract', baseUrl: 'https://extract.example.test/secret/v1', key: 'test-extract-key' })
    const settings = await changeProductSettings(kv, 'one', { action: 'saveModel', name: 'File extract', model: 'file-extract', connectionId: connected.connections[1]!.id })
    const fileModel = settings.models.find(item => item.category === 'file')!
    expect(settings.defaultTextModelId).toBe(model.id)
    expect(settings.defaultAudioModelId).toBeNull()
    expect(JSON.stringify(settings)).not.toContain('/secret/v1')
    expect(JSON.stringify(data.get(productSettingsKey('one')))).not.toContain('/secret/v1')
    const send = vi.fn(async () => Response.json({ text: 'Synthetic extracted file content' })) as unknown as typeof fetch
    const result = await checkProductModel(kv, 'one', { id: fileModel.id, file: Buffer.from('synthetic file').toString('base64'), extension: 'txt' }, send)
    expect(send).toHaveBeenCalledWith('https://extract.example.test/secret/v1/extract', expect.anything())
    expect(result.test.message).toContain('Synthetic extracted file content')
    expect(JSON.stringify(data.get(productSettingsKey('one')))).not.toContain('Synthetic extracted file content')
    vi.stubEnv('AICONNECT_PROVIDER_URLS', '')
    vi.mocked(send).mockClear()
    expect((await checkProductModel(kv, 'one', { id: fileModel.id, file: Buffer.from('synthetic file').toString('base64'), extension: 'txt' }, send)).test.ok).toBe(false)
    expect(send).not.toHaveBeenCalled()
    await expect(changeProductSettings(kv, 'one', { action: 'setAudioModel', id: fileModel.id })).rejects.toMatchObject({ status: 400 })
  })

  it('uses the tenant endpoint for ASR instead of the operator fallback, and preserves the saved address on rename', async () => {
    const baseUrl = 'https://client-asr.example.test/private/v1'
    vi.stubEnv('AICONNECT_STAND_ASR_URL', 'https://operator.example.test/v1')
    vi.stubEnv('AICONNECT_PROVIDER_URLS', baseUrl)
    await expect(changeProductSettings(kv, 'one', { action: 'saveConnection', name: 'ASR', provider: 'standAsr', key: secret })).rejects.toMatchObject({ status: 400 })
    await expect(changeProductSettings(kv, 'one', { action: 'saveConnection', name: 'ASR', provider: 'standAsr', baseUrl: 'https://unapproved.example.test/v1', key: secret })).rejects.toMatchObject({ status: 400 })
    const connected = await changeProductSettings(kv, 'one', { action: 'saveConnection', name: 'ASR', provider: 'standAsr', baseUrl, key: secret })
    const connection = connected.connections[0]!
    expect(connection).toMatchObject({ baseUrl: 'https://client-asr.example.test/…/v1', hasBaseUrl: true })
    expect(JSON.stringify(data.get(productSettingsKey('one')))).not.toContain(baseUrl)
    await changeProductSettings(kv, 'one', { action: 'saveModel', name: 'ASR', model: 'large-v3-turbo', connectionId: connection.id })
    await changeProductSettings(kv, 'one', { action: 'saveConnection', id: connection.id, name: 'Renamed', provider: 'standAsr' })
    expect(await resolveAudioModel(kv, 'one')).toMatchObject({ baseUrl, key: secret })
    await expect(changeProductSettings(kv, 'one', { action: 'saveConnection', id: connection.id, name: 'ASR', provider: 'standAsr', baseUrl: 'https://operator.example.test/v1' })).rejects.toMatchObject({ status: 400 })
    vi.stubEnv('AICONNECT_PROVIDER_URLS', '')
    await expect(resolveAudioModel(kv, 'one')).rejects.toMatchObject({ status: 400 })
    // Previously installed connections have no encrypted address and use their original operator endpoint.
    const stored = data.get(productSettingsKey('one')) as { connections: { baseUrlEnc?: string }[] }
    delete stored.connections[0]!.baseUrlEnc
    expect(await resolveAudioModel(kv, 'one')).toMatchObject({ baseUrl: 'https://operator.example.test/v1' })
  })

  it('keeps the installation available for retry if settings cleanup fails', async () => {
    await configure()
    const failing: KeyValue = {
      ...kv,
      removeItem: async (key) => {
        if (key === productSettingsKey('one')) throw new Error('storage unavailable')
        await kv.removeItem(key)
      }
    }
    await expect(removePortal(failing, 'one')).rejects.toThrow('storage unavailable')
    expect((await getProductSettings(kv, 'one')).connections).toHaveLength(1)
    await removePortal(kv, 'one')
    expect(data.has(productSettingsKey('one'))).toBe(false)
  })
})

describe('provider targets', () => {
  it('does not split a single legacy media endpoint at commas', () => {
    const endpoint = 'https://example.test/secret,second/v1'
    vi.stubEnv('AICONNECT_STAND_ASR_URL', endpoint)
    vi.stubEnv('AICONNECT_PROVIDER_URLS', '')
    expect(mediaProviderUrl('standAsr', endpoint)).toBe(endpoint)
    expect(() => mediaProviderUrl('standAsr', 'https://example.test/secret')).toThrow()
  })
  it('only allows exact approved HTTPS addresses for custom providers', () => {
    const approved = 'https://api.example.com/v1'
    expect(providerBaseUrl('custom', approved + '/', approved)).toBe(approved)
    expect(() => providerBaseUrl('custom', 'https://api.example.com/v2', approved)).toThrow()
    expect(() => providerBaseUrl('custom', 'http://localhost', '')).toThrow()
    expect(providerBaseUrl('custom', 'http://asr:8000/v1', 'http://asr:8000/v1')).toBe('http://asr:8000/v1')
    expect(() => providerBaseUrl('deepseek', 'https://evil.example', '')).toThrow()
    expect(providerBaseUrl('deepseek', '', '')).toBe('https://api.deepseek.com/v1')
  })
})
