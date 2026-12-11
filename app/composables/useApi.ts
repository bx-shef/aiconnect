// Запросы к НАШЕМУ серверу (/api) с фрейм-токеном в заголовках. Сервер проверяет токен
// сам (server/utils/frameAuth.ts) — заголовки здесь лишь сообщают, кто пришёл.

import { tokenNeedsRefresh } from '~/utils/frameToken'

export class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly data?: unknown) {
    super(message)
    this.name = 'ApiError'
  }
}

export function useApi() {
  const { getOrThrow } = useB24()

  async function authHeaders(): Promise<Record<string, string>> {
    const frame = getOrThrow()
    const current = frame.auth.getAuthData()
    const auth = tokenNeedsRefresh(current) ? await frame.auth.refreshAuth() : current as Exclude<typeof current, false>
    // `domain` у SDK — с протоколом (getTargetOrigin); сервер вынимает из него хост сам.
    return { 'Authorization': `Bearer ${auth.access_token}`, 'X-B24-Domain': auth.domain }
  }

  /** Запрос в наш API. Ошибку сервера превращает в {@link ApiError} с его текстом. */
  async function request<T>(url: string, method: 'GET' | 'POST', body?: unknown, timeout?: number): Promise<T> {
    try {
      const res = await $fetch(url, { method, body: body as Record<string, unknown> | undefined, headers: await authHeaders(), ...(timeout ? { timeout, retry: 0 } : {}) })
      return res as T
    } catch (e) {
      const err = e as { statusCode?: number, statusMessage?: string, data?: { statusMessage?: string, error?: string } }
      const message = err.data?.statusMessage || err.data?.error || err.statusMessage || 'Сервер приложения не ответил'
      throw new ApiError(err.statusCode ?? 0, message, err.data)
    }
  }

  const get = <T>(url: string, timeout?: number) => request<T>(url, 'GET', undefined, timeout)
  const post = <T>(url: string, body: unknown) => request<T>(url, 'POST', body)

  return { get, post }
}
