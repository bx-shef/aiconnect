// Application addresses handed to the portal. The app may live under a subpath
// (`NUXT_APP_BASE_URL=/aiconnect-ai/`, `NUXT_PUBLIC_SITE_URL=https://<host>/aiconnect-ai`):
// `new URL('/api/...', siteUrl)` with a leading `/` drops the site path (bx-shef/aiconnect#34),
// so every address given to the portal is built here.

/**
 * Address of `path` inside the app, keeping the path of `siteUrl` (trailing slashes do not matter).
 * Query and hash of `siteUrl` are dropped. Throws if `siteUrl` is not an absolute http(s) URL
 * without credentials, or if `path` leaves the site (`//host/x`, `https://host/x`, `/../x`).
 */
export function joinSiteUrl(siteUrl: string, path: string): URL {
  const base = new URL(siteUrl)
  if (base.protocol !== 'https:' && base.protocol !== 'http:') throw new Error('siteUrl: only http(s) is allowed')
  if (base.username || base.password) throw new Error('siteUrl: credentials are not allowed')
  // Exactly one trailing slash; the relative reference below replaces the site's query and hash.
  base.pathname = `${base.pathname.replace(/\/+$/, '')}/`
  // `//host/x` is a scheme-relative URL, `..` climbs out of the subpath: both leave the site.
  if (path.startsWith('//') || path.split(/[/\x5c]/).includes('..')) throw new Error('path escapes siteUrl')
  const res = new URL(path.replace(/^\/+/, ''), base)
  // An absolute URL passed instead of a path (`https://host/a`) must not change the site either.
  if (res.origin !== base.origin || !res.pathname.startsWith(base.pathname)) throw new Error('path escapes siteUrl')
  return res
}

/**
 * Base address when `siteUrl` is not set: request origin plus the app's `app.baseURL`
 * (`/` without a subpath, `/aiconnect-ai/` under one).
 */
export function siteUrlFallback(origin: string, baseURL: string): string {
  return `${origin.replace(/\/+$/, '')}/${String(baseURL || '').replace(/^\/+/, '')}`
}
