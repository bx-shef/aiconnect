// Что не настроено для текущего портала — по ответу GET /api/b24/install-status
// (флаги «задано / нет», без секретов). Показывается администратору на главной.
// Страница установки для этого не годится: после installFinish портал её перезагружает.

export interface HealthConfig {
  appCode?: unknown
  oauth?: unknown
  tokenKey?: unknown
}

export interface ServerProblem {
  /** Переменная окружения, которую нужно задать. */
  variable: string
  /** Что не работает без неё. */
  effect: string
  /** Без этого приложение не работает совсем (иначе — не работает часть функций). */
  blocking: boolean
}

/** Проблемы настройки сервера; пустой список — всё задано. Неизвестный ответ — без выводов. */
export function serverProblems(health: unknown): ServerProblem[] {
  const config = (health as { config?: HealthConfig } | null)?.config
  if (!config || typeof config !== 'object') return []
  const out: ServerProblem[] = []
  if (config.appCode === false) out.push({ variable: 'B24_APP_CODE', effect: 'сервер отклоняет запросы из портала', blocking: true })
  if (config.oauth === false) out.push({ variable: 'B24_CLIENT_ID, B24_CLIENT_SECRET', effect: 'установка не сохраняется на сервере', blocking: true })
  if (config.tokenKey === false) out.push({ variable: 'B24_TOKEN_ENC_KEY', effect: 'установка не сохраняется на сервере', blocking: true })
  return out
}

/** A transport error does not establish that application credentials are missing. */
export function serverCheckFailure(status: number, message: string): { problems: ServerProblem[], notice: string } {
  if (status === 503 && message === 'server not configured: B24_APP_CODE') {
    return {
      problems: [{
        variable: 'B24_APP_CODE / B24_SPY_APPS / B24_SPY_BOX_APP',
        effect: 'не настроен код приложения текущего портала',
        blocking: true
      }],
      notice: ''
    }
  }
  return {
    problems: [],
    notice: status === 409
      ? 'Серверная запись установки текущего портала не найдена. Проверьте завершение установки.'
      : 'Не удалось проверить настройки текущего портала. Попробуйте обновить страницу.'
  }
}
