import { describe, expect, it } from 'vitest'
import { freshFrameAuth, TOKEN_REFRESH_MARGIN_MS, tokenNeedsRefresh } from '~/utils/frameToken'

const NOW = 1_700_000_000_000
/** Токен, истекающий через `ms` миллисекунд от NOW (`expires` в SDK — секунды эпохи). */
const expiringIn = (ms: number) => ({ expires: (NOW + ms) / 1000, access_token: `t${ms}` })

describe('tokenNeedsRefresh', () => {
  it('токена нет (SDK отдал false) — обновить', () => {
    expect(tokenNeedsRefresh(false, NOW)).toBe(true)
  })

  it('пустой срок (expires 0) — обновить', () => {
    expect(tokenNeedsRefresh({ expires: 0 }, NOW)).toBe(true)
  })

  it('уже истёк — обновить', () => {
    expect(tokenNeedsRefresh(expiringIn(-1000), NOW)).toBe(true)
  })

  it('до истечения меньше запаса — обновить', () => {
    expect(tokenNeedsRefresh(expiringIn(TOKEN_REFRESH_MARGIN_MS - 1000), NOW)).toBe(true)
  })

  it('ровно запас — уже не обновлять; больше запаса — свежий', () => {
    expect(tokenNeedsRefresh(expiringIn(TOKEN_REFRESH_MARGIN_MS), NOW)).toBe(false)
    expect(tokenNeedsRefresh(expiringIn(3_600_000), NOW)).toBe(false)
  })
})

describe('freshFrameAuth', () => {
  function source(current: false | ReturnType<typeof expiringIn>) {
    const refreshed = expiringIn(3_600_000)
    let refreshes = 0
    return {
      auth: {
        getAuthData: () => current,
        refreshAuth: async () => {
          refreshes++
          return { ...refreshed, access_token: 'new' }
        }
      },
      refreshes: () => refreshes
    }
  }

  it('свежий токен — берётся текущий, без обращения к порталу', async () => {
    const s = source(expiringIn(3_600_000))
    expect((await freshFrameAuth(s.auth, NOW)).access_token).toBe('t3600000')
    expect(s.refreshes()).toBe(0)
  })

  it('токена нет, истёк или истекает в пределах запаса — обновляется', async () => {
    for (const current of [false as const, expiringIn(-1000), expiringIn(TOKEN_REFRESH_MARGIN_MS - 1)]) {
      const s = source(current)
      expect((await freshFrameAuth(s.auth, NOW)).access_token).toBe('new')
      expect(s.refreshes()).toBe(1)
    }
  })
})
