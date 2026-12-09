// Разбор ответа REST-вызова SDK из фрейма. Чистая функция — тестируется в node без DOM.

/** Ошибка REST-вызова с кодом метода — чтобы в интерфейсе было видно, ЧТО не получилось. */
export class B24CallError extends Error {
  constructor(readonly method: string, readonly messages: string[]) {
    super(`${method}: ${messages.join('; ') || 'неизвестная ошибка'}`)
    this.name = 'B24CallError'
  }
}

/** Срез результата `actions.v2.call.make`, который нужен {@link unwrapCallResult}. */
export interface CallResultLike {
  isSuccess: boolean
  getData: () => { result?: unknown } | undefined | null
  getErrorMessages: () => string[]
}

/** `result` конверта ответа или {@link B24CallError} с сообщениями портала. */
export function unwrapCallResult<T>(method: string, res: CallResultLike): T {
  if (!res.isSuccess) throw new B24CallError(method, res.getErrorMessages())
  return res.getData()?.result as T
}
