<script setup lang="ts">
import { PROVIDER_PRESETS, productModeEnabled, type ConnectionView, type ModelView, type ModelTest, type ProductSettingsView, type ProviderKind } from '#shared/productSettings'
import { engineState, executeRegistrationPlan, parseEngineList, registerPlan, unregisterPlan, type EngineRecord, type SpyEngine } from '~/utils/spy'
import { TEXT_SCENARIOS, type TextScenario } from '#shared/productScenarios'

interface ProductJobSummary {
  id: string
  state: 'queued' | 'downloading' | 'requesting' | 'callback' | 'delivered' | 'failed'
  createdAt: number
  model?: string
  modelAttempts: number
  callbackAttempts: number
  status?: number
  outcome?: 'success' | 'error'
  scenario?: TextScenario
  category?: 'text' | 'audio' | 'call'
  trackCount?: number
  trackFallback?: boolean
}

const sections = [
  { id: 'connections', label: 'Подключения', hint: 'Провайдеры и API-ключи' },
  { id: 'models', label: 'Модели', hint: 'Выбор моделей и проверка' },
  { id: 'scenarios', label: 'Сценарии BitrixGPT', hint: 'Модель по умолчанию' },
  { id: 'diagnostics', label: 'Диагностика', hint: 'Состояние проверок' }
] as const
type Section = typeof sections[number]['id']
const route = useRoute()
const router = useRouter()
const b24 = useB24()
const api = useApi()
const open = ref(false)
const config = useRuntimeConfig()
const product = computed(() => productModeEnabled(config.public.productMode))
const section = computed<Section>(() => sections.find(item => item.id === route.query.section)?.id ?? 'connections')
const current = computed(() => sections.find(item => item.id === section.value)!)
const nav = computed(() => sections.map(item => ({
  label: item.label, description: item.hint, active: item.id === section.value,
  to: { path: '/settings', query: { section: item.id } }, onSelect: () => { open.value = false }
})))

const state = ref<ProductSettingsView>()
const loading = ref(true)
const busy = ref(false)
const error = ref('')
const notice = ref('')
const lastTest = ref<ModelTest>()
const testingId = ref('')
const engine = ref<SpyEngine>()
const audioEngine = ref<SpyEngine>()
const callEngine = ref<SpyEngine>()
const audioAvailable = ref(false)
const registered = ref<EngineRecord[]>([])
const jobs = ref<ProductJobSummary[]>([])
const registrationError = ref('')
const registrationKnown = ref(false)
const registrationState = computed(() => engine.value && registrationKnown.value ? engineState(engine.value, registered.value) : 'unknown')
const audioRegistrationState = computed(() => audioEngine.value && registrationKnown.value ? engineState(audioEngine.value, registered.value) : 'unknown')
const callRegistrationState = computed(() => callEngine.value && registrationKnown.value ? engineState(callEngine.value, registered.value) : 'unknown')
const textModels = computed(() => state.value?.models.filter(item => item.category !== 'audio') ?? [])
const audioModels = computed(() => state.value?.models.filter(item => item.category === 'audio') ?? [])
const registrationLabels = { absent: 'Не зарегистрирован', ok: 'Зарегистрирован', stale: 'Требуется обновить адрес', unknown: 'Не удалось проверить регистрацию' }
const jobLabels = { queued: 'В очереди', downloading: 'Загрузка записи', requesting: 'Запрос модели', callback: 'Доставка ответа', delivered: 'Доставлен', failed: 'Ошибка доставки' }
const providerOptions = Object.entries(PROVIDER_PRESETS).map(([value, item]) => ({ value, label: item.name }))

const connection = reactive({ id: '', name: 'DeepSeek', provider: 'deepseek' as ProviderKind, baseUrl: '', key: '' })
const model = reactive({ id: '', connectionId: '', name: '', model: '' })
const editedConnection = computed(() => state.value?.connections.find(item => item.id === connection.id))
const modelPresets = computed(() => {
  const selected = state.value?.connections.find(item => item.id === model.connectionId)
  return selected ? PROVIDER_PRESETS[selected.provider].models : []
})

function chooseProvider() {
  connection.baseUrl = ''
  connection.key = ''
  if (!connection.id) connection.name = PROVIDER_PRESETS[connection.provider].name
}

function editConnection(item?: ConnectionView) {
  Object.assign(connection, item ? { ...item, key: '' } : { id: '', name: 'DeepSeek', provider: 'deepseek', baseUrl: '', key: '' })
}

function editModel(item?: ModelView) {
  Object.assign(model, item ?? { id: '', connectionId: state.value?.connections[0]?.id ?? '', name: '', model: '' })
}

function selectPreset(value: string) {
  model.model = value
  if (!model.name) model.name = value
}

async function load() {
  error.value = ''
  loading.value = true
  try {
    if (!product.value || !await b24.init()) return
    b24.getOrThrow().parent.setTitle('AI Connect — настройки')
    state.value = await api.get<ProductSettingsView>('/api/settings', 5000)
    editModel()
    await loadEngine()
  } catch (e) {
    error.value = e instanceof ApiError && e.status === 403 ? 'Настройки доступны только администратору.' : 'Не удалось загрузить настройки. Проверьте установку приложения.'
  } finally { loading.value = false }
}

async function loadEngine() {
  registrationError.value = ''
  registrationKnown.value = false
  try {
    const result = await api.get<{ engine: SpyEngine, audioEngine: SpyEngine, callEngine: SpyEngine, audioAvailable: boolean, jobs: ProductJobSummary[] }>('/api/settings/engine', 5000)
    engine.value = result.engine
    audioEngine.value = result.audioEngine
    callEngine.value = result.callEngine
    audioAvailable.value = result.audioAvailable
    jobs.value = result.jobs
    registered.value = parseEngineList(await b24.call('ai.engine.list'))
    registrationKnown.value = true
  } catch {
    registrationError.value = 'Не удалось получить состояние регистрации движка.'
  }
}

async function changeRegistration(register: boolean, category: 'text' | 'audio' | 'call' = 'text') {
  const engines = { text: engine.value, audio: audioEngine.value, call: callEngine.value }
  const selected = engines[category]
  if (busy.value || !selected || !registrationKnown.value) return
  busy.value = true
  registrationError.value = ''
  try {
    const plan = register ? registerPlan([selected], registered.value) : unregisterPlan([selected], registered.value)
    await executeRegistrationPlan(plan, call => b24.call(call.method, call.params), loadEngine)
  } catch {
    registrationError.value = registrationKnown.value
      ? 'Битрикс24 отклонил изменение регистрации. Состояние обновлено, можно повторить.'
      : 'Битрикс24 отклонил изменение регистрации. Сначала обновите состояние.'
  } finally {
    busy.value = false
  }
}

async function change(body: Record<string, unknown>, message: string): Promise<boolean> {
  if (busy.value) return false
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    state.value = await api.post<ProductSettingsView>('/api/settings', body)
    lastTest.value = undefined
    notice.value = message
    return true
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Не удалось сохранить настройки.'
    return false
  } finally { busy.value = false }
}

async function saveConnection() {
  if (await change({ action: 'saveConnection', id: connection.id || undefined, name: connection.name, provider: connection.provider, baseUrl: connection.baseUrl, key: connection.key || undefined }, 'Подключение сохранено. Теперь выберите модель.')) {
    editConnection()
    if (!model.connectionId) editModel()
  }
}

async function saveModel() {
  if (await change({ action: 'saveModel', id: model.id || undefined, connectionId: model.connectionId, name: model.name, model: model.model }, 'Модель сохранена.')) editModel()
}

async function removeConnection(item: ConnectionView) {
  if (!window.confirm(`Удалить подключение «${item.name}»?`)) return
  if (await change({ action: 'deleteConnection', id: item.id }, 'Подключение удалено.')) {
    if (connection.id === item.id) editConnection()
    if (model.connectionId === item.id) editModel()
  }
}

async function removeModel(item: ModelView) {
  if (!window.confirm(`Удалить модель «${item.name}»?`)) return
  if (await change({ action: 'deleteModel', id: item.id }, 'Модель удалена.') && model.id === item.id) editModel()
}

async function testModel(item: ModelView, file?: File) {
  if (busy.value) return
  busy.value = true
  testingId.value = item.id
  error.value = ''
  notice.value = ''
  lastTest.value = undefined
  try {
    let audio: string | undefined
    let extension: string | undefined
    if (file) {
      if (file.size > 320 * 1024) throw new Error('Выберите тестовый файл до 320 КБ.')
      audio = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
        reader.onerror = () => reject(new Error('Не удалось прочитать запись.'))
        reader.readAsDataURL(file)
      })
      extension = file.name.split('.').pop() ?? ''
    }
    const result = await api.post<{ test: ModelTest, settings: ProductSettingsView }>('/api/settings/test', {
      id: item.id, ...(item.category === 'file' ? { file: audio } : { audio }), extension
    })
    state.value = result.settings
    lastTest.value = result.test
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Проверка не выполнена.'
  } finally {
    busy.value = false
    testingId.value = ''
  }
}

function selectSampleTest(item: ModelView, event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (file) void testModel(item, file)
  input.value = ''
}

const connectionName = (id: string) => state.value?.connections.find(item => item.id === id)?.name ?? 'Подключение недоступно'
const openModels = () => router.replace({ query: { section: 'models' } })

onMounted(load)
</script>

<template>
  <InPortalGate>
    <div
      v-if="!product"
      class="p-6"
    >
      <B24Alert
        color="air-primary-warning"
        title="Откройте продуктовое приложение AI Connect"
      />
    </div>
    <B24DashboardGroup
      v-else
      unit="px"
      storage="local"
    >
      <B24DashboardSidebar
        id="settings-nav"
        v-model:open="open"
        mode="slideover"
        class="border-e"
      >
        <template #header>
          <h1 class="text-xl font-semibold">
            Настройки
          </h1>
        </template>
        <template #default="{ collapsed }">
          <B24NavigationMenu
            :collapsed="collapsed"
            :items="nav"
            orientation="vertical"
            data-testid="settings-nav"
          />
        </template>
      </B24DashboardSidebar>
      <B24DashboardPanel
        id="settings"
        :b24ui="{ root: 'min-h-0', body: 'min-h-0' }"
      >
        <template #header>
          <B24DashboardNavbar :title="current.label" />
        </template>
        <template #body>
          <div class="max-w-4xl mx-auto p-4 sm:p-6 space-y-4">
            <p class="text-sm text-(--ui-color-base-2)">
              {{ current.hint }}
            </p>
            <div
              v-if="loading"
              aria-busy="true"
              class="space-y-3"
            >
              <B24Skeleton class="h-8 w-48" />
              <B24Skeleton class="h-32 w-full" />
            </div>
            <B24Alert
              v-if="error"
              color="air-primary-alert"
              :title="error"
            />
            <B24Alert
              v-if="notice"
              color="air-primary-success"
              :title="notice"
            />
            <B24Button
              v-if="!loading && !state && error"
              label="Повторить"
              @click="load"
            />

            <template v-if="!loading && state">
              <template v-if="section === 'connections'">
                <div
                  v-if="state.connections.length"
                  class="grid gap-3"
                >
                  <B24Card
                    v-for="item in state.connections"
                    :key="item.id"
                  >
                    <div class="flex flex-wrap items-center justify-between gap-3">
                      <div class="min-w-0">
                        <h2 class="font-semibold">
                          {{ item.name }}
                        </h2>
                        <p class="text-sm break-all text-(--ui-color-base-2)">
                          {{ item.baseUrl }}
                        </p>
                        <p class="text-sm">
                          {{ item.hasKey ? 'API-ключ сохранён' : 'API-ключ отсутствует' }}
                        </p>
                      </div>
                      <div class="flex gap-2">
                        <B24Button
                          color="air-secondary"
                          label="Изменить"
                          :disabled="busy"
                          @click="editConnection(item)"
                        />
                        <B24Button
                          color="air-secondary"
                          label="Удалить"
                          :disabled="busy"
                          @click="removeConnection(item)"
                        />
                      </div>
                    </div>
                  </B24Card>
                </div>
                <B24Card>
                  <template #header>
                    <h2 class="font-semibold">
                      {{ connection.id ? 'Изменить подключение' : 'Добавить подключение' }}
                    </h2>
                  </template>
                  <form
                    class="space-y-4 max-w-lg"
                    @submit.prevent="saveConnection"
                  >
                    <label class="block space-y-1">
                      <span>Провайдер</span>
                      <select
                        v-model="connection.provider"
                        class="w-full rounded-md border border-(--ui-color-base-4) bg-transparent px-3 py-2"
                        data-testid="provider-select"
                        @change="chooseProvider"
                      >
                        <option
                          v-for="item in providerOptions"
                          :key="item.value"
                          :value="item.value"
                        >{{ item.label }}</option>
                      </select>
                    </label>
                    <label class="block space-y-1"><span>Название</span><B24Input
                      v-model="connection.name"
                      required
                      class="w-full"
                      data-testid="connection-name"
                    /></label>
                    <label
                      v-if="connection.provider === 'custom'"
                      class="block space-y-1"
                    ><span>Адрес API</span><B24Input
                      v-model="connection.baseUrl"
                      required
                      placeholder="https://example.org/v1"
                      class="w-full"
                    /><span class="block text-sm text-(--ui-color-base-2)">Разрешённый оператором сервера HTTPS endpoint.</span></label>
                    <label class="block space-y-1"><span>API-ключ</span><B24Input
                      v-model="connection.key"
                      type="password"
                      autocomplete="new-password"
                      :placeholder="editedConnection?.hasKey ? 'Ключ сохранён; введите новый для замены' : 'Введите API-ключ'"
                      class="w-full"
                      data-testid="connection-key"
                    /><span class="block text-sm text-(--ui-color-base-2)">Хранится зашифрованным на сервере. После сохранения значение скрыто.</span></label>
                    <div class="flex flex-wrap gap-2">
                      <B24Button
                        type="submit"
                        color="air-primary"
                        label="Сохранить"
                        :loading="busy"
                        data-testid="connection-save"
                      />
                      <B24Button
                        type="button"
                        color="air-secondary"
                        label="Отмена"
                        :disabled="busy"
                        @click="editConnection()"
                      />
                      <B24Button
                        v-if="state.connections.length"
                        type="button"
                        color="air-secondary"
                        label="Перейти к моделям"
                        @click="openModels"
                      />
                    </div>
                  </form>
                </B24Card>
              </template>

              <template v-else-if="section === 'models'">
                <B24Alert
                  v-if="!state.connections.length"
                  color="air-primary-warning"
                  title="Сначала добавьте подключение"
                />
                <B24Card
                  v-for="item in state.models"
                  :key="item.id"
                >
                  <div class="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h2 class="font-semibold">
                        {{ item.name }}
                      </h2>
                      <p class="text-sm text-(--ui-color-base-2)">
                        {{ connectionName(item.connectionId) }} · {{ item.model }}
                      </p>
                      <p class="text-sm">
                        {{ item.id === state.defaultTextModelId ? 'Модель текста по умолчанию · ' : '' }}{{ item.id === state.defaultAudioModelId ? 'Модель речи по умолчанию · ' : '' }}{{ item.test ? (item.test.ok ? 'Проверена' : 'Ошибка проверки') : 'Не проверена' }}
                      </p>
                      <p
                        v-if="item.category === 'file'"
                        class="text-sm text-(--ui-color-base-2)"
                      >
                        Разбор документов, OCR и описание изображений можно проверить отдельно. Сценарий BitrixGPT пока не подтверждён.
                      </p>
                    </div>
                    <div class="flex flex-wrap gap-2">
                      <B24Button
                        v-if="item.category === 'text'"
                        color="air-primary"
                        label="Проверить модель"
                        :loading="testingId === item.id"
                        :disabled="busy && testingId !== item.id"
                        data-testid="model-test"
                        @click="testModel(item)"
                      />
                      <label
                        v-else
                        class="block text-sm"
                      >
                        {{ item.category === 'file' ? 'Проверить документом или изображением' : 'Проверить короткой аудиозаписью' }}
                        <input
                          type="file"
                          :accept="item.category === 'file' ? '.txt,.csv,.tsv,.pdf,.doc,.docx,.odt,.rtf,.xls,.xlsx,.ods,.png,.jpg,.jpeg,.tif,.tiff,.bmp,.webp' : 'audio/*,.mp3,.m4a,.wav,.ogg,.webm'"
                          :disabled="busy"
                          @change="selectSampleTest(item, $event)"
                        >
                      </label>
                      <B24Button
                        color="air-secondary"
                        label="Изменить"
                        :disabled="busy"
                        @click="editModel(item)"
                      />
                      <B24Button
                        color="air-secondary"
                        label="Удалить"
                        :disabled="busy"
                        @click="removeModel(item)"
                      />
                    </div>
                  </div>
                </B24Card>
                <B24Alert
                  v-if="lastTest"
                  :color="lastTest.ok ? 'air-primary-success' : 'air-primary-alert'"
                  :title="lastTest.ok ? 'Модель ответила' : 'Проверка не прошла'"
                  :description="lastTest.message"
                />
                <B24Card v-if="state.connections.length">
                  <template #header>
                    <h2 class="font-semibold">
                      {{ model.id ? 'Изменить модель' : 'Добавить текстовую модель' }}
                    </h2>
                  </template>
                  <form
                    class="space-y-4 max-w-lg"
                    @submit.prevent="saveModel"
                  >
                    <label class="block space-y-1"><span>Подключение</span><select
                      v-model="model.connectionId"
                      required
                      class="w-full rounded-md border border-(--ui-color-base-4) bg-transparent px-3 py-2"
                    ><option
                      v-for="item in state.connections"
                      :key="item.id"
                      :value="item.id"
                    >{{ item.name }}</option></select></label>
                    <div
                      v-if="modelPresets.length"
                      class="flex flex-wrap gap-2"
                    >
                      <B24Button
                        v-for="preset in modelPresets"
                        :key="preset"
                        type="button"
                        color="air-secondary"
                        :label="preset"
                        @click="selectPreset(preset)"
                      />
                    </div>
                    <label class="block space-y-1"><span>Идентификатор модели</span><B24Input
                      v-model="model.model"
                      required
                      placeholder="deepseek-flash"
                      class="w-full"
                      data-testid="model-id"
                    /></label>
                    <label class="block space-y-1"><span>Название</span><B24Input
                      v-model="model.name"
                      required
                      class="w-full"
                      data-testid="model-name"
                    /></label>
                    <p class="text-sm text-(--ui-color-base-2)">
                      Проверка отправляет тестовый запрос провайдеру. Для аудио и файлов можно выбрать контрольный образец.
                    </p>
                    <div class="flex gap-2">
                      <B24Button
                        type="submit"
                        color="air-primary"
                        label="Сохранить"
                        :loading="busy"
                        data-testid="model-save"
                      /><B24Button
                        type="button"
                        color="air-secondary"
                        label="Отмена"
                        :disabled="busy"
                        @click="editModel()"
                      />
                    </div>
                  </form>
                </B24Card>
              </template>

              <template v-else-if="section === 'scenarios'">
                <B24Card>
                  <h2 class="font-semibold mb-3">
                    Текст по умолчанию
                  </h2>
                  <label class="block space-y-1 max-w-lg"><span>Модель</span><select
                    :value="state.defaultTextModelId ?? ''"
                    :disabled="busy"
                    class="w-full rounded-md border border-(--ui-color-base-4) bg-transparent px-3 py-2"
                    @change="change({ action: 'setDefaultModel', id: ($event.target as HTMLSelectElement).value || null }, 'Модель по умолчанию сохранена.')"
                  ><option value="">Не выбрана</option><option
                    v-for="item in textModels"
                    :key="item.id"
                    :value="item.id"
                  >{{ item.name }}</option></select></label>
                  <div class="mt-5 grid gap-4 sm:grid-cols-2">
                    <label
                      v-for="(label, scenario) in TEXT_SCENARIOS"
                      :key="scenario"
                      class="block space-y-1"
                    >
                      <span>{{ label }}</span>
                      <select
                        :value="state.textRoutes?.[scenario] ?? ''"
                        :disabled="busy"
                        class="w-full rounded-md border border-(--ui-color-base-4) bg-transparent px-3 py-2"
                        @change="change({ action: 'setScenarioModel', scenario, id: ($event.target as HTMLSelectElement).value || null }, 'Модель сценария сохранена.')"
                      >
                        <option value="">Модель по умолчанию</option>
                        <option
                          v-for="item in textModels"
                          :key="item.id"
                          :value="item.id"
                        >{{ item.name }}</option>
                      </select>
                    </label>
                  </div>
                  <p class="mt-3 text-sm text-(--ui-color-base-2)">
                    Зарегистрируйте движок, затем выберите «AI Connect — текст» в штатных настройках BitrixGPT.
                  </p>
                  <div class="mt-4 space-y-3">
                    <p>{{ registrationLabels[registrationState] }}</p>
                    <B24Alert
                      v-if="registrationError"
                      color="air-primary-alert"
                      :title="registrationError"
                    />
                    <div class="flex flex-wrap gap-2">
                      <B24Button
                        label="Зарегистрировать движок"
                        color="air-primary"
                        :disabled="busy || !registrationKnown || !state.defaultTextModelId || registrationState === 'ok'"
                        @click="changeRegistration(true)"
                      />
                      <B24Button
                        label="Отключить движок"
                        color="air-secondary"
                        :disabled="busy || !registrationKnown || registrationState === 'absent'"
                        @click="changeRegistration(false)"
                      />
                      <B24Button
                        label="Обновить"
                        color="air-secondary"
                        :disabled="busy"
                        @click="loadEngine"
                      />
                    </div>
                  </div>
                </B24Card>
                <B24Card>
                  <h2 class="font-semibold mb-3">
                    Распознавание речи
                  </h2>
                  <label class="block space-y-1 max-w-lg">
                    <span>Модель ASR</span>
                    <select
                      :value="state.defaultAudioModelId ?? ''"
                      :disabled="busy"
                      class="w-full rounded-md border border-(--ui-color-base-4) bg-transparent px-3 py-2"
                      @change="change({ action: 'setAudioModel', id: ($event.target as HTMLSelectElement).value || null }, 'Модель речи сохранена.')"
                    >
                      <option value="">Не выбрана</option>
                      <option
                        v-for="item in audioModels"
                        :key="item.id"
                        :value="item.id"
                      >{{ item.name }}</option>
                    </select>
                  </label>
                  <p class="mt-3 text-sm">
                    {{ audioAvailable ? registrationLabels[audioRegistrationState] : 'Сервер распознавания не настроен.' }}
                  </p>
                  <p class="text-sm text-(--ui-color-base-2)">
                    Распознавание отправляет аудиофайл на настроенный сервер. Классификация эмоций пока недоступна.
                  </p>
                  <div class="mt-3 flex flex-wrap gap-2">
                    <B24Button
                      label="Зарегистрировать речь"
                      color="air-primary"
                      :disabled="busy || !audioAvailable || !registrationKnown || !state.defaultAudioModelId || audioRegistrationState === 'ok'"
                      @click="changeRegistration(true, 'audio')"
                    />
                    <B24Button
                      label="Отключить речь"
                      color="air-secondary"
                      :disabled="busy || !registrationKnown || audioRegistrationState === 'absent'"
                      @click="changeRegistration(false, 'audio')"
                    />
                    <B24Button
                      label="Обновить"
                      color="air-secondary"
                      :disabled="busy"
                      @click="loadEngine"
                    />
                  </div>
                  <div class="mt-5 space-y-2">
                    <h3 class="font-semibold">
                      Видеозвонки
                    </h3>
                    <p class="text-sm">
                      {{ audioAvailable ? registrationLabels[callRegistrationState] : 'Сервер распознавания не настроен.' }}
                    </p>
                    <p class="text-sm text-(--ui-color-base-2)">
                      Архив дорожек расшифровывается выбранной моделью ASR. Резюме встречи обрабатывает текстовая модель сценария «Видеовстречи».
                    </p>
                    <div class="flex flex-wrap gap-2">
                      <B24Button
                        label="Зарегистрировать видеозвонки"
                        color="air-primary"
                        :disabled="busy || !audioAvailable || !registrationKnown || !state.defaultAudioModelId || callRegistrationState === 'ok'"
                        @click="changeRegistration(true, 'call')"
                      />
                      <B24Button
                        label="Отключить видеозвонки"
                        color="air-secondary"
                        :disabled="busy || !registrationKnown || callRegistrationState === 'absent'"
                        @click="changeRegistration(false, 'call')"
                      />
                    </div>
                  </div>
                </B24Card>
              </template>

              <template v-else>
                <B24Card>
                  <div class="flex items-center justify-between gap-2">
                    <h2 class="font-semibold">
                      Запросы BitrixGPT
                    </h2>
                    <B24Button
                      label="Обновить"
                      color="air-secondary"
                      :disabled="busy"
                      @click="loadEngine"
                    />
                  </div>
                  <p
                    v-if="!jobs.length"
                    class="mt-3 text-sm"
                  >
                    Запросов пока нет.
                  </p>
                  <div
                    v-for="job in jobs"
                    :key="job.id"
                    class="mt-3 border-b border-(--ui-color-base-5) pb-2 text-sm"
                  >
                    <p>{{ new Date(job.createdAt).toLocaleString() }} · {{ jobLabels[job.state] }}{{ job.outcome === 'error' ? ' (ошибка модели)' : '' }}</p>
                    <p>{{ job.category === 'call' ? 'Видеозвонок' : job.category === 'audio' ? 'Распознавание речи' : job.scenario ? TEXT_SCENARIOS[job.scenario] : 'Текст' }} · {{ job.model ?? 'Модель ещё не выбрана' }} · model: {{ job.modelAttempts }} · callback: {{ job.callbackAttempts }} · HTTP {{ job.status || '—' }}</p>
                    <p v-if="job.trackCount">
                      Дорожек распознавания: {{ job.trackCount }}{{ job.trackFallback ? ' (участник не определён, одна дорожка)' : '' }}
                    </p>
                  </div>
                </B24Card>
                <B24Card>
                  <h2 class="font-semibold mb-3">
                    Последние проверки моделей
                  </h2>
                  <p
                    v-if="!state.models.some(item => item.test)"
                    class="text-sm text-(--ui-color-base-2)"
                  >
                    Проверок пока нет.
                  </p>
                  <div
                    v-for="item in state.models.filter(item => item.test)"
                    :key="item.id"
                    class="border-b border-(--ui-color-base-4) py-3 space-y-1"
                  >
                    <div class="font-medium">
                      {{ item.name }} — {{ item.test?.ok ? 'Ответ получен' : 'Ошибка' }}
                    </div>
                    <p class="text-sm">
                      {{ item.test?.message }}
                    </p>
                    <p class="text-xs text-(--ui-color-base-2)">
                      {{ new Date(item.test!.at).toLocaleString('ru-RU') }}
                    </p>
                  </div>
                </B24Card>
              </template>
            </template>
            <B24Button
              color="air-secondary"
              label="В приложение"
              to="/app"
            />
          </div>
        </template>
      </B24DashboardPanel>
    </B24DashboardGroup>
  </InPortalGate>
</template>
