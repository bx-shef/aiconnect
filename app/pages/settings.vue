<script setup lang="ts">
import PortalFooter from '~/components/PortalFooter.vue'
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
  { id: 'scenarios', label: 'Настройка BitrixGPT', hint: 'Какие AI-сервисы будут выполнять задачи портала' },
  { id: 'connections', label: 'AI-сервисы и модели', hint: 'Подключите сервис, в котором у вас есть API-ключ, и выберите его модель.' },
  { id: 'license', label: 'Лицензия', hint: 'Активация AI Connect на этом портале' },
  { id: 'diagnostics', label: 'Журнал запросов', hint: 'Какие запросы обработаны и вернулся ли ответ в Битрикс24' },
  { id: 'developer', label: 'Разработчикам', hint: 'Исследование реальных запросов BitrixGPT' },
  { id: 'support', label: 'Поддержка', hint: 'Связь с разработчиком AI Connect' }
] as const
type Section = typeof sections[number]['id']
const route = useRoute()
const b24 = useB24()
const api = useApi()
const open = ref(false)
const config = useRuntimeConfig()
const product = computed(() => productModeEnabled(config.public.productMode))
const section = ref<Section>(sections.find(item => item.id === route.query.section)?.id ?? (route.query.section === 'models' ? 'connections' : 'scenarios'))
const router = useRouter()
async function closeSettings() {
  if (b24.sliderPlace() === 'aiconnect-settings' || b24.get()?.placement.isSliderMode) {
    void b24.getOrThrow().parent.closeApplication().catch(() => router.push('/app'))
    return
  }
  await router.push('/app')
}
const current = computed(() => sections.find(item => item.id === section.value)!)
const nav = computed(() => sections.map(item => ({
  label: item.label, description: item.hint, active: item.id === section.value,
  onSelect: () => {
    section.value = item.id
    open.value = false
  }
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
const textModels = computed(() => state.value?.models.filter(item => item.category === 'text') ?? [])
const audioModels = computed(() => state.value?.models.filter(item => item.category === 'audio') ?? [])
const registrationLabels = { absent: 'Не зарегистрирован', ok: 'Зарегистрирован', stale: 'Требуется обновить адрес', unknown: 'Не удалось проверить регистрацию' }
const jobLabels = { queued: 'В очереди', downloading: 'Загрузка записи', requesting: 'Запрос модели', callback: 'Доставка ответа', delivered: 'Доставлен', failed: 'Ошибка доставки' }
const providerOptions = Object.entries(PROVIDER_PRESETS).map(([value, item]) => ({ value, label: item.name }))
const textOptions = computed(() => [{ value: '', label: 'Не выбрана' }, ...textModels.value.map(item => ({ value: item.id, label: item.name }))])
const scenarioOptions = computed(() => [{ value: '', label: 'Как для обычного текста' }, ...textOptions.value.slice(1)])
const audioOptions = computed(() => [{ value: '', label: 'Не выбрана' }, ...audioModels.value.map(item => ({ value: item.id, label: item.name }))])
const connectionOptions = computed(() => state.value?.connections.map(item => ({ value: item.id, label: item.name })) ?? [])
const license = ref<{ mode: string, required: boolean, hasKey: boolean, agreementUrl: string, agreementPending?: string, expiresAt?: number | null }>()
const licenseKey = ref('')
const accepted = ref(false)
const trace = ref<{ available: boolean, expiresAt: number, entries: { id: string, at: number, category: string, request: Record<string, string> }[] }>()
const supportSummary = ref('')
const supportRequestId = ref('')
const supportPendingSummary = ref('')
const supportTicket = ref('')
const licenseLabels: Record<string, string> = { none: 'Лицензия не активирована', active: 'Лицензия действительна', expired: 'Срок лицензии истёк', invalid: 'Сертификат недействителен' }

async function loadExtras() {
  const results = await Promise.allSettled([
    api.get<NonNullable<typeof license.value>>('/api/settings/license', 5000),
    api.get<NonNullable<typeof trace.value>>('/api/settings/developer', 5000)
  ])
  if (results[0].status === 'fulfilled') license.value = results[0].value
  if (results[1].status === 'fulfilled') trace.value = results[1].value
}

async function extraAction(action: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    await action()
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Не удалось выполнить действие.'
  } finally {
    busy.value = false
  }
}

function updateLicense(action: 'activate' | 'renew' | 'rebind' | 'accept') {
  return extraAction(async () => {
    license.value = await api.post<NonNullable<typeof license.value>>('/api/settings/license', { action, key: licenseKey.value, accepted: accepted.value })
    licenseKey.value = ''
    accepted.value = false
    notice.value = 'Лицензия обновлена.'
  })
}

function updateTrace(action: 'enable' | 'disable' | 'clear') {
  if (action === 'clear' && !window.confirm('Очистить записи протокола этого портала?')) return
  return extraAction(async () => {
    trace.value = await api.post<NonNullable<typeof trace.value>>('/api/settings/developer', { action })
  })
}

function sendSupport() {
  return extraAction(async () => {
    if (!supportRequestId.value || supportPendingSummary.value !== supportSummary.value) {
      supportRequestId.value = crypto.randomUUID()
      supportPendingSummary.value = supportSummary.value
    }
    const result = await api.post<{ ticket: string }>('/api/settings/support', { summary: supportSummary.value, requestId: supportRequestId.value })
    supportTicket.value = result.ticket
    supportSummary.value = ''
    supportRequestId.value = ''
    supportPendingSummary.value = ''
  })
}

const connection = reactive({ id: '', name: 'DeepSeek', provider: 'deepseek' as ProviderKind, baseUrl: '', key: '' })
const model = reactive({ id: '', connectionId: '', name: '', model: '' })
const editedConnection = computed(() => state.value?.connections.find(item => item.id === connection.id))
const modelPresets = computed<readonly string[]>(() => {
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
  model.name = value
}

async function load() {
  error.value = ''
  loading.value = true
  try {
    if (!product.value || !await b24.init()) return
    b24.getOrThrow().parent.setTitle('AI Connect — настройки')
    state.value = await api.get<ProductSettingsView>('/api/settings', 5000)
    editModel()
    await Promise.all([loadEngine(), loadExtras()])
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
  const originalIds = new Set(state.value?.connections.map(item => item.id))
  const savedId = connection.id
  if (await change({ action: 'saveConnection', id: connection.id || undefined, name: connection.name, provider: connection.provider, baseUrl: connection.baseUrl, key: connection.key || undefined }, 'Подключение сохранено. Теперь выберите модель.')) {
    const selected = state.value?.connections.find(item => item.id === savedId || !originalIds.has(item.id))
    editConnection()
    if (selected) {
      editModel()
      model.connectionId = selected.id
      goToModel()
    }
  }
}

async function saveModel() {
  if (await change({ action: 'saveModel', id: model.id || undefined, connectionId: model.connectionId, name: model.name || model.model, model: model.model }, 'Модель сохранена. Теперь можно назначить её в настройках BitrixGPT.')) editModel()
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

const configuredModelLabel = (item: ModelView) => item.category === 'audio' ? 'Распознавание речи' : item.category === 'file' ? 'Документы и изображения' : 'Текстовые задачи'
const connectionName = (id: string) => state.value?.connections.find(item => item.id === id)?.name ?? 'Подключение недоступно'
const goToModel = () => document.getElementById('model-editor')?.scrollIntoView({ behavior: 'smooth' })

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
                      {{ connection.id ? 'Изменить подключение' : '1. Подключить AI-сервис' }}
                    </h2>
                  </template>
                  <form
                    class="space-y-4 max-w-lg"
                    @submit.prevent="saveConnection"
                  >
                    <label class="block space-y-1">
                      <span>AI-сервис</span>
                      <B24SelectMenu
                        v-model="connection.provider"
                        :items="providerOptions"
                        value-key="value"
                        :search-input="false"
                        class="w-full"
                        data-testid="provider-select"
                        @update:model-value="chooseProvider"
                      />
                    </label>
                    <label class="block space-y-1"><span>Название подключения</span><B24Input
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
                    /><span class="block text-sm text-(--ui-color-base-2)">Ключ вы получаете в личном кабинете выбранного AI-сервиса. Он хранится зашифрованным.</span></label>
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
                        label="Настроить модель"
                        @click="goToModel"
                      />
                    </div>
                  </form>
                </B24Card>
                <h2 class="text-lg font-semibold">
                  2. Выберите, какой AI будет обрабатывать запросы
                </h2>
                <p class="text-sm">
                  Например, DeepSeek отвечает на текстовые вопросы, а сервис распознавания речи превращает аудиозапись в текст. Выберите модель из списка вашего сервиса и проверьте её.
                </p>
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
                        {{ configuredModelLabel(item) }} · {{ connectionName(item.connectionId) }}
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
                        @click="editModel(item); goToModel()"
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
                <B24Card
                  v-if="state.connections.length"
                  id="model-editor"
                >
                  <template #header>
                    <h2 class="font-semibold">
                      {{ model.id ? 'Изменить модель' : 'Выбрать модель AI-сервиса' }}
                    </h2>
                  </template>
                  <form
                    class="space-y-4 max-w-lg"
                    @submit.prevent="saveModel"
                  >
                    <label class="block space-y-1"><span>Подключение</span><B24SelectMenu
                      v-model="model.connectionId"
                      :items="connectionOptions"
                      value-key="value"
                      :search-input="false"
                      class="w-full"
                    /></label>
                    <B24FormField
                      v-if="modelPresets.length"
                      label="Рекомендуемые модели"
                      description="Выберите готовый вариант. Для своей модели откройте дополнительные настройки."
                    >
                      <B24SelectMenu
                        :model-value="model.model"
                        :items="[...modelPresets]"
                        class="w-full"
                        @update:model-value="selectPreset(String($event))"
                      />
                    </B24FormField>
                    <B24Accordion
                      v-if="modelPresets.length"
                      :items="[{ label: 'Дополнительные настройки модели' }]"
                    >
                      <template #body>
                        <label class="block space-y-1"><span>Идентификатор модели в каталоге сервиса</span><B24Input
                          v-model="model.model"
                          required
                          placeholder="deepseek-flash"
                          class="w-full"
                          data-testid="model-id"
                        /></label>
                        <label class="block space-y-1"><span>Своё название (необязательно)</span><B24Input
                          v-model="model.name"
                          class="w-full"
                          data-testid="model-name"
                        /></label>
                      </template>
                    </B24Accordion>
                    <B24FormField
                      v-else
                      label="Идентификатор модели из каталога сервиса"
                      required
                    >
                      <B24Input
                        v-model="model.model"
                        class="w-full"
                        required
                        data-testid="model-id"
                      />
                    </B24FormField>
                    <p class="text-sm text-(--ui-color-base-2)">
                      Проверка отправляет тестовый запрос провайдеру. Для аудио и файлов можно выбрать контрольный образец.
                    </p>
                    <div class="flex gap-2">
                      <B24Button
                        type="submit"
                        color="air-primary"
                        label="Сохранить модель"
                        :disabled="!model.model.trim()"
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
                <B24Alert
                  v-if="!state.models.length"
                  color="air-primary-warning"
                  title="Сначала подключите AI-сервис"
                >
                  <template #description>
                    <p>Выберите сервис, укажите ключ и сохраните модель. Затем вернитесь сюда, чтобы назначить её задачам BitrixGPT.</p>
                    <B24Button
                      label="Подключить AI-сервис"
                      color="air-secondary"
                      @click="section = 'connections'"
                    />
                  </template>
                </B24Alert>
                <B24Card>
                  <h2 class="font-semibold mb-3">
                    Текстовые задачи BitrixGPT
                  </h2>
                  <label class="block space-y-1 max-w-lg"><span>Модель</span><B24SelectMenu
                    :model-value="state.defaultTextModelId ?? ''"
                    :items="textOptions"
                    value-key="value"
                    :disabled="busy"
                    class="w-full"
                    @update:model-value="change({ action: 'setDefaultModel', id: $event || null }, 'Модель по умолчанию сохранена.')"
                  /></label>
                  <B24Accordion
                    class="mt-5"
                    :items="[{ label: 'Выбрать другие модели для отдельных задач' }]"
                  >
                    <template #body>
                      <div class="mt-3 grid gap-4 sm:grid-cols-2">
                        <label
                          v-for="(label, scenario) in TEXT_SCENARIOS"
                          :key="scenario"
                          class="block space-y-1"
                        >
                          <span>{{ label }}</span>
                          <B24SelectMenu
                            :model-value="state.textRoutes?.[scenario] ?? ''"
                            :items="scenarioOptions"
                            value-key="value"
                            :disabled="busy"
                            class="w-full"
                            @update:model-value="change({ action: 'setScenarioModel', scenario, id: $event || null }, 'Модель сценария сохранена.')"
                          />
                        </label>
                      </div>
                    </template>
                  </B24Accordion>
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
                    <span>Сервис распознавания речи</span>
                    <B24SelectMenu
                      :model-value="state.defaultAudioModelId ?? ''"
                      :items="audioOptions"
                      value-key="value"
                      :disabled="busy"
                      class="w-full"
                      @update:model-value="change({ action: 'setAudioModel', id: $event || null }, 'Модель речи сохранена.')"
                    />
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

              <template v-else-if="section === 'license'">
                <B24Card
                  v-if="license"
                  class="space-y-4"
                >
                  <h2 class="font-semibold">
                    {{ licenseLabels[license.mode] }}
                  </h2>
                  <p
                    v-if="!license.required"
                    class="text-sm"
                  >
                    На тестовом стенде функции доступны без лицензии. Для коммерческого использования требуется активация.
                  </p>
                  <p v-if="license.expiresAt">
                    Действительна до {{ new Date(license.expiresAt * 1000).toLocaleDateString('ru-RU') }}
                  </p>
                  <B24FormField
                    label="Лицензионный ключ AI Connect"
                    description="Ключ, полученный при приобретении лицензии на приложение."
                  >
                    <B24Input
                      v-model="licenseKey"
                      type="password"
                      autocomplete="new-password"
                      class="w-full max-w-lg"
                    />
                  </B24FormField>
                  <B24Checkbox
                    v-model="accepted"
                    label="Принимаю лицензионное соглашение"
                  />
                  <a
                    :href="license.agreementUrl"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="text-blue-600 underline"
                  >Читать соглашение</a>
                  <p v-if="license.agreementPending">
                    Доступна новая редакция соглашения {{ license.agreementPending }}. Прочитайте и примите её.
                  </p>
                  <div class="flex flex-wrap gap-2">
                    <B24Button
                      label="Активировать"
                      :disabled="!licenseKey.trim() || !accepted || busy"
                      @click="updateLicense('activate')"
                    />
                    <B24Button
                      v-if="license.agreementPending"
                      label="Принять новую редакцию"
                      :disabled="!accepted || busy"
                      @click="updateLicense('accept')"
                    />
                    <B24Button
                      v-if="license.hasKey"
                      label="Обновить лицензию"
                      color="air-secondary"
                      :disabled="busy"
                      @click="updateLicense('renew')"
                    />
                  </div>
                </B24Card>
                <template v-else>
                  <B24Alert
                    color="air-primary-warning"
                    title="Не удалось загрузить состояние лицензии"
                  />
                  <B24Button
                    label="Повторить"
                    @click="loadExtras"
                  />
                </template>
              </template>
              <template v-else-if="section === 'developer'">
                <B24Card class="space-y-4">
                  <h2 class="font-semibold">
                    Запись запросов BitrixGPT
                  </h2>
                  <p>На разрешённом тестовом портале можно на час включить запись текстов запросов и системных инструкций. Запись работает параллельно с обычной обработкой AI. Тексты могут содержать тестовые данные портала.</p>
                  <p v-if="trace && !trace.available">
                    Запись протокола на этом портале недоступна.
                  </p>
                  <p v-else-if="trace && trace.expiresAt > Date.now()">
                    Запись включена до {{ new Date(trace.expiresAt).toLocaleTimeString('ru-RU') }}
                  </p>
                  <p v-else>
                    Запись выключена.
                  </p>
                  <div class="flex flex-wrap gap-2">
                    <B24Button
                      label="Включить на 60 минут"
                      :disabled="busy || !trace?.available"
                      @click="updateTrace('enable')"
                    />
                    <B24Button
                      label="Выключить запись"
                      color="air-secondary"
                      :disabled="busy || !trace?.available"
                      @click="updateTrace('disable')"
                    />
                    <B24Button
                      label="Обновить"
                      color="air-secondary"
                      @click="loadExtras"
                    />
                    <B24Button
                      label="Очистить журнал"
                      color="air-secondary"
                      :disabled="busy || !trace?.entries.length"
                      @click="updateTrace('clear')"
                    />
                  </div>
                  <B24Accordion
                    v-if="trace?.entries.length"
                    :items="trace.entries.map(entry => ({ ...entry, value: entry.id, label: new Date(entry.at).toLocaleString('ru-RU') + ' · ' + entry.category }))"
                    type="multiple"
                  >
                    <template #body="{ item }">
                      <pre class="whitespace-pre-wrap break-all text-sm">{{ JSON.stringify(item.request, null, 2) }}</pre>
                    </template>
                  </B24Accordion>
                </B24Card>
              </template>
              <template v-else-if="section === 'support'">
                <B24Card class="space-y-4">
                  <h2 class="font-semibold">
                    Разработчик AI Connect
                  </h2>
                  <p>
                    <a
                      href="https://bx-shef.by"
                      target="_blank"
                      rel="noopener noreferrer"
                      class="text-blue-600 underline"
                    >bx-shef.by</a> · <a
                      href="mailto:offer@bx-shef.by"
                      class="text-blue-600 underline"
                    >offer@bx-shef.by</a>
                  </p>
                  <B24FormField
                    label="Опишите проблему"
                    description="При отправке обращения прилагается журнал статусов запросов без их текстов и ключей."
                  >
                    <B24Textarea
                      v-model="supportSummary"
                      :rows="5"
                      :maxlength="2000"
                      class="w-full"
                    />
                  </B24FormField>
                  <p v-if="license?.mode !== 'active'">
                    Для отправки через сервер поддержки требуется активная лицензия. Вы можете связаться с разработчиком по электронной почте.
                  </p>
                  <B24Button
                    label="Отправить обращение"
                    :disabled="busy || !supportSummary.trim() || license?.mode !== 'active' || !license.hasKey"
                    @click="sendSupport"
                  />
                  <B24Alert
                    v-if="supportTicket"
                    color="air-primary-success"
                    :title="'Обращение принято: ' + supportTicket"
                  />
                </B24Card>
              </template>
              <template v-else-if="section === 'diagnostics'">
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
                    <p>{{ job.category === 'call' ? 'Видеозвонок' : job.category === 'audio' ? 'Распознавание речи' : job.scenario ? TEXT_SCENARIOS[job.scenario] : 'Текст' }} · {{ job.model ?? 'Модель ещё не выбрана' }} · Попыток обработки: {{ job.modelAttempts }} · попыток доставки: {{ job.callbackAttempts }}</p>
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
            <PortalFooter :section="section" />
            <B24Button
              color="air-secondary"
              label="Закрыть настройки"
              @click="closeSettings"
            />
          </div>
        </template>
      </B24DashboardPanel>
    </B24DashboardGroup>
  </InPortalGate>
</template>
