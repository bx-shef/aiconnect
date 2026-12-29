import { randomUUID } from 'node:crypto'
import { PROVIDER_PRESETS, modelCategory, type ConnectionView, type ModelView, type ModelTest, type ProductSettingsView, type ProviderKind, type EmotionMode } from '#shared/productSettings'
import { decryptSecret, encryptSecret } from './secretCrypto'
import { getPortal, productSettingsKey, type KeyValue } from './tokenStore'
import { withKeyLock } from './keyLock'
import { providerBaseUrl, SettingsError, testTextModel } from './productProvider'
import { TEXT_SCENARIOS, type TextScenario, type TextRoutes } from '#shared/productScenarios'
import { mediaProviderUrl, testAudioFile, transcribeAudio } from './productMedia'
import { extractFile, extractSample } from './productExtract'
import { serAvailable, serModelName, serProviderUrl } from './productSer'

interface StoredConnection extends Omit<ConnectionView, 'hasKey' | 'hasBaseUrl'> {
  keyEnc: string
  baseUrlEnc?: string
  revision: number
}

interface StoredModel extends Omit<ModelView, 'category'> {
  revision: number
}

/** One small, tenant-scoped record for P1. Secrets are encrypted before persisting it. */
interface SettingsRecord {
  schemaVersion: 1
  connections: StoredConnection[]
  models: StoredModel[]
  defaultTextModelId: string | null
  defaultAudioModelId?: string | null
  textRoutes?: TextRoutes
  privacyMask?: boolean
  emotionMode?: EmotionMode
  serProvider?: { baseUrlEnc: string, keyEnc: string, model: string, assigned: boolean }
}

async function readSettings(kv: KeyValue, memberId: string): Promise<SettingsRecord> {
  const value = await kv.getItem(productSettingsKey(memberId))
  if (!value) return { schemaVersion: 1, connections: [], models: [], defaultTextModelId: null }
  const record = value as SettingsRecord
  if (record.schemaVersion !== 1 || !Array.isArray(record.connections) || !Array.isArray(record.models)) {
    throw new SettingsError(503, 'Не удалось прочитать сохранённые настройки.')
  }
  return structuredClone(record)
}

function isMedia(provider: ProviderKind): provider is 'standAsr' | 'standExtract' {
  return provider === 'standAsr' || provider === 'standExtract'
}

function resolveConnectionUrl(connection: StoredConnection): string {
  const saved = connection.baseUrlEnc ? decryptSecret(connection.baseUrlEnc) : connection.baseUrl
  return isMedia(connection.provider) ? mediaProviderUrl(connection.provider, saved || undefined) : providerBaseUrl(connection.provider, saved)
}

function connectionView(connection: StoredConnection): ConnectionView {
  const { id, name, provider, keyEnc } = connection
  let address = ''
  try {
    // The path may itself be a credential; never return it in the settings API.
    const url = new URL(resolveConnectionUrl(connection))
    const preset = PROVIDER_PRESETS[provider].baseUrl
    const knownPaths = new Set(['v1', 'v2', 'api', 'models-ai', 'asr', 'extract'])
    address = url.toString().replace(/\/$/, '') === preset
      ? preset
      : url.origin + url.pathname.split('/').filter(Boolean).map(segment => '/' + (knownPaths.has(segment) ? segment : '…')).join('')
  } catch { /* Invalid or unavailable endpoint can be replaced by the administrator. */ }
  return { id, name, provider, baseUrl: address, hasBaseUrl: Boolean(address), hasKey: Boolean(keyEnc) }
}

function view(record: SettingsRecord): ProductSettingsView {
  return {
    connections: record.connections.map(connectionView),
    models: record.models.map(({ id, connectionId, name, model, test }) => ({
      id, connectionId, name, model, test, category: modelCategory(find(record.connections, connectionId, 'Подключение').provider)
    })),
    defaultTextModelId: record.defaultTextModelId,
    defaultAudioModelId: record.defaultAudioModelId ?? null,
    textRoutes: record.textRoutes ?? {},
    privacyMask: record.privacyMask !== false,
    emotionMode: record.emotionMode ?? 'text',
    ser: { mode: record.emotionMode ?? 'text', available: serAvailable(), configured: Boolean(record.serProvider), assigned: record.serProvider?.assigned === true, model: record.serProvider?.model }
  }
}

async function ensureInstalled(kv: KeyValue, memberId: string): Promise<void> {
  if (!await getPortal(kv, memberId)) throw new SettingsError(409, 'Установка портала не подтверждена.')
}

export async function getProductSettings(kv: KeyValue, memberId: string): Promise<ProductSettingsView> {
  await ensureInstalled(kv, memberId)
  return view(await readSettings(kv, memberId))
}

/** Server-side only. Resolve the active default text model to its approved endpoint and key. */
export async function resolveTextModel(kv: KeyValue, memberId: string, scenario?: TextScenario) {
  await ensureInstalled(kv, memberId)
  const record = await readSettings(kv, memberId)
  const selected = scenario ? record.textRoutes?.[scenario] ?? record.defaultTextModelId : record.defaultTextModelId
  const model = record.models.find(item => item.id === selected)
  if (!model) throw new SettingsError(409, 'Выберите текстовую модель в настройках AI Connect.')
  const connection = find(record.connections, model.connectionId, 'Подключение')
  if (modelCategory(connection.provider) !== 'text') throw new SettingsError(409, 'Выберите текстовую модель.')
  const baseUrl = resolveConnectionUrl(connection)
  return {
    id: model.id,
    model: model.model,
    provider: baseUrl === PROVIDER_PRESETS[connection.provider].baseUrl ? connection.provider : 'custom' as const,
    baseUrl,
    privacyMask: record.privacyMask !== false,
    key: decryptSecret(connection.keyEnc)
  }
}

export async function resolveAudioModel(kv: KeyValue, memberId: string) {
  await ensureInstalled(kv, memberId)
  const record = await readSettings(kv, memberId)
  const model = record.models.find(item => item.id === record.defaultAudioModelId)
  if (!model) throw new SettingsError(409, 'Выберите модель распознавания речи.')
  const connection = find(record.connections, model.connectionId, 'Подключение')
  if (connection.provider !== 'standAsr') throw new SettingsError(409, 'Выберите модель распознавания речи.')
  return { model: model.model, baseUrl: resolveConnectionUrl(connection), key: decryptSecret(connection.keyEnc) }
}

export async function emotionMode(kv: KeyValue, memberId: string): Promise<EmotionMode> {
  await ensureInstalled(kv, memberId)
  return (await readSettings(kv, memberId)).emotionMode ?? 'text'
}

export async function resolveSerProvider(kv: KeyValue, memberId: string) {
  await ensureInstalled(kv, memberId)
  const record = await readSettings(kv, memberId)
  if (!serAvailable() || record.emotionMode !== 'ser' || !record.serProvider?.assigned) {
    throw new SettingsError(409, 'Акустический анализ эмоций не назначен.')
  }
  return {
    baseUrl: serProviderUrl(decryptSecret(record.serProvider.baseUrlEnc)),
    key: decryptSecret(record.serProvider.keyEnc),
    model: serModelName(record.serProvider.model)
  }
}

function text(value: unknown, label: string, max: number, optional = false): string {
  if (value === undefined && optional) return ''
  if (typeof value !== 'string' || (!optional && !value.trim()) || value.length > max || Array.from(value).some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) {
    throw new SettingsError(400, `Проверьте поле «${label}».`)
  }
  return value.trim()
}

function find<T extends { id: string }>(items: T[], id: string, label: string): T {
  const item = items.find(item => item.id === id)
  if (!item) throw new SettingsError(404, `${label} не найдено.`)
  return item
}

function bodyOf(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new SettingsError(400, 'Неверные параметры запроса.')
  return raw as Record<string, unknown>
}

function saveConnection(record: SettingsRecord, body: Record<string, unknown>): void {
  const id = text(body.id, 'ID', 80, true)
  const name = text(body.name, 'Название', 100)
  const provider = text(body.provider, 'Провайдер', 30) as ProviderKind
  if (!Object.hasOwn(PROVIDER_PRESETS, provider)) throw new SettingsError(400, 'Неизвестный провайдер.')
  const suppliedUrl = text(body.baseUrl, 'Адрес API', 500, true)
  const key = text(body.key, 'API-ключ', 4096, true)
  const previous = id ? find(record.connections, id, 'Подключение') : null
  if (previous && modelCategory(previous.provider) !== modelCategory(provider) && record.models.some(model => model.connectionId === previous.id)) {
    throw new SettingsError(409, 'Сначала удалите модели этого подключения.')
  }
  if (!previous && record.connections.length >= 30) throw new SettingsError(409, 'Достигнут предел подключений.')
  const sameProvider = previous?.provider === provider
  let baseUrl = sameProvider ? previous.baseUrl : ''
  let baseUrlEnc = sameProvider ? previous.baseUrlEnc : undefined
  if (baseUrl && baseUrl !== PROVIDER_PRESETS[provider].baseUrl) {
    baseUrlEnc = encryptSecret(baseUrl)
    baseUrl = ''
  }
  let endpointChanged = !sameProvider
  if (suppliedUrl || !sameProvider) {
    if (!suppliedUrl && !PROVIDER_PRESETS[provider].baseUrl) throw new SettingsError(400, 'Введите адрес API для этого подключения.')
    const approved = isMedia(provider) ? mediaProviderUrl(provider, suppliedUrl) : providerBaseUrl(provider, suppliedUrl)
    let previousUrl = ''
    if (sameProvider && previous) {
      try {
        previousUrl = resolveConnectionUrl(previous)
      } catch { /* replaced */ }
    }
    endpointChanged ||= approved !== previousUrl
    const preset = PROVIDER_PRESETS[provider].baseUrl
    baseUrl = approved === preset ? approved : ''
    baseUrlEnc = baseUrl ? undefined : encryptSecret(approved)
  }
  if (!key && (!previous?.keyEnc || endpointChanged)) {
    throw new SettingsError(400, 'Введите API-ключ для этого подключения.')
  }
  const connection: StoredConnection = {
    id: previous?.id ?? randomUUID(), name, provider, baseUrl, ...(baseUrlEnc ? { baseUrlEnc } : {}),
    keyEnc: key ? encryptSecret(key) : previous!.keyEnc,
    revision: (previous?.revision ?? 0) + 1
  }
  if (previous) {
    record.connections[record.connections.indexOf(previous)] = connection
    // A new endpoint/key must pass a new check; an earlier result cannot validate it.
    if (key || endpointChanged) {
      for (const model of record.models.filter(model => model.connectionId === previous.id)) delete model.test
    }
  } else record.connections.push(connection)
}

function saveModel(record: SettingsRecord, body: Record<string, unknown>): void {
  const id = text(body.id, 'ID', 80, true)
  const connectionId = text(body.connectionId, 'Подключение', 80)
  const connection = find(record.connections, connectionId, 'Подключение')
  const category = modelCategory(connection.provider)
  const name = text(body.name, 'Название', 100)
  const model = text(body.model, 'Модель', 200)
  if (connection.provider === 'standExtract' && model !== 'file-extract') throw new SettingsError(400, 'Выберите file-extract.')
  const previous = id ? find(record.models, id, 'Модель') : null
  if (previous && modelCategory(find(record.connections, previous.connectionId, 'Подключение').provider) !== category) {
    throw new SettingsError(409, 'Создайте отдельную модель для другой категории.')
  }
  if (!previous && record.models.length >= 100) throw new SettingsError(409, 'Достигнут предел моделей.')
  const updated: StoredModel = { id: previous?.id ?? randomUUID(), connectionId, name, model, revision: (previous?.revision ?? 0) + 1 }
  if (previous?.connectionId === connectionId && previous.model === model) updated.test = previous.test
  if (previous) record.models[record.models.indexOf(previous)] = updated
  else {
    record.models.push(updated)
    if (category === 'text') record.defaultTextModelId ??= updated.id
    else if (category === 'audio') record.defaultAudioModelId ??= updated.id
  }
}

export async function changeProductSettings(kv: KeyValue, memberId: string, raw: unknown): Promise<ProductSettingsView> {
  const body = bodyOf(raw)
  const key = productSettingsKey(memberId)
  let result!: ProductSettingsView
  await withKeyLock(key, async () => {
    await ensureInstalled(kv, memberId)
    const record = await readSettings(kv, memberId)
    switch (body.action) {
      case 'setPrivacyMask':
        if (typeof body.enabled !== 'boolean') throw new SettingsError(400, 'Укажите состояние защиты личных данных.')
        record.privacyMask = body.enabled
        break
      case 'saveSerProvider': {
        const baseUrl = serProviderUrl(text(body.baseUrl, 'Адрес SER API', 500))
        const secret = text(body.key, 'API-ключ SER', 4096)
        const model = serModelName(text(body.model, 'Модель SER', 80))
        if (!/^[\x21-\x7e]+$/.test(secret)) throw new SettingsError(400, 'Проверьте API-ключ SER.')
        record.serProvider = { baseUrlEnc: encryptSecret(baseUrl), keyEnc: encryptSecret(secret), model, assigned: false }
        // A changed endpoint or key requires explicit reassignment; mode is preserved.
        break
      }
      case 'setEmotionMode':
        if (body.mode !== 'off' && body.mode !== 'text' && body.mode !== 'ser') throw new SettingsError(400, 'Укажите режим эмоций.')
        if (body.mode === 'ser' && (!serAvailable() || !record.serProvider)) {
          throw new SettingsError(409, 'Акустический анализ эмоций недоступен.')
        }
        if (body.mode === 'ser' && record.serProvider) {
          serProviderUrl(decryptSecret(record.serProvider.baseUrlEnc))
          record.serProvider.assigned = true
        }
        record.emotionMode = body.mode
        break
      case 'deleteSerProvider':
        delete record.serProvider
        // Removing a selected SER must not silently switch to the text model.
        break
      case 'saveConnection':
        saveConnection(record, body)
        break
      case 'deleteConnection': {
        const connection = find(record.connections, text(body.id, 'ID', 80), 'Подключение')
        if (record.models.some(model => model.connectionId === connection.id)) throw new SettingsError(409, 'Сначала удалите модели этого подключения.')
        record.connections = record.connections.filter(item => item.id !== connection.id)
        break
      }
      case 'saveModel':
        saveModel(record, body)
        break
      case 'deleteModel': {
        const model = find(record.models, text(body.id, 'ID', 80), 'Модель')
        record.models = record.models.filter(item => item.id !== model.id)
        if (record.defaultTextModelId === model.id) record.defaultTextModelId = null
        if (record.defaultAudioModelId === model.id) record.defaultAudioModelId = null
        record.textRoutes = Object.fromEntries(Object.entries(record.textRoutes ?? {}).filter(([, modelId]) => modelId !== model.id))
        break
      }
      case 'setDefaultModel':
      case 'setAudioModel': {
        const category = body.action === 'setAudioModel' ? 'audio' : 'text'
        const model = body.id === null ? null : find(record.models, text(body.id, 'ID', 80), 'Модель')
        if (model && modelCategory(find(record.connections, model.connectionId, 'Подключение').provider) !== category) {
          throw new SettingsError(400, 'Модель не поддерживает эту категорию.')
        }
        if (category === 'audio') record.defaultAudioModelId = model?.id ?? null
        else record.defaultTextModelId = model?.id ?? null
        break
      }
      case 'setScenarioModel': {
        const scenario = text(body.scenario, 'Сценарий', 40)
        if (!Object.hasOwn(TEXT_SCENARIOS, scenario)) throw new SettingsError(400, 'Неизвестный сценарий.')
        if (body.id === null) record.textRoutes = Object.fromEntries(Object.entries(record.textRoutes ?? {}).filter(([key]) => key !== scenario))
        else {
          const routes = record.textRoutes ??= {}
          const model = find(record.models, text(body.id, 'ID', 80), 'Модель')
          if (modelCategory(find(record.connections, model.connectionId, 'Подключение').provider) !== 'text') {
            throw new SettingsError(400, 'Выберите текстовую модель.')
          }
          routes[scenario as TextScenario] = model.id
        }
        break
      }
      default: throw new SettingsError(400, 'Неизвестное действие.')
    }
    await kv.setItem(key, record)
    result = view(record)
  })
  return result
}

/** Test only a saved model. If connection/model changed in flight, don't save a stale verdict. */
export async function checkProductModel(kv: KeyValue, memberId: string, raw: unknown, send: typeof fetch = fetch): Promise<{ test: ModelTest, settings: ProductSettingsView }> {
  const body = bodyOf(raw)
  const id = text(body.id, 'ID', 80)
  await ensureInstalled(kv, memberId)
  const record = await readSettings(kv, memberId)
  const model = find(record.models, id, 'Модель')
  const connection = find(record.connections, model.connectionId, 'Подключение')
  let secret: string
  try {
    secret = decryptSecret(connection.keyEnc)
  } catch {
    throw new SettingsError(503, 'Не удалось прочитать API-ключ. Сохраните его заново.')
  }
  let verdict: { ok: boolean, message: string }
  if (connection.provider === 'standAsr') {
    const audio = testAudioFile(body.audio, body.extension)
    try {
      const message = await transcribeAudio(resolveConnectionUrl(connection), secret, model.model, audio, 'ru', send)
      verdict = { ok: true, message: message.slice(0, 300) }
    } catch {
      verdict = { ok: false, message: 'Не удалось распознать тестовую запись.' }
    }
  } else if (connection.provider === 'standExtract') {
    const sample = extractSample(body.file, body.extension)
    try {
      const result = await extractFile(resolveConnectionUrl(connection), secret, sample, send)
      const preview = result.description ? `Описание изображения: ${result.description}` : result.text
      verdict = { ok: true, message: preview.slice(0, 275) + (result.truncated ? ' (результат обрезан)' : '') }
    } catch {
      verdict = { ok: false, message: 'Не удалось разобрать тестовый файл.' }
    }
  } else {
    const baseUrl = resolveConnectionUrl(connection)
    const kind = baseUrl === PROVIDER_PRESETS[connection.provider].baseUrl ? connection.provider : 'custom'
    verdict = await testTextModel(kind, baseUrl, secret, model.model, send)
  }
  const test = { ...verdict, at: Date.now() }
  let settings!: ProductSettingsView
  await withKeyLock(productSettingsKey(memberId), async () => {
    await ensureInstalled(kv, memberId)
    const current = await readSettings(kv, memberId)
    const m = find(current.models, id, 'Модель')
    const c = find(current.connections, m.connectionId, 'Подключение')
    if (m.revision !== model.revision || c.id !== connection.id || c.revision !== connection.revision) {
      throw new SettingsError(409, 'Настройки изменились во время проверки. Повторите проверку.')
    }
    if (test.ok && connection.provider === 'standAsr') m.test = { ...test, message: 'Тестовая запись распознана.' }
    else if (test.ok && connection.provider === 'standExtract') m.test = { ...test, message: 'Тестовый файл разобран.' }
    else m.test = test
    await kv.setItem(productSettingsKey(memberId), current)
    settings = view(current)
  })
  return { test, settings }
}
