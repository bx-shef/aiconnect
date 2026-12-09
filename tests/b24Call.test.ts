import { describe, expect, it } from 'vitest'
import { B24CallError, unwrapCallResult } from '~/utils/b24Call'

const res = (isSuccess: boolean, data?: unknown, errors: string[] = []) => ({
  isSuccess,
  getData: () => (data === undefined ? undefined : { result: data }),
  getErrorMessages: () => errors
})

describe('unwrapCallResult (useB24.call)', () => {
  it('успех — `result` конверта', () => {
    expect(unwrapCallResult('profile', res(true, { ID: 1 }))).toEqual({ ID: 1 })
    expect(unwrapCallResult('profile', res(true))).toBeUndefined()
  })

  it('отказ портала — B24CallError с методом и сообщениями', () => {
    const e = (() => {
      try {
        unwrapCallResult('event.bind', res(false, undefined, ['ACCESS_DENIED', 'нет прав']))
      } catch (err) {
        return err
      }
    })()
    expect(e).toBeInstanceOf(B24CallError)
    expect(e).toMatchObject({ method: 'event.bind', messages: ['ACCESS_DENIED', 'нет прав'], message: 'event.bind: ACCESS_DENIED; нет прав' })
  })

  it('отказ без сообщений — всё равно ошибка, а не undefined', () => {
    expect(() => unwrapCallResult('app.info', res(false))).toThrow('app.info: неизвестная ошибка')
  })
})
