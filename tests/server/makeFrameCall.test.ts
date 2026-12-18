// makeFrameCall с настоящим B24OAuth из SDK: портал отвечает 401 expired_token, а обновить
// фрейм-токен на сервере нечем. Вызов должен упасть отказом авторизации и НЕ слать
// POST /oauth/token/ с пустым refresh_token. Сеть — только локальный фейк (tests/fakePortal.ts).

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { makeFrameCall } from '../../server/utils/b24Client'
import { isAuthRejection } from '../../server/utils/frameAuth'
import { startFakePortal, type FakePortal } from '../fakePortal'

let fake: FakePortal
beforeAll(async () => {
  fake = await startFakePortal()
})
afterAll(() => fake.close())
afterEach(() => fake.restore())

describe('makeFrameCall: портал отверг фрейм-токен', () => {
  it('вызов бросает отказ авторизации и не пытается обновить токен', async () => {
    fake.intercept(r => r.path.startsWith('/oauth/token')
      // Ответ на рефреш, если бы он случился: тест проверяет, что сюда не приходят.
      ? { status: 200, body: { access_token: 'x', refresh_token: 'y', expires: '9999999999', expires_in: '3600' } }
      : { status: 401, body: { error: 'expired_token', error_description: 'The access token provided has expired.' } })
    const call = makeFrameCall('demo.bitrix24.ru', 'frame-access', { clientId: 'cid', clientSecret: 'secret' })

    const err = await call('profile').then(() => null, (e: unknown) => e)

    expect(fake.seen.filter(r => r.path.startsWith('/oauth/token'))).toEqual([])
    expect(err).toBeInstanceOf(Error)
    expect(isAuthRejection((err as Error).message)).toBe(true)
    // Запрос к порталу дошёл до фейка — отказ пришёл от «портала», а не из-за сломанной настройки.
    expect(fake.seen.some(r => r.host === 'demo.bitrix24.ru' && r.path.startsWith('/rest/profile'))).toBe(true)
  })
})
