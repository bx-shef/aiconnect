<script setup lang="ts">
import PortalFooter from '~/components/PortalFooter.vue'
import CopyButton from '~/components/CopyButton.vue'
import SettingsCard from '~/components/SettingsCard.vue'
import SettingsRow from '~/components/SettingsRow.vue'
import { PROVIDER_PRESETS, productModeEnabled, type ConnectionView, type ModelView, type ModelTest, type ProductSettingsView, type ProviderKind } from '#shared/productSettings'
import { engineState, executeRegistrationPlan, parseEngineList, registerPlan, unregisterPlan, type EngineRecord, type SpyEngine } from '~/utils/spy'
import { JOB_FAILURE_LABELS, MISSING_USER_COMMAND_MESSAGE, TEXT_SCENARIOS, siteStructureViolationLabel, type JobFailureReason, type ScenarioPrompt, type SiteStructureRejection, type TextScenario } from '#shared/productScenarios'
import { SETTINGS_SECTIONS as sections, type SettingsSection as Section } from '~/utils/settingsSections'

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
  promptCode?: ScenarioPrompt
  category?: 'text' | 'audio' | 'call'
  trackCount?: number
  trackFallback?: boolean
  emotionModel?: string
  emotionStatus?: 'fallback' | 'labeled'
  finishedAt?: number
  totalTokens?: number
  privacyMask?: boolean
  privacyCounts?: Record<string, number>
  failureReason?: JobFailureReason
  siteStructureRejections?: SiteStructureRejection[]
  siteNavigationNormalized?: boolean
}

const route = useRoute()
const b24 = useB24()
const api = useApi()
const router = useRouter()
const toast = useToast()
const portalDomain = ref('')
const inSettingsSlider = ref(false)
const noteError = ref('')
const open = ref(false)
const config = useRuntimeConfig()
const product = computed(() => productModeEnabled(config.public.productMode))
const section = ref<Section>(sections.find(item => item.id === route.query.section)?.id ?? (route.query.section === 'models' ? 'connections' : 'start'))
const current = computed(() => sections.find(item => item.id === section.value)!)
const nav = computed(() => sections.map(item => ({
  label: item.label, icon: item.icon, active: item.id === section.value,
  onSelect: () => {
    section.value = item.id
    open.value = false
  }
})))

const state = ref<ProductSettingsView>()
const loading = ref(true)
const busy = ref(false)
const error = ref('')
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
const license = ref<{ mode: string, required: boolean, hasKey: boolean, type?: string, fingerprint?: string, renewedAt?: number, agreementUrl: string, agreementReady?: boolean, agreementVersion?: string, agreementPending?: string, expiresAt?: number | null, validUntil?: number }>()
const licenseKey = ref('')
const accepted = ref(false)
const replaceLicense = ref(false)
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
    replaceLicense.value = false
    toast.add({ title: 'Лицензия обновлена', icon: 'i-bx24-outline-circle-check' })
  })
}

function cancelLicenseReplacement() {
  replaceLicense.value = false
  licenseKey.value = ''
  accepted.value = false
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
    const frame = b24.getOrThrow()
    frame.parent.setTitle('AI Connect — настройки')
    inSettingsSlider.value = b24.sliderPlace() === 'aiconnect-settings'
    const auth = frame.auth.getAuthData()
    portalDomain.value = auth ? auth.domain.replace(/^https?:\/\//, '') : ''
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
  try {
    state.value = await api.post<ProductSettingsView>('/api/settings', body)
    lastTest.value = undefined
    toast.add({ title: message, icon: 'i-bx24-outline-circle-check' })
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
const jobSearch = ref('')
const jobCategory = ref('all')
const expandedJobId = ref('')
const journalError = ref('')
const refreshingJobs = ref(false)
const jobOptions = [{ value: 'all', label: 'Все запросы' }, { value: 'active', label: 'В обработке' }, { value: 'success', label: 'Доставлены' }, { value: 'error', label: 'Ошибки' }]
const jobCategories = [{ value: 'all', label: 'Все категории' }, { value: 'text', label: 'Текст' }, { value: 'audio', label: 'Распознавание речи' }, { value: 'call', label: 'Видеозвонок' }]
const filteredJobs = computed(() => {
  const query = jobSearch.value.trim().toLowerCase()
  return jobs.value.filter(job => (jobCategory.value === 'all' || job.category === jobCategory.value)
    && (!query || job.id.toLowerCase().includes(query) || job.model?.toLowerCase().includes(query))
    && (jobFilter.value === 'all'
      || (jobFilter.value === 'active' && !['failed', 'delivered'].includes(job.state))
      || (jobFilter.value === 'success' && job.state === 'delivered' && job.outcome === 'success')
      || (jobFilter.value === 'error' && (job.state === 'failed' || job.outcome === 'error'))))
})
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
  if (state.value) {
    error.value = ''
    lastTest.value = undefined
    cancelLicenseReplacement()
  }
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
        :toggle="{ label: 'Закрыть меню' }"
        class="border-e border-(--ui-color-divider-less)"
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
        :b24ui="{ root: 'min-h-0', body: 'min-h-0 p-4 pt-0 bg-(--air-theme-bg-color)' }"
      >
        <template #header>
          <B24DashboardNavbar
            :title="current.label"
            :toggle="{ label: 'Разделы' }"
          >
            <template #right>
              <span class="hidden text-sm text-(--ui-color-base-3) sm:inline">{{ portalDomain }}</span>
              <B24Button
                v-if="!inSettingsSlider"
                label="К главной"
                size="sm"
                color="air-tertiary"
                @click="router.push('/app')"
              />
              <PortalFooter
                :section="section"
                help-only
              />
            </template>
          </B24DashboardNavbar>
        </template>
        <template #body>
          <div class="flex min-w-0 max-w-full flex-col gap-4">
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
            <B24Button
              v-if="!loading && !state && error"
              label="Повторить"
              @click="load"
            />

            <template v-if="!loading && state">
              <template v-if="section === 'start'">
                <SettingsCard title="Этапы настройки">
                  <SettingsRow label="1. Лицензия">
                    <div class="flex flex-wrap items-center justify-between gap-2">
                      <span>{{ licenseLabel }}</span>
                      <B24Button
                        label="Открыть"
                        color="air-secondary"
                        size="sm"
                        @click="section = 'license'"
                      />
                    </div>
                  </SettingsRow>
                  <SettingsRow label="2. AI-сервисы и модели">
                    <div class="flex flex-wrap items-center justify-between gap-2">
                      <span>Подключений: {{ state.connections.length }} · моделей: {{ state.models.length }}</span>
                      <B24Button
                        label="Открыть"
                        color="air-secondary"
                        size="sm"
                        @click="section = 'connections'"
                      />
                    </div>
                  </SettingsRow>
                  <SettingsRow label="3. Операции BitrixGPT">
                    <div class="flex flex-wrap items-center justify-between gap-2">
                      <span>{{ textModels.find(item => item.id === state?.defaultTextModelId)?.name || 'Основная модель не выбрана' }}</span>
                      <B24Button
                        label="Открыть"
                        color="air-secondary"
                        size="sm"
                        @click="section = 'scenarios'"
                      />
                    </div>
                  </SettingsRow>
                  <SettingsRow label="4. Настройки Битрикс24">
                    <div class="flex flex-wrap items-center justify-between gap-2">
                      <span>{{ registrationLabels[registrationState] }}</span>
                      <B24Button
                        label="Открыть"
                        color="air-secondary"
                        size="sm"
                        @click="section = 'portal'"
                      />
                    </div>
                  </SettingsRow>
                </SettingsCard>
                <div>
                  <B24Button
                    :label="nextSection === 'diagnostics' ? 'Открыть журнал' : 'Продолжить настройку'"
                    color="air-primary"
                    @click="section = nextSection"
                  />
                </div>
              </template>
              <template v-else-if="section === 'connections'">
                <SettingsCard title="Защита личных данных">
                  <SettingsRow
                    label="Маскирование текста"
                    hint="Распознанные имена, телефоны, адреса и другие личные данные заменяются метками и восстанавливаются в ответе. Аудиозаписи и файлы не изменяются."
                  >
                    <B24Checkbox
                      :model-value="state.privacyMask"
                      label="Скрывать личные данные перед отправкой"
                      :disabled="busy"
                      @update:model-value="change({ action: 'setPrivacyMask', enabled: $event }, 'Настройка маскирования сохранена.')"
                    />
                    <p
                      v-if="!state.privacyMask"
                      class="mt-2 text-sm text-(--ui-color-base-2)"
                    >
                      Текст отправляется выбранному провайдеру без маскирования.
                    </p>
                  </SettingsRow>
                </SettingsCard>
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
                  <SettingsCard
                    v-for="service in state.connections"
                    :key="service.id"
                    :title="service.name"
                    :hint="service.hasKey ? 'API-ключ сохранён' : 'API-ключ отсутствует'"
                  >
                    <SettingsRow label="Адрес API">
                      <div class="flex flex-wrap gap-2">
                        <B24Input
                          :model-value="service.baseUrl || 'Не настроен'"
                          readonly
                          aria-label="Адрес API"
                          class="w-full min-w-0 basis-full font-mono"
                        />
                        <CopyButton
                          v-if="service.baseUrl && !service.baseUrl.includes('…')"
                          :value="service.baseUrl"
                        />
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
                    </SettingsRow>
                    <div class="space-y-2 py-4">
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
                  </SettingsCard>
                </div>
                <SettingsCard
                  v-if="connectionEditor"
                  id="connection-editor"
                  :title="connection.id ? 'Изменить подключение' : 'Подключить AI-сервис'"
                >
                  <form
                    class="divide-y divide-(--ui-color-divider-less)"
                    @submit.prevent="saveConnection"
                  >
                    <SettingsRow label="AI-сервис">
                      <B24SelectMenu
                        :key="connection.id || 'new'"
                        v-model="connection.provider"
                        :items="providerOptions"
                        :disabled="!!connection.id || busy"
                        value-key="value"
                        :search-input="false"
                        class="w-full"
                        aria-label="AI-сервис"
                        data-testid="provider-select"
                        @update:model-value="chooseProvider"
                      />
                    </SettingsRow>
                    <SettingsRow label="Название подключения">
                      <B24Input
                        v-model="connection.name"
                        required
                        class="w-full"
                        aria-label="Название подключения"
                        data-testid="connection-name"
                      />
                    </SettingsRow>
                    <SettingsRow
                      label="Адрес API"
                      :hint="'Базовый адрес до ' + (connection.provider === 'standAsr' ? '/audio/transcriptions' : connection.provider === 'standExtract' ? '/extract' : '/chat/completions') + '. Собственный адрес должен быть доступен и разрешён сервером AI Connect.'"
                    >
                      <div class="flex flex-wrap gap-2">
                        <B24Input
                          v-model="connection.baseUrl"
                          :required="!editedConnection?.hasBaseUrl"
                          :placeholder="editedConnection?.hasBaseUrl ? 'Адрес сохранён; введите новый для замены' : 'https://example.org/v1'"
                          class="min-w-0 flex-1 basis-48"
                          aria-label="Адрес API"
                          data-testid="connection-url"
                        />
                        <CopyButton
                          v-if="connection.baseUrl === PROVIDER_PRESETS[connection.provider].baseUrl && connection.baseUrl"
                          :value="connection.baseUrl"
                        />
                      </div>
                    </SettingsRow>
                    <SettingsRow
                      label="API-ключ"
                      hint="Ключ хранится зашифрованным. При замене адреса введите ключ заново."
                    >
                      <B24Input
                        v-model="connection.key"
                        type="password"
                        autocomplete="new-password"
                        aria-label="API-ключ"
                        :placeholder="editedConnection?.hasKey ? 'Ключ сохранён; введите новый для замены' : 'Введите API-ключ'"
                        class="w-full"
                        data-testid="connection-key"
                      />
                    </SettingsRow>
                    <div class="flex flex-wrap gap-2 pt-4">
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
                        @click="connectionEditor = false; connection.key = ''; connection.baseUrl = ''"
                      />
                    </div>
                  </form>
                </SettingsCard>
                <B24Alert
                  v-if="lastTest"
                  :color="lastTest.ok ? 'air-primary-success' : 'air-primary-alert'"
                  :title="lastTest.ok ? 'Модель ответила' : 'Проверка не прошла'"
                  :description="lastTest.message"
                />
                <SettingsCard
                  v-if="modelEditor && state.connections.length"
                  id="model-editor"
                  :title="model.id ? 'Изменить модель' : 'Выбрать модель AI-сервиса'"
                >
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
                </SettingsCard>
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
                <SettingsCard title="Основная текстовая модель">
                  <SettingsRow label="Модель">
                    <B24SelectMenu
                      :model-value="state.defaultTextModelId ?? 'none'"
                      :items="textOptions"
                      :search-input="false"
                      value-key="value"
                      :disabled="busy"
                      aria-label="Основная текстовая модель"
                      class="w-full"
                      @update:model-value="change({ action: 'setDefaultModel', id: $event === 'none' || $event === 'default' ? null : $event }, 'Модель по умолчанию сохранена.')"
                    />
                  </SettingsRow>
                </SettingsCard>
                <SettingsCard
                  v-for="group in operationGroups"
                  :key="group.title"
                  :title="group.title"
                  collapsed
                >
                  <SettingsRow
                    v-for="scenario in group.scenarios"
                    :key="scenario"
                    :label="TEXT_SCENARIOS[scenario]"
                  >
                    <B24SelectMenu
                      :model-value="state.textRoutes?.[scenario] ?? 'default'"
                      :items="scenarioOptions"
                      :search-input="false"
                      value-key="value"
                      :disabled="busy"
                      :aria-label="TEXT_SCENARIOS[scenario]"
                      class="w-full"
                      @update:model-value="change({ action: 'setScenarioModel', scenario, id: $event === 'default' ? null : $event }, 'Модель операции сохранена.')"
                    />
                  </SettingsRow>
                </SettingsCard>
                <SettingsCard title="Распознавание речи">
                  <SettingsRow
                    label="Модель распознавания речи"
                    hint="Для видеовстреч используется эта модель, для резюме — текстовая модель операции «Видеовстречи»."
                  >
                    <B24SelectMenu
                      :model-value="state.defaultAudioModelId ?? 'none'"
                      :items="audioOptions"
                      :search-input="false"
                      value-key="value"
                      :disabled="busy"
                      aria-label="Модель распознавания речи"
                      class="w-full"
                      @update:model-value="change({ action: 'setAudioModel', id: $event === 'none' || $event === 'default' ? null : $event }, 'Модель речи сохранена.')"
                    />
                  </SettingsRow>
                  <SettingsRow
                    v-if="state.ser"
                    label="Анализ эмоций"
                    hint="Для голосовых сообщений и видеокружков. Выключение сохраняет только расшифровку речи."
                  >
                    <B24SelectMenu
                      :model-value="state.ser.mode"
                      :items="[
                        { label: 'Только расшифровка', value: 'off' },
                        { label: 'Эмоции по тексту', value: 'text' },
                        ...(state.ser.mode === 'ser' ? [{ label: 'Эмоции по звуку (эксперимент)', value: 'ser' }] : [])
                      ]"
                      :search-input="false"
                      value-key="value"
                      :disabled="busy"
                      aria-label="Анализ эмоций"
                      class="w-full"
                      @update:model-value="change({ action: 'setEmotionMode', mode: $event }, 'Режим анализа эмоций сохранён.')"
                    />
                  </SettingsRow>
                </SettingsCard>
              </template>

              <template v-else-if="section === 'portal'">
                <SettingsCard
                  title="Текст"
                  hint="Зарегистрируйте движок, затем выберите «AI Connect — текст» в штатных настройках BitrixGPT."
                >
                  <div class="space-y-3 py-2">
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
                </SettingsCard>
                <SettingsCard
                  title="Распознавание речи"
                  hint="Распознавание отправляет аудиофайл на настроенный сервер. Анализ эмоций настраивается в разделе «Операции BitrixGPT»."
                >
                  <p class="py-2 text-sm">
                    {{ audioAvailable ? registrationLabels[audioRegistrationState] : 'Сервер распознавания не настроен.' }}
                  </p>
                  <div class="flex flex-wrap gap-2 py-3">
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
                </SettingsCard>
                <SettingsCard
                  title="Видеозвонки"
                  hint="Архив дорожек расшифровывается моделью ASR. Резюме встречи обрабатывает текстовая модель операции «Видеовстречи»."
                >
                  <div class="space-y-3 py-2">
                    <p class="text-sm">
                      {{ audioAvailable ? registrationLabels[callRegistrationState] : 'Сервер распознавания не настроен.' }}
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
                </SettingsCard>
                <SettingsCard
                  title="Выбор AI в Битрикс24"
                  hint="Откройте раздел AI, выберите зарегистрированный AI Connect, выполните запрос и проверьте его в журнале."
                >
                  <div class="flex flex-wrap gap-2 py-2">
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
                  </div>
                </SettingsCard>
              </template>

              <template v-else-if="section === 'license'">
                <template v-if="license">
                  <B24Alert
                    :color="license.mode === 'active' ? 'air-primary-success' : 'air-primary-warning'"
                    :title="licenseLabel"
                    :description="!license.required ? 'На тестовом сервере функции доступны и без лицензии.' : undefined"
                  />
                  <SettingsCard title="Состояние">
                    <SettingsRow label="Тип лицензии">
                      {{ license.type === 'trial' ? 'Пробная' : license.mode === 'active' ? 'Действующая' : 'Не определён' }}
                    </SettingsRow>
                    <SettingsRow label="Лицензионный период">
                      {{ license.expiresAt ? new Date(license.expiresAt * 1000).toLocaleDateString('ru-RU') : license.expiresAt === null ? 'Без срока' : '—' }}
                    </SettingsRow>
                    <SettingsRow label="Сертификат до">
                      {{ license.validUntil ? new Date(license.validUntil * 1000).toLocaleDateString('ru-RU') : '—' }}
                    </SettingsRow>
                    <SettingsRow label="Ключ">
                      {{ license.hasKey ? 'Сохранён в зашифрованном виде' : 'Не сохранён' }}
                    </SettingsRow>
                    <SettingsRow
                      v-if="license.renewedAt"
                      label="Последнее обновление"
                    >
                      {{ new Date(license.renewedAt).toLocaleString('ru-RU') }}
                    </SettingsRow>
                    <SettingsRow
                      v-if="license.fingerprint"
                      label="Отпечаток портала"
                      hint="Идентификатор для обращения к разработчику."
                    >
                      <div class="flex flex-wrap gap-2">
                        <B24Input
                          :model-value="license.fingerprint"
                          readonly
                          aria-label="Отпечаток портала"
                          class="min-w-0 flex-1 font-mono"
                        />
                        <CopyButton :value="license.fingerprint" />
                      </div>
                    </SettingsRow>
                  </SettingsCard>
                  <B24Alert
                    v-if="!license.agreementReady"
                    color="air-primary-warning"
                    title="Лицензионные документы пока недоступны. Повторите позже или обратитесь в поддержку."
                  />
                  <SettingsCard
                    v-if="license.hasKey && license.agreementPending && !replaceLicense"
                    title="Новая редакция соглашения"
                    :hint="'Доступна редакция ' + license.agreementPending + '. Прочитайте и примите её.'"
                  >
                    <SettingsRow label="Согласие">
                      <div class="space-y-3">
                        <B24Checkbox
                          v-model="accepted"
                          :disabled="!license.agreementReady"
                        >
                          <template #label>
                            Принимаю <a
                              :href="license.agreementUrl"
                              target="_blank"
                              rel="noopener noreferrer"
                              class="underline"
                            >лицензионное соглашение</a>
                          </template>
                        </B24Checkbox>
                        <B24Button
                          label="Принять новую редакцию"
                          :disabled="!accepted || !license.agreementReady || busy || !license.hasKey"
                          @click="updateLicense('accept')"
                        />
                      </div>
                    </SettingsRow>
                  </SettingsCard>
                  <SettingsCard
                    v-if="license.mode !== 'active' || replaceLicense"
                    :title="license.hasKey ? 'Сменить ключ' : 'Активировать ключ'"
                    hint="Вставьте ключ, полученный при покупке или оформлении пробной лицензии."
                  >
                    <SettingsRow label="Лицензионный ключ AI Connect">
                      <div class="space-y-3">
                        <B24Input
                          v-model="licenseKey"
                          type="password"
                          autocomplete="new-password"
                          placeholder="Введите лицензионный ключ"
                          aria-label="Лицензионный ключ AI Connect"
                          class="w-full"
                        />
                        <B24Checkbox
                          v-model="accepted"
                          :disabled="!license.agreementReady"
                        >
                          <template #label>
                            Принимаю <a
                              :href="license.agreementUrl"
                              target="_blank"
                              rel="noopener noreferrer"
                              class="underline"
                            >лицензионное соглашение</a>
                          </template>
                        </B24Checkbox>
                        <div class="flex flex-wrap gap-2">
                          <B24Button
                            label="Активировать"
                            color="air-primary"
                            :loading="busy"
                            :disabled="!licenseKey.trim() || !accepted || !license.agreementReady || busy"
                            @click="updateLicense('activate')"
                          />
                          <B24Button
                            v-if="replaceLicense"
                            label="Отмена"
                            color="air-tertiary"
                            :disabled="busy"
                            @click="cancelLicenseReplacement"
                          />
                        </div>
                      </div>
                    </SettingsRow>
                  </SettingsCard>
                  <div class="flex flex-wrap items-center gap-2">
                    <B24Button
                      v-if="license.hasKey"
                      label="Обновить сертификат"
                      color="air-secondary"
                      :disabled="busy"
                      @click="updateLicense('renew')"
                    />
                    <B24Button
                      v-if="license.mode === 'active' && !replaceLicense"
                      label="Сменить ключ"
                      color="air-tertiary"
                      :disabled="busy"
                      @click="cancelLicenseReplacement(); replaceLicense = true"
                    />
                    <B24Button
                      label="Лицензионное соглашение"
                      color="air-tertiary"
                      :to="license.agreementUrl"
                      target="_blank"
                    />
                  </div>
                </template>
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
                <SettingsCard title="Разработчик AI Connect">
                  <SettingsRow label="Контакты">
                    <div class="flex flex-wrap items-center gap-2">
                      <a
                        href="https://bx-shef.by"
                        target="_blank"
                        rel="noopener noreferrer"
                        class="text-blue-600 underline"
                      >bx-shef.by</a><a
                        href="mailto:offer@bx-shef.by"
                        class="text-blue-600 underline"
                      >offer@bx-shef.by</a>
                      <CopyButton
                        value="offer@bx-shef.by"
                        label="Копировать email"
                      />
                    </div>
                  </SettingsRow>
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
                  <div
                    v-if="supportTicket"
                    class="py-2"
                  >
                    <CopyButton
                      :value="supportTicket"
                      label="Копировать номер обращения"
                    />
                  </div>
                </SettingsCard>
              </template>
              <template v-else-if="section === 'diagnostics'">
                <B24Card class="space-y-4">
                  <div class="flex flex-wrap items-center justify-between gap-3">
                    <div class="flex min-w-0 flex-wrap gap-2">
                      <B24Input
                        v-model="jobSearch"
                        placeholder="ID запроса или модель"
                        aria-label="Найти запрос"
                        class="max-w-full"
                      />
                      <B24SelectMenu
                        v-model="jobCategory"
                        :items="jobCategories"
                        value-key="value"
                        :search-input="false"
                        aria-label="Категория запросов"
                      />
                      <B24SelectMenu
                        v-model="jobFilter"
                        :items="jobOptions"
                        value-key="value"
                        :search-input="false"
                        aria-label="Состояние запросов"
                      />
                    </div>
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
                        <template
                          v-for="job in filteredJobs"
                          :key="job.id"
                        >
                          <tr class="border-b border-(--ui-color-divider-less)">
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
                              {{ jobLabels[job.state] }}{{ job.failureReason ? ' · ' + JOB_FAILURE_LABELS[job.failureReason] : job.outcome === 'error' ? ' · ошибка модели' : '' }}
                            </td>
                            <td class="p-2">
                              {{ job.totalTokens ?? '—' }}
                            </td>
                            <td class="p-2">
                              {{ privacySummary(job) }}
                            </td>
                            <td class="p-2">
                              <B24Button
                                :label="expandedJobId === job.id ? 'Свернуть' : 'Подробнее'"
                                :aria-expanded="expandedJobId === job.id"
                                :aria-controls="'job-' + job.id"
                                color="air-tertiary"
                                size="sm"
                                @click="expandedJobId = expandedJobId === job.id ? '' : job.id"
                              />
                            </td>
                          </tr>
                          <tr
                            v-if="expandedJobId === job.id"
                            :id="'job-' + job.id"
                            class="bg-(--ui-color-bg-content-secondary)"
                          >
                            <td
                              colspan="7"
                              class="p-4"
                            >
                              <div class="flex flex-wrap items-center gap-2">
                                <span class="font-mono break-all">ID: {{ job.id }}</span>
                                <CopyButton
                                  :value="job.id"
                                  label="Копировать ID"
                                />
                              </div>
                              <p
                                v-if="job.failureReason === 'missingUserCommand'"
                                class="mt-3 text-sm"
                              >
                                {{ MISSING_USER_COMMAND_MESSAGE }}
                              </p>
                              <ul
                                v-if="job.siteStructureRejections?.length"
                                class="mt-3 list-disc pl-5 text-sm"
                              >
                                <li
                                  v-for="rejection in job.siteStructureRejections"
                                  :key="rejection.attempt"
                                >
                                  Попытка {{ rejection.attempt }}. {{ siteStructureViolationLabel(rejection.violation) }}
                                </li>
                              </ul>
                              <p v-if="job.siteNavigationNormalized" class="mt-2 text-sm">
                                Порядок меню восстановлен по заголовкам блоков перед доставкой.
                              </p>
                              <dl class="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
                                <div v-if="job.promptCode">
                                  <dt>Код сценария</dt><dd>{{ job.promptCode }}</dd>
                                </div>
                                <div><dt>Попытки обработки</dt><dd>{{ job.modelAttempts }}</dd></div>
                                <div v-if="job.emotionStatus">
                                  <dt>Анализ эмоций</dt><dd>{{ job.emotionStatus === 'labeled' ? 'Подпись добавлена' : 'Без подписи' }}{{ job.emotionModel ? ' · ' + job.emotionModel : '' }}</dd>
                                </div>
                                <div><dt>Попытки доставки</dt><dd>{{ job.callbackAttempts }}</dd></div>
                                <div><dt>Длительность</dt><dd>{{ job.finishedAt ? Math.max(0, (job.finishedAt - job.createdAt) / 1000).toFixed(1) + ' с' : '—' }}</dd></div>
                                <div><dt>HTTP доставки</dt><dd>{{ job.status ?? '—' }}</dd></div>
                                <div v-if="job.trackCount">
                                  <dt>Дорожки</dt><dd>{{ job.trackCount }}</dd>
                                </div>
                              </dl>
                            </td>
                          </tr>
                        </template>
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
