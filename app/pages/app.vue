<script setup lang="ts">
// Главная страница приложения в портале (пункт «Приложения» → aiconnect): что это и в каком
// состоянии. Администратору — настройки именно текущего портала из проверенной серверной записи.
import { isPortalAdmin } from '~/utils/profile'
import { serverProblems, type ServerProblem } from '~/utils/serverHealth'
import { ApiError } from '~/composables/useApi'

const b24 = useB24()
const confirmation = useInstallConfirmation()
const api = useApi()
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
    if (error instanceof ApiError && error.status === 503) {
      serverIssues.value = [{
        variable: 'B24_APP_CODE / B24_SPY_APPS / B24_SPY_BOX_APP',
        effect: 'не настроен код приложения текущего портала',
        blocking: true
      }]
    } else {
      serverCheckMessage.value = error instanceof ApiError && error.status === 409
        ? 'Серверная запись установки текущего портала не найдена. Проверьте завершение установки.'
        : 'Не удалось проверить настройки текущего портала. Попробуйте обновить страницу.'
    }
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
  }
})
</script>

<template>
  <InPortalGate>
    <div class="p-4 sm:p-6 max-w-3xl mx-auto space-y-4">
      <h1 class="text-xl font-semibold">
        aiconnect
      </h1>
      <p>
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
        v-if="isAdmin"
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
