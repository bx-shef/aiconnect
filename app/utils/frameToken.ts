// Свежесть фрейм-токена перед запросом к нашему серверу. Чистые функции — тестируются в node.

/** Запас до истечения токена: обновляем заранее, чтобы он не умер по дороге к серверу и порталу. */
export const TOKEN_REFRESH_MARGIN_MS = 60_000

/** Нужно ли обновить токен фрейма. `expires` в SDK — секунды эпохи (frame/auth.mjs пакета @bxshefby/b24jssdk 3.4.1). */
export function tokenNeedsRefresh(auth: false | { expires: number }, nowMs = Date.now()): boolean {
  return !auth || auth.expires * 1000 - nowMs < TOKEN_REFRESH_MARGIN_MS
}

/** Срез `frame.auth` SDK, который нужен {@link freshFrameAuth}, — тесты подсовывают подделку. */
export interface FrameAuthSource<A extends { expires: number }> {
  getAuthData: () => false | A
  refreshAuth: () => Promise<A>
}

/** Токен для запроса к нашему серверу: текущий, если ещё свежий, иначе — обновлённый у портала. */
export async function freshFrameAuth<A extends { expires: number }>(auth: FrameAuthSource<A>, nowMs = Date.now()): Promise<A> {
  const current = auth.getAuthData()
  return current && !tokenNeedsRefresh(current, nowMs) ? current : auth.refreshAuth()
}
