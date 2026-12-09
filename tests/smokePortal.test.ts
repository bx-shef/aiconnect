// smoke/lib/portal.ts без живого портала: B24Hook из SDK, запросы — на локальный фейк
// (tests/fakePortal.ts). Проверяем отказ портала и то, что адрес вебхука (секрет) не попадает
// в текст ошибки.

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { connectPortal } from '../smoke/lib/portal'
import { startFakePortal, type FakePortal } from './fakePortal'

const HOOK = 'https://demo.bitrix24.ru/rest/1/hooksecret123/'

let fake: FakePortal
beforeAll(async () => {
  fake = await startFakePortal()
})
afterAll(() => fake.close())
afterEach(() => fake.restore())

describe('connectPortal', () => {
  it('успех — `result` ответа', async () => {
    fake.intercept(() => ({ status: 200, body: { result: { ID: '1' }, time: {} } }))
    expect(await connectPortal(HOOK).call('profile')).toEqual({ ID: '1' })
    expect(fake.seen[0]).toMatchObject({ host: 'demo.bitrix24.ru' })
    expect(fake.seen[0]!.path).toContain('/rest/1/hooksecret123/profile')
  })

  it('отказ портала — ошибка «метод: текст», без адреса вебхука', async () => {
    fake.intercept(() => ({ status: 400, body: { error: 'ERROR_METHOD_NOT_FOUND', error_description: 'Method not found!' } }))
    const err = await connectPortal(HOOK).call('no.such.method').then(() => null, (e: unknown) => e as Error)
    expect(err).toBeInstanceOf(Error)
    expect(err!.message).toMatch(/^no\.such\.method: /)
    expect(err!.message).not.toContain('hooksecret123')
    expect(fake.seen.length).toBeGreaterThan(0)
  })
})
