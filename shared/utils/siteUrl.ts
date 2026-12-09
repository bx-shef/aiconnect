// Адреса приложения для портала. Приложение может жить под подпутём
// (`NUXT_APP_BASE_URL=/aiconnect-ai/`, `NUXT_PUBLIC_SITE_URL=https://<хост>/aiconnect-ai`):
// `new URL('/api/…', siteUrl)` с ведущим `/` отбрасывает этот подпуть (bx-shef/aiconnect#34),
// поэтому все адреса, которые отдаются порталу, собираются здесь.

/**
 * Адрес `path` внутри приложения с учётом пути `siteUrl`: к пути сайта (слэши на конце не важны)
 * дописывается `path` без ведущих слэшей. Query и hash самого `siteUrl` отбрасываются.
 * Бросает исключение, если `siteUrl` не абсолютный адрес — как `new URL`.
 */
export function joinSiteUrl(siteUrl: string, path: string): URL {
  const base = new URL(siteUrl)
  base.search = ''
  base.hash = ''
  base.pathname = `${base.pathname.replace(/\/+$/, '')}/`
  return new URL(path.replace(/^\/+/, ''), base)
}

/**
 * Базовый адрес, когда `siteUrl` не задан: источник запроса плюс `app.baseURL` приложения
 * (`/` без подпути, `/aiconnect-ai/` под подпутём).
 */
export function siteUrlFallback(origin: string, baseURL: string): string {
  return `${origin.replace(/\/+$/, '')}/${String(baseURL || '').replace(/^\/+/, '')}`
}
