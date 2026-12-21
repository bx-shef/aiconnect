import { randomUUID } from 'node:crypto'
import { PROVIDER_PRESETS, type ConnectionView, type ModelView, type ModelTest, type ProductSettingsView, type ProviderKind } from '#shared/productSettings'
import { decryptSecret, encryptSecret } from './secretCrypto'
import { getPortal, productSettingsKey, type KeyValue } from './tokenStore'
import { withKeyLock } from './keyLock'
import { providerBaseUrl, SettingsError, testTextModel } from './productProvider'
import { TEXT_SCENARIOS, type TextScenario, type TextRoutes } from '#shared/productScenarios'

interface StoredConnection extends Omit<ConnectionView, 'hasKey'> {
  keyEnc: string
  revision: number
}

interface StoredModel extends ModelView {
  revision: number
}

/** One small, tenant-scoped record for P1. Secrets are encrypted before persisting it. */
interface SettingsRecord {
  schemaVersion: 1
  connections: StoredConnection[]
  models: StoredModel[]
  defaultTextModelId: string | null
  textRoutes?: TextRoutes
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

function view(record: SettingsRecord): ProductSettingsView {
  return {
    connections: record.connections.map(({ id, name, provider, baseUrl, keyEnc }) => ({ id, name, provider, baseUrl, hasKey: Boolean(keyEnc) })),
    models: record.models.map(({ id, connectionId, name, model, test }) => ({ id, connectionId, name, model, test })),
    defaultTextModelId: record.defaultTextModelId,
    textRoutes: record.textRoutes ?? {}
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
  return {
    id: model.id,
    model: model.model,
    provider: connection.provider,
    baseUrl: providerBaseUrl(connection.provider, connection.baseUrl),
    key: decryptSecret(connection.keyEnc)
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
  const baseUrl = providerBaseUrl(provider, text(body.baseUrl, 'Адрес API', 500, true))
  const key = text(body.key, 'API-ключ', 4096, true)
  const previous = id ? find(record.connections, id, 'Подключение') : null
  if (!previous && record.connections.length >= 30) throw new SettingsError(409, 'Достигнут предел подключений.')
  if (!key && (!previous?.keyEnc || previous.baseUrl !== baseUrl || previous.provider !== provider)) {
    throw new SettingsError(400, 'Введите API-ключ для этого подключения.')
  }
  const connection: StoredConnection = {
    id: previous?.id ?? randomUUID(), name, provider, baseUrl,
    keyEnc: key ? encryptSecret(key) : previous!.keyEnc,
    revision: (previous?.revision ?? 0) + 1
  }
  if (previous) {
    record.connections[record.connections.indexOf(previous)] = connection
    // A new endpoint/key must pass a new check; an earlier result cannot validate it.
    if (key || previous.baseUrl !== baseUrl || previous.provider !== provider) {
      for (const model of record.models.filter(model => model.connectionId === previous.id)) delete model.test
    }
  } else record.connections.push(connection)
}

function saveModel(record: SettingsRecord, body: Record<string, unknown>): void {
  const id = text(body.id, 'ID', 80, true)
  const connectionId = text(body.connectionId, 'Подключение', 80)
  find(record.connections, connectionId, 'Подключение')
  const name = text(body.name, 'Название', 100)
  const model = text(body.model, 'Модель', 200)
  const previous = id ? find(record.models, id, 'Модель') : null
  if (!previous && record.models.length >= 100) throw new SettingsError(409, 'Достигнут предел моделей.')
  const updated: StoredModel = { id: previous?.id ?? randomUUID(), connectionId, name, model, revision: (previous?.revision ?? 0) + 1 }
  if (previous?.connectionId === connectionId && previous.model === model) updated.test = previous.test
  if (previous) record.models[record.models.indexOf(previous)] = updated
  else {
    record.models.push(updated)
    record.defaultTextModelId ??= updated.id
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
        record.textRoutes = Object.fromEntries(Object.entries(record.textRoutes ?? {}).filter(([, modelId]) => modelId !== model.id))
        break
      }
      case 'setDefaultModel':
        record.defaultTextModelId = body.id === null ? null : find(record.models, text(body.id, 'ID', 80), 'Модель').id
        break
      case 'setScenarioModel': {
        const scenario = text(body.scenario, 'Сценарий', 40)
        if (!Object.hasOwn(TEXT_SCENARIOS, scenario)) throw new SettingsError(400, 'Неизвестный сценарий.')
        if (body.id === null) record.textRoutes = Object.fromEntries(Object.entries(record.textRoutes ?? {}).filter(([key]) => key !== scenario))
        else {
          const routes = record.textRoutes ??= {}
          routes[scenario as TextScenario] = find(record.models, text(body.id, 'ID', 80), 'Модель').id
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
  const id = text(bodyOf(raw).id, 'ID', 80)
  await ensureInstalled(kv, memberId)
  const record = await readSettings(kv, memberId)
  const model = find(record.models, id, 'Модель')
  const connection = find(record.connections, model.connectionId, 'Подключение')
  const base = providerBaseUrl(connection.provider, connection.baseUrl)
  let secret: string
  try {
    secret = decryptSecret(connection.keyEnc)
  } catch {
    throw new SettingsError(503, 'Не удалось прочитать API-ключ. Сохраните его заново.')
  }
  const verdict = await testTextModel(connection.provider, base, secret, model.model, send)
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
    m.test = test
    await kv.setItem(productSettingsKey(memberId), current)
    settings = view(current)
  })
  return { test, settings }
}
