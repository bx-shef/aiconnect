<script setup lang="ts">
import PortalFooter from '~/components/PortalFooter.vue'
// Главная страница приложения в портале (пункт «Приложения» → aiconnect): что это и в каком
// состоянии. Администратору — настройки именно текущего портала из проверенной серверной записи.
import { isPortalAdmin } from '~/utils/profile'
import { serverCheckFailure, serverProblems, type ServerProblem } from '~/utils/serverHealth'
import { ApiError } from '~/composables/useApi'
import { productModeEnabled, type ProductSettingsView } from '#shared/productSettings'

const b24 = useB24()
const router = useRouter()
const opening = ref(false)
const portalDomain = ref('')
const sliderRouted = useState('aiconnect-slider-routed', () => false)
async function openSettings() {
  if (opening.value) return
  opening.value = true
  try {
    if (!await b24.openPage('aiconnect-settings', 'AI Connect — настройки')) await router.push('/settings')
    else await refreshDashboard()
  } finally { opening.value = false }
}
const confirmation = useInstallConfirmation()
const api = useApi()
const noteError = ref('')
const config = useRuntimeConfig()
const product = computed(() => productModeEnabled(config.public.productMode))
const settings = ref<ProductSettingsView>()
const installStatus = ref<'confirmed' | 'pending'>()
const isAdmin = ref(false)
const loadError = ref('')
const serverIssues = ref<ServerProblem[]>([])
const appCode = ref('')
const serverCheckMessage = ref('')

async function refreshDashboard() {
  if (!isAdmin.value || !product.value) return
  try {
    settings.value = await api.get<ProductSettingsView>('/api/settings', 5000)
  } catch { /* Keep the last successful snapshot. */ }
}

/** Проверка сервера — только для администратора: сотруднику чинить это нечем. */
async function checkServer(): Promise<void> {
  try {
    serverIssues.value = serverProblems(await api.get('/api/b24/install-status', 5000))
  } catch (error) {
    const result = serverCheckFailure(error instanceof ApiError ? error.status : 0, error instanceof ApiError ? error.message : '')
    serverIssues.value = result.problems
    serverCheckMessage.value = result.notice
  }
  if (serverIssues.value.some(p => p.variable.includes('B24_APP_CODE'))) {
    const info = await b24.call<{ CODE?: unknown }>('app.info').catch(() => null)
    appCode.value = typeof info?.CODE === 'string' ? info.CODE : ''
  }
}

onMounted(async () => {
  if (!await b24.init()) return
  const auth = b24.getOrThrow().auth.getAuthData()
  portalDomain.value = auth ? auth.domain.replace(/^https?:\/\//, '') : ''
  const target = b24.sliderPlace()
  if (!sliderRouted.value && (target === 'aiconnect-settings' || target === 'aiconnect-help')) {
    sliderRouted.value = true
    await router.replace(target === 'aiconnect-settings' ? '/settings' : { path: '/help', query: { section: b24.sliderOption('section') } })
    return
  }
  b24.getOrThrow().parent.setTitle('AI Connect')
  try {
    isAdmin.value = isPortalAdmin(await b24.call<unknown>('profile'), b24.getOrThrow().auth.isAdmin)
  } catch (e) {
    loadError.value = e instanceof Error ? e.message : String(e)
  }
  if (isAdmin.value) {
    // Wait for a pending installation before diagnosing its configuration.
    installStatus.value = await confirmation.check()
    await checkServer()
    if (product.value) {
      try {
        await refreshDashboard()
        void api.post('/api/settings/note', {}).catch((error) => {
          noteError.value = error instanceof Error ? error.message : 'Не удалось установить справку Note.'
        })
      } catch { /* configuration diagnostics are displayed above */ }
    }
  }
})
</script>

<template>
  <InPortalGate>
    <main class="mx-auto flex max-w-4xl flex-col gap-4 px-4 pb-6 sm:px-6">
      <B24PageHeader
        title="AI Connect"
        :description="product ? 'Подключайте собственные AI-модели к BitrixGPT.' : 'Исследование и запись запросов протокола BitrixGPT.'"
        :b24ui="{ root: 'py-5 sm:py-7', title: 'text-2xl sm:text-3xl', description: 'mt-2 text-sm' }"
      >
        <template #headline>
          <span class="text-sm break-words text-(--ui-color-base-3)">{{ portalDomain }}</span>
        </template>
        <template #links>
          <B24Button
            v-if="isAdmin && product"
            color="air-secondary"
            label="Настройки"
            icon="i-bx24-outline-settings"
            :disabled="opening"
            data-testid="app-settings"
            @click="openSettings"
          />
          <PortalFooter
            v-if="product"
            help-only
          />
        </template>
      </B24PageHeader>

      <B24Alert
        v-if="installStatus"
        :color="installStatus === 'confirmed' ? 'air-primary-success' : 'air-primary-warning'"
        :title="installStatus === 'confirmed' ? 'Сервер сохранил свежую запись установки портала' : 'Серверная запись установки пока не подтверждена'"
        data-testid="app-install-confirmation"
      />

      <B24Alert
        v-if="serverIssues.length"
        :color="serverIssues.some(p => p.blocking) ? 'air-primary-alert' : 'air-primary-warning'"
        title="Сервер приложения настроен не полностью"
        data-testid="app-server-problems"
      >
        <template #description>
          <ul class="list-disc pl-5 space-y-1">
            <li
              v-for="p in serverIssues"
              :key="p.variable"
            >
              <code class="font-mono">{{ p.variable }}</code> — {{ p.effect }}.
            </li>
          </ul>
          <p
            v-if="appCode"
            class="mt-2"
          >
            Код приложения текущего портала:
            <code
              class="font-mono"
              data-testid="app-code"
            >{{ appCode }}</code>
          </p>
          <p class="mt-2">
            Передайте это тому, кто обслуживает сервер приложения: переменные задаются в его окружении.
          </p>
        </template>
      </B24Alert>
      <B24Alert
        v-if="serverCheckMessage"
        color="air-primary-warning"
        :title="serverCheckMessage"
        data-testid="app-server-check-message"
      />
      <B24Alert
        v-if="noteError"
        color="air-primary-warning"
        :title="noteError"
      />
      <B24Card
        v-if="product && isAdmin && settings"
      >
        <div class="flex flex-wrap justify-between gap-3">
          <div>
            <h2 class="font-semibold">
              Подключения и модели
            </h2>
            <p class="text-sm text-(--ui-color-base-2)">
              Сервисов: {{ settings.connections.length }} · моделей: {{ settings.models.length }}
            </p>
          </div>
          <B24Button
            v-if="!settings.models.length"
            color="air-primary"
            label="Настроить AI Connect"
            :disabled="opening"
            @click="openSettings"
          />
        </div>
      </B24Card>
      <B24Button
        v-if="isAdmin && !product"
        color="air-primary"
        label="Запись запросов BitrixGPT"
        to="/spy"
        data-testid="app-spy"
      />
      <B24Alert
        v-if="loadError"
        color="air-primary-alert"
        title="Не удалось узнать, кто открыл приложение"
        :description="loadError"
      />
      <PortalFooter :build-only="product" />
    </main>
  </InPortalGate>
</template>
