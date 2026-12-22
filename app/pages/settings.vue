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
  finishedAt?: number
  totalTokens?: number
  privacyMask?: boolean
  privacyCounts?: Record<string, number>
}

const sections = [
  { id: 'start', label: 'Начало', hint: 'Настройте подключение собственных AI-моделей к порталу.' },
  { id: 'license', label: 'Лицензия', hint: 'Активация AI Connect на этом портале' },
  { id: 'connections', label: 'AI-сервисы и модели', hint: 'Подключите AI-сервисы и выберите модели.' },
  { id: 'scenarios', label: 'Операции BitrixGPT', hint: 'Выберите модели для операций AI в Битрикс24.' },
  { id: 'portal', label: 'Настройки Битрикс24', hint: 'Подключите AI Connect в штатных настройках портала.' },
  { id: 'diagnostics', label: 'Журнал запросов', hint: 'Какие запросы обработаны и вернулся ли ответ в Битрикс24' },
  { id: 'developer', label: 'Разработчикам', hint: 'Исследование реальных запросов BitrixGPT' },
  { id: 'support', label: 'Поддержка', hint: 'Связь с разработчиком AI Connect' }
] as const
type Section = typeof sections[number]['id']
const route = useRoute()
const b24 = useB24()
const api = useApi()
const noteError = ref('')
const open = ref(false)
const config = useRuntimeConfig()
const product = computed(() => productModeEnabled(config.public.productMode))
const section = ref<Section>(sections.find(item => item.id === route.query.section)?.id ?? (route.query.section === 'models' ? 'connections' : 'start'))
const current = computed(() => sections.find(item => item.id === section.value)!)
const nav = computed(() => sections.map(item => ({
  label: item.label, active: item.id === section.value,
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
const audioAvailable = computed(() => {
  const model = state.value?.models.find(item => item.id === state.value?.defaultAudioModelId)
  const selected = state.value?.connections.find(item => item.id === model?.connectionId)
  return Boolean(selected?.hasBaseUrl && selected.hasKey)
})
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
function privacySummary(job: ProductJobSummary): string {
  if (job.privacyMask === false) return 'Выключено'
  if (!job.privacyCounts) return '—'
  return Object.entries(job.privacyCounts).map(([kind, count]) => `${kind.toLowerCase()} × ${count}`).join(', ') || '0'
}
const providerOptions = Object.entries(PROVIDER_PRESETS).map(([value, item]) => ({ value, label: item.name }))
const textOptions = computed(() => [{ value: 'none', label: 'Не выбрана' }, ...textModels.value.map(item => ({ value: item.id, label: item.name }))])
const operationGroups: { title: string, scenarios: TextScenario[] }[] = [
  { title: 'CRM', scenarios: ['crmData', 'crmQuality', 'crmActions'] },
  { title: 'Потоки и сайты', scenarios: ['flows', 'sites'] },
  { title: 'Видеовстречи', scenarios: ['meetings'] }
]
const scenarioOptions = computed(() => [{ value: 'default', label: 'Модель по умолчанию' + (textModels.value.find(item => item.id === state.value?.defaultTextModelId) ? ' (' + textModels.value.find(item => item.id === state.value?.defaultTextModelId)!.name + ')' : '') }, ...textOptions.value.slice(1)])
const audioOptions = computed(() => [{ value: 'none', label: 'Не выбрана' }, ...audioModels.value.map(item => ({ value: item.id, label: item.name }))])
const connectionOptions = computed(() => state.value?.connections.map(item => ({ value: item.id, label: item.name })) ?? [])
const license = ref<{ mode: string, required: boolean, hasKey: boolean, type?: string, agreementUrl: string, agreementReady?: boolean, agreementVersion?: string, agreementPending?: string, expiresAt?: number | null, validUntil?: number }>()
const licenseKey = ref('')
const accepted = ref(false)
const trace = ref<{ available: boolean, expiresAt: number, entries: { id: string, at: number, category: string, request: Record<string, string> }[] }>()
const supportSummary = ref('')
const supportRequestId = ref('')
const supportPendingSummary = ref('')
const supportTicket = ref('')
const licenseLabels: Record<string, string> = { none: 'Лицензия не активирована', active: 'Лицензия действительна', expired: 'Срок лицензии истёк', invalid: 'Сертификат недействителен' }
const licenseLabel = computed(() => license.value?.mode === 'active' && license.value.type === 'trial'
  ? 'Пробная лицензия действительна'
  : license.value ? licenseLabels[license.value.mode] : 'Состояние неизвестно')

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
    license.value = await api.post<NonNullable<typeof license.value>>('/api/settings/license', { action, key: licenseKey.value, accepted: accepted.value, agreementVersion: license.value?.agreementVersion })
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

const connectionEditor = ref(false)
const modelEditor = ref(false)
const connection = reactive({ id: '', name: 'DeepSeek', provider: 'deepseek' as ProviderKind, baseUrl: PROVIDER_PRESETS.deepseek.baseUrl as string, key: '' })
const model = reactive({ id: '', connectionId: '', name: '', model: '' })
const editedConnection = computed(() => state.value?.connections.find(item => item.id === connection.id))
const modelConnection = computed(() => state.value?.connections.find(item => item.id === model.connectionId))
const modelPresets = computed<readonly string[]>(() => {
  const selected = state.value?.connections.find(item => item.id === model.connectionId)
  return selected ? PROVIDER_PRESETS[selected.provider].models : []
})

function chooseProvider() {
  connection.baseUrl = PROVIDER_PRESETS[connection.provider].baseUrl
  connection.key = ''
  if (!connection.id) connection.name = PROVIDER_PRESETS[connection.provider].name
}

function editConnection(item?: ConnectionView) {
  connectionEditor.value = true
  modelEditor.value = false
  Object.assign(connection, item ? { ...item, key: '' } : { id: '', name: 'DeepSeek', provider: 'deepseek', baseUrl: PROVIDER_PRESETS.deepseek.baseUrl, key: '' })
  if (item?.baseUrl.includes('…')) connection.baseUrl = ''
  void nextTick(() => document.getElementById('connection-editor')?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
}

function editModel(item?: ModelView) {
  modelEditor.value = true
  connectionEditor.value = false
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
    void api.post('/api/settings/note', {}).catch((error) => {
      noteError.value = error instanceof Error ? error.message : 'Не удалось установить справку Note.'
    })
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
    connectionEditor.value = false
    connection.key = ''
    connection.baseUrl = ''
    if (selected && (!savedId || !state.value?.models.some(item => item.connectionId === selected.id))) {
      editModel()
      model.connectionId = selected.id
      goToModel()
    }
  }
}

async function saveModel() {
  if (await change({ action: 'saveModel', id: model.id || undefined, connectionId: model.connectionId, name: model.name || model.model, model: model.model }, 'Модель сохранена. Теперь можно назначить её в настройках BitrixGPT.')) modelEditor.value = false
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

const configuredModelLabel = (item: ModelView) => item.category === 'audio' ? 'Распознавание речи' : item.category === 'file' ? 'Документы и изображения' : 'Текстовые операции'
const goToModel = async () => {
  await nextTick()
  document.getElementById('model-editor')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}
function addModel(connectionId: string) {
  editModel()
  model.connectionId = connectionId
  void goToModel()
}
async function openPortalSettings() {
  const frame = b24.getOrThrow()
  await extraAction(async () => {
    await frame.slider.openPath(frame.slider.getUrl('/settings/configs/'), 1200)
    await loadEngine()
  })
}
const nextSection = computed<Section>(() => {
  if (!license.value || (license.value.required && license.value.mode !== 'active')) return 'license'
  if (!state.value?.models.some(item => item.category === 'text' && item.test?.ok)) return 'connections'
  if (!state.value.defaultTextModelId) return 'scenarios'
  if (registrationState.value !== 'ok') return 'portal'
  return 'diagnostics'
})
const jobFilter = ref('all')
const journalError = ref('')
const refreshingJobs = ref(false)
const jobOptions = [{ value: 'all', label: 'Все запросы' }, { value: 'active', label: 'В обработке' }, { value: 'success', label: 'Доставлены' }, { value: 'error', label: 'Ошибки' }]
const filteredJobs = computed(() => jobs.value.filter(job => jobFilter.value === 'all'
  || (jobFilter.value === 'active' && !['failed', 'delivered'].includes(job.state))
  || (jobFilter.value === 'success' && job.state === 'delivered' && job.outcome === 'success')
  || (jobFilter.value === 'error' && (job.state === 'failed' || job.outcome === 'error'))))
async function refreshJobs() {
  if (busy.value || refreshingJobs.value || !state.value) return
  refreshingJobs.value = true
  journalError.value = ''
  try {
    const result = await api.get<{ jobs: ProductJobSummary[] }>('/api/settings/engine', 5000)
    jobs.value = result.jobs
  } catch {
    journalError.value = 'Не удалось обновить журнал.'
  } finally { refreshingJobs.value = false }
}
let journalTimer: ReturnType<typeof setInterval> | undefined
watch(section, (value) => {
  if (journalTimer) clearInterval(journalTimer)
  if (value === 'diagnostics') {
    void refreshJobs()
    journalTimer = setInterval(() => {
      void refreshJobs()
    }, 5000)
  }
})
onUnmounted(() => {
  if (journalTimer) clearInterval(journalTimer)
})

onMounted(async () => {
  await load()
  if (section.value === 'diagnostics' && !journalTimer) {
    journalTimer = setInterval(() => {
      void refreshJobs()
    }, 5000)
  }
})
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
        :default-size="240"
        :resizable="false"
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
          <PortalFooter build-only />
        </template>
      </B24DashboardSidebar>
      <B24DashboardPanel
        id="settings"
        :b24ui="{ root: 'min-h-0', body: 'min-h-0' }"
      >
        <template #header>
          <B24DashboardNavbar :title="current.label">
            <template #right>
              <PortalFooter
                :section="section"
                help-only
              />
            </template>
          </B24DashboardNavbar>
        </template>
        <template #body>
          <div class="w-full min-w-0 p-4 sm:p-6 space-y-4">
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
              v-if="noteError"
              color="air-primary-warning"
              :title="noteError"
            />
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
              <template v-if="section === 'start'">
                <B24Card class="space-y-4">
                  <div class="grid gap-4 sm:grid-cols-2">
                    <div>
                      <h2 class="font-semibold">
                        1. Лицензия
                      </h2><p>{{ licenseLabel }}</p>
                    </div>
                    <div>
                      <h2 class="font-semibold">
                        2. AI-сервисы и модели
                      </h2><p>Подключений: {{ state.connections.length }} · моделей: {{ state.models.length }}</p>
                    </div>
                    <div>
                      <h2 class="font-semibold">
                        3. Операции BitrixGPT
                      </h2><p>{{ textModels.find(item => item.id === state?.defaultTextModelId)?.name || 'Основная модель не выбрана' }}</p>
                    </div>
                    <div>
                      <h2 class="font-semibold">
                        4. Настройки Битрикс24
                      </h2><p>{{ registrationLabels[registrationState] }}</p>
                    </div>
                  </div>
                  <B24Button
                    :label="nextSection === 'diagnostics' ? 'Открыть журнал' : 'Продолжить настройку'"
                    @click="section = nextSection"
                  />
                </B24Card>
              </template>
              <template v-else-if="section === 'connections'">
                <B24Card>
                  <B24Checkbox
                    :model-value="state.privacyMask"
                    label="Скрывать личные данные в тексте перед отправкой модели"
                    :disabled="busy"
                    @update:model-value="change({ action: 'setPrivacyMask', enabled: $event }, 'Настройка маскирования сохранена.')"
                  />
                  <p class="text-sm text-(--ui-color-base-2)">
                    Подменяет распознанные имена, телефоны, адреса и другие личные данные метками. Исходные значения восстанавливаются в ответе. При отключении текст отправляется выбранному провайдеру без подмены. Аудиозаписи и файлы эта настройка не изменяет.
                  </p>
                </B24Card>
                <B24Button
                  label="Добавить AI-сервис"
                  :disabled="busy"
                  @click="editConnection()"
                />
                <B24Alert
                  v-if="!state.connections.length && !connectionEditor"
                  color="air-primary-warning"
                  title="Подключите первый AI-сервис"
                />
                <div
                  v-if="state.connections.length"
                  class="grid gap-3"
                >
                  <B24Card
                    v-for="service in state.connections"
                    :key="service.id"
                  >
                    <div class="flex flex-wrap items-center justify-between gap-3">
                      <div class="min-w-0">
                        <h2 class="font-semibold">
                          {{ service.name }}
                        </h2>
                        <p class="text-sm break-all text-(--ui-color-base-2)">
                          Адрес API: {{ service.baseUrl || 'не настроен' }}
                        </p>
                        <p class="text-sm">
                          {{ service.hasKey ? 'API-ключ сохранён' : 'API-ключ отсутствует' }}
                        </p>
                      </div>
                      <div class="flex gap-2">
                        <B24Button
                          color="air-secondary"
                          label="Изменить подключение"
                          :disabled="busy"
                          @click="editConnection(service)"
                        />
                        <B24Button
                          color="air-secondary"
                          label="Удалить"
                          :disabled="busy"
                          @click="removeConnection(service)"
                        />
                      </div>
                    </div>
                    <div class="mt-4 space-y-2">
                      <p
                        v-if="!state.models.some(model => model.connectionId === service.id)"
                        class="text-sm"
                      >
                        Модели ещё не добавлены.
                      </p>
                      <div
                        v-for="item in state.models.filter(model => model.connectionId === service.id)"
                        :key="item.id"
                        class="border-t border-(--ui-color-base-4) py-3"
                      >
                        <div class="flex flex-wrap items-center justify-between gap-3">
                          <div>
                            <h2 class="font-semibold">
                              {{ item.name }}
                            </h2>
                            <p class="text-sm text-(--ui-color-base-2)">
                              {{ configuredModelLabel(item) }}
                            </p>
                            <p class="text-sm">
                              {{ item.id === state.defaultTextModelId ? 'Модель текста по умолчанию · ' : '' }}{{ item.id === state.defaultAudioModelId ? 'Модель речи по умолчанию · ' : '' }}{{ item.test ? (item.test.ok ? 'Проверена' : 'Ошибка проверки') : 'Не проверена' }}
                            </p>
                            <p
                              v-if="item.test"
                              class="text-xs text-(--ui-color-base-2)"
                            >
                              {{ item.test.message }} · {{ new Date(item.test.at).toLocaleString('ru-RU') }}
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
                              label="Изменить модель"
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
                      </div>
                      <B24Button
                        label="Добавить модель"
                        color="air-secondary"
                        :disabled="busy"
                        @click="addModel(service.id)"
                      />
                    </div>
                  </B24Card>
                </div>
                <B24Card
                  v-if="connectionEditor"
                  id="connection-editor"
                >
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
                        :key="connection.id || 'new'"
                        v-model="connection.provider"
                        :items="providerOptions"
                        :disabled="!!connection.id || busy"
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
                      class="block space-y-1"
                    ><span>Адрес API</span><B24Input
                      v-model="connection.baseUrl"
                      :required="!editedConnection?.hasBaseUrl"
                      :placeholder="editedConnection?.hasBaseUrl ? 'Адрес сохранён; введите новый для замены' : 'https://example.org/v1'"
                      class="w-full"
                      data-testid="connection-url"
                    /><span class="block text-sm text-(--ui-color-base-2)">Базовый адрес API до {{ connection.provider === 'standAsr' ? '/audio/transcriptions' : connection.provider === 'standExtract' ? '/extract' : '/chat/completions' }}. Можно задать свой сервер, в том числе доступный по локальной Docker-сети адрес, разрешённый оператором AI Connect. При замене адреса введите API-ключ заново.</span></label>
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
                        @click="connectionEditor = false; connection.key = ''"
                      />
                    </div>
                  </form>
                </B24Card>
                <B24Alert
                  v-if="lastTest"
                  :color="lastTest.ok ? 'air-primary-success' : 'air-primary-alert'"
                  :title="lastTest.ok ? 'Модель ответила' : 'Проверка не прошла'"
                  :description="lastTest.message"
                />
                <B24Card
                  v-if="modelEditor && state.connections.length"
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
                      :disabled="true"
                      value-key="value"
                      :search-input="false"
                      class="w-full"
                    /></label>
                    <B24Button
                      v-if="modelConnection"
                      label="Изменить адрес API и ключ"
                      color="air-secondary"
                      :disabled="busy"
                      @click="editConnection(modelConnection)"
                    />
                    <B24FormField
                      v-if="modelPresets.length"
                      label="Рекомендуемые модели"
                      description="Выберите готовый вариант. Для своей модели откройте дополнительные настройки."
                    >
                      <B24SelectMenu
                        :model-value="model.model"
                        :items="[...modelPresets]"
                        :search-input="false"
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
                        @click="modelEditor = false"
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
                    <p>Выберите сервис, укажите ключ и сохраните модель. Затем вернитесь сюда, чтобы назначить её операциям BitrixGPT.</p>
                    <B24Button
                      label="Подключить AI-сервис"
                      color="air-secondary"
                      @click="section = 'connections'"
                    />
                  </template>
                </B24Alert>
                <B24Card>
                  <h2 class="font-semibold mb-3">
                    Основная текстовая модель
                  </h2>
                  <label class="block space-y-1 max-w-lg"><span>Модель</span><B24SelectMenu
                    :model-value="state.defaultTextModelId ?? 'none'"
                    :items="textOptions"
                    :search-input="false"
                    value-key="value"
                    :disabled="busy"
                    class="w-full"
                    @update:model-value="change({ action: 'setDefaultModel', id: $event === 'none' || $event === 'default' ? null : $event }, 'Модель по умолчанию сохранена.')"
                  /></label>
                  <B24Accordion
                    class="mt-5"
                    :items="operationGroups.map(group => ({ ...group, label: group.title, value: group.title }))"
                    type="multiple"
                  >
                    <template #body="{ item }">
                      <div class="grid gap-4">
                        <B24FormField
                          v-for="scenario in item.scenarios"
                          :key="scenario"
                          :label="TEXT_SCENARIOS[scenario]"
                        >
                          <B24SelectMenu
                            :model-value="state.textRoutes?.[scenario] ?? 'default'"
                            :items="scenarioOptions"
                            :search-input="false"
                            value-key="value"
                            :disabled="busy"
                            class="w-full"
                            @update:model-value="change({ action: 'setScenarioModel', scenario, id: $event === 'default' ? null : $event }, 'Модель операции сохранена.')"
                          />
                        </B24FormField>
                      </div>
                    </template>
                  </B24Accordion>
                </B24Card>
                <B24Card>
                  <h2 class="font-semibold mb-3">
                    Распознавание речи
                  </h2>
                  <label class="block space-y-1 max-w-lg">
                    <span>Сервис распознавания речи</span>
                    <B24SelectMenu
                      :model-value="state.defaultAudioModelId ?? 'none'"
                      :items="audioOptions"
                      :search-input="false"
                      value-key="value"
                      :disabled="busy"
                      class="w-full"
                      @update:model-value="change({ action: 'setAudioModel', id: $event === 'none' || $event === 'default' ? null : $event }, 'Модель речи сохранена.')"
                    />
                  </label>
                  <p class="mt-3 text-sm">
                    Для видеовстреч используется выбранная модель распознавания речи; для резюме — текстовая модель операции «Видеовстречи».
                  </p>
                </B24Card>
              </template>

              <template v-else-if="section === 'portal'">
                <B24Card class="space-y-3">
                  <h2 class="font-semibold">
                    Текст
                  </h2>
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
                <B24Card class="space-y-3">
                  <h2 class="font-semibold">
                    Речь и видеозвонки
                  </h2>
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
                <B24Card class="space-y-3">
                  <h2 class="font-semibold">
                    Выбор AI в Битрикс24
                  </h2>
                  <p>Откройте раздел AI в настройках портала и выберите зарегистрированный AI Connect. Затем выполните запрос и проверьте его в журнале.</p>
                  <B24Button
                    label="Открыть настройки Битрикс24"
                    :disabled="busy"
                    @click="openPortalSettings"
                  />
                  <B24Button
                    label="Открыть журнал"
                    color="air-secondary"
                    @click="section = 'diagnostics'"
                  />
                </B24Card>
              </template>

              <template v-else-if="section === 'license'">
                <B24Card
                  v-if="license"
                  class="space-y-4"
                >
                  <h2 class="font-semibold">
                    {{ licenseLabel }}
                  </h2>
                  <p
                    v-if="!license.required"
                    class="text-sm"
                  >
                    На тестовом стенде функции доступны без лицензии. Для коммерческого использования требуется активация.
                  </p>
                  <p v-if="license.expiresAt">
                    Лицензионный период до {{ new Date(license.expiresAt * 1000).toLocaleDateString('ru-RU') }}
                  </p>
                  <p
                    v-if="license.validUntil && (!license.expiresAt || license.validUntil < license.expiresAt)"
                    class="text-sm"
                  >
                    Сертификат действителен до {{ new Date(license.validUntil * 1000).toLocaleDateString('ru-RU') }}
                  </p>
                  <p v-if="license.hasKey">
                    Лицензионный ключ сохранён в зашифрованном виде. Для замены введите новый ключ.
                  </p>
                  <B24FormField
                    label="Лицензионный ключ AI Connect"
                    :description="license.hasKey ? 'Ввод нового ключа нужен только при замене лицензии.' : 'Ключ, полученный при приобретении лицензии на приложение.'"
                  >
                    <B24Input
                      v-model="licenseKey"
                      type="password"
                      autocomplete="new-password"
                      :placeholder="license.hasKey ? 'Ключ сохранён' : 'Введите лицензионный ключ'"
                      class="w-full max-w-lg"
                    />
                  </B24FormField>
                  <B24Checkbox
                    v-model="accepted"
                    :disabled="!license.agreementReady"
                    :label="license.agreementVersion ? 'Принимаю соглашение от ' + license.agreementVersion : 'Принимаю лицензионное соглашение'"
                  />
                  <a
                    :href="license.agreementUrl"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="text-blue-600 underline"
                  >Читать соглашение</a>
                  <B24Alert
                    v-if="!license.agreementReady"
                    color="air-primary-warning"
                    title="Лицензионные документы пока недоступны. Повторите позже или обратитесь в поддержку."
                  />
                  <p v-if="license.agreementPending">
                    Доступна новая редакция соглашения {{ license.agreementPending }}. Прочитайте и примите её.
                  </p>
                  <div class="flex flex-wrap gap-2">
                    <B24Button
                      label="Активировать"
                      :disabled="!licenseKey.trim() || !accepted || !license.agreementReady || busy"
                      @click="updateLicense('activate')"
                    />
                    <B24Button
                      v-if="license.agreementPending"
                      label="Принять новую редакцию"
                      :disabled="!accepted || !license.agreementReady || busy"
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
                  <p>Администратор может на 60 минут включить запись запросов AI Connect этого портала. Запись может содержать данные сотрудников и клиентов. Просматривайте и удаляйте записи после диагностики.</p>
                  <p v-if="trace && !trace.available">
                    Не удалось подтвердить установку портала.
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
                  <B24Button
                    label="Отправить обращение"
                    :disabled="busy || !supportSummary.trim()"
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
                <B24Card class="space-y-4">
                  <div class="flex flex-wrap items-center justify-between gap-3">
                    <B24SelectMenu
                      v-model="jobFilter"
                      :items="jobOptions"
                      value-key="value"
                      :search-input="false"
                    />
                    <B24Button
                      label="Обновить"
                      color="air-secondary"
                      @click="refreshJobs"
                    />
                  </div>
                  <p class="text-sm">
                    Здесь видны запросы, поступившие на AI Connect. Запросы автоматически обновляются каждые 5 секунд.
                  </p>
                  <B24Alert
                    v-if="journalError"
                    color="air-primary-warning"
                    :title="journalError"
                  />
                  <p
                    v-if="!filteredJobs.length"
                    class="text-sm"
                  >
                    Нет запросов по выбранному фильтру. Проверьте выбор AI Connect в настройках портала.
                  </p>
                  <div
                    v-else
                    class="overflow-x-auto"
                  >
                    <table class="w-full text-sm text-left">
                      <thead>
                        <tr class="border-b border-(--ui-color-base-4)">
                          <th class="p-2">
                            Время
                          </th><th class="p-2">
                            Операция
                          </th><th class="p-2">
                            Модель
                          </th><th class="p-2">
                            Состояние
                          </th><th class="p-2">
                            Токены
                          </th><th class="p-2">
                            Маскирование
                          </th><th class="p-2">
                            Подробности
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr
                          v-for="job in filteredJobs"
                          :key="job.id"
                          class="border-b border-(--ui-color-base-4)"
                        >
                          <td class="p-2">
                            {{ new Date(job.createdAt).toLocaleString('ru-RU') }}
                          </td>
                          <td class="p-2">
                            {{ job.category === 'call' ? 'Видеозвонок' : job.category === 'audio' ? 'Распознавание речи' : job.scenario ? TEXT_SCENARIOS[job.scenario] : 'Текст' }}
                          </td>
                          <td class="p-2">
                            {{ job.model ?? '—' }}
                          </td>
                          <td class="p-2">
                            {{ jobLabels[job.state] }}{{ job.outcome === 'error' ? ' · ошибка модели' : '' }}
                          </td>
                          <td class="p-2">
                            {{ job.totalTokens ?? '—' }}
                          </td>
                          <td class="p-2">
                            {{ privacySummary(job) }}
                          </td>
                          <td class="p-2">
                            <B24Accordion :items="[{ label: 'Подробнее' }]">
                              <template #body>
                                <p>ID: {{ job.id }}</p><p>Попыток обработки: {{ job.modelAttempts }} · доставки: {{ job.callbackAttempts }}</p><p v-if="job.finishedAt">
                                  Длительность: {{ Math.max(0, (job.finishedAt - job.createdAt) / 1000).toFixed(1) }} с
                                </p><p v-if="job.totalTokens !== undefined">
                                  Токенов: {{ job.totalTokens }}
                                </p><p v-if="job.status">
                                  HTTP: {{ job.status }}
                                </p><p v-if="job.trackCount">
                                  Дорожек: {{ job.trackCount }}
                                </p>
                              </template>
                            </B24Accordion>
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </B24Card>
              </template>
            </template>
          </div>
        </template>
      </B24DashboardPanel>
    </B24DashboardGroup>
  </InPortalGate>
</template>
