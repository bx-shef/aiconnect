<script setup lang="ts">
// Главная страница приложения в портале (пункт «Приложения» → aiconnect): что это и в каком
// состоянии. Администратору — настройки именно текущего портала из проверенной серверной записи.
import { isPortalAdmin } from '~/utils/profile'
import { serverCheckFailure, serverProblems, type ServerProblem } from '~/utils/serverHealth'
import { ApiError } from '~/composables/useApi'
import { productModeEnabled, type ProductSettingsView } from '#shared/productSettings'

const b24 = useB24()
const confirmation = useInstallConfirmation()
const api = useApi()
const config = useRuntimeConfig()
const product = computed(() => productModeEnabled(config.public.productMode))
const settings = ref<ProductSettingsView>()
const installStatus = ref<'confirmed' | 'pending'>()
const isAdmin = ref(false)
const loadError = ref('')
const serverIssues = ref<ServerProblem[]>([])
const appCode = ref('')
const serverCheckMessage = ref('')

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
  b24.getOrThrow().parent.setTitle('aiconnect')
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
        settings.value = await api.get<ProductSettingsView>('/api/settings', 5000)
      } catch { /* configuration diagnostics are displayed above */ }
    }
  }
})
</script>

<template>
  <InPortalGate>
    <div class="p-4 sm:p-6 max-w-3xl mx-auto space-y-4">
      <h1 class="text-xl font-semibold">
        AI Connect
      </h1>
      <p v-if="product">
        Подключайте собственные AI-модели к Битрикс24. Администратор управляет подключениями, моделями и сценариями.
      </p>
      <p v-else>
        Приложение подключает вашу собственную AI-модель (ваш API-ключ) к BitrixGPT: она появится
        в списках выбора модели в настройках BitrixGPT. Подключение провайдеров — в следующих версиях;
        пока администратору доступен шпион протокола — он показывает, что присылает BitrixGPT.
      </p>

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
      <B24Button
        v-if="isAdmin && product"
        color="air-primary"
        label="Открыть настройки"
        to="/settings"
        data-testid="app-settings"
      />
      <p
        v-if="product && isAdmin && settings"
        class="text-sm text-(--ui-color-base-2)"
      >
        Подключений: {{ settings.connections.length }} · Моделей: {{ settings.models.length }}
      </p>
      <B24Button
        v-if="isAdmin && !product"
        color="air-primary"
        label="Шпион протокола"
        to="/spy"
        data-testid="app-spy"
      />
      <B24Alert
        v-if="loadError"
        color="air-primary-alert"
        title="Не удалось узнать, кто открыл приложение"
        :description="loadError"
      />
    </div>
  </InPortalGate>
</template>
