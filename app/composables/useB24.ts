// Связь с порталом из фрейма: инициализация B24Frame (@bxshefby/b24jssdk) и обёртка вызова.
// Одиночка на уровне модуля — как в эталоне client-bank-alfa-by (app/composables/useB24.ts).
//
// ⚠ Токен фрейма уходит и на НАШ сервер (useApi.ts), а SDK обновляет его только на пути своих
// запросов. Опция `keepAuthFresh` появилась в 3.x, но не включена: свежесть токена перед
// запросом к серверу обеспечивает useApi.ts.

import { initializeB24Frame, type B24Frame } from '@bxshefby/b24jssdk'
import { sdkRestrictionParams } from '~/config/b24'
import { unwrapCallResult } from '~/utils/b24Call'

let frame: B24Frame | undefined
let inFlight: Promise<B24Frame | undefined> | undefined

export function useB24() {
  const ready = useState('b24-ready', () => false)

  /**
   * Инициализирует фрейм. `undefined` — страница открыта не в портале (прямая ссылка, превью):
   * у такой страницы нет `window.name` с данными портала, и SDK отказал бы сразу.
   */
  async function init(): Promise<B24Frame | undefined> {
    if (frame) return frame
    if (inFlight) return inFlight
    if (typeof window === 'undefined' || !window.name) return undefined
    // Без автоповторов записи при сетевых сбоях — см. sdkRestrictionParams (config/b24.ts).
    inFlight = initializeB24Frame({ restrictionParams: sdkRestrictionParams() })
      .then((f) => {
        frame = f
        ready.value = true
        return f
      })
      .catch(() => undefined)
      .finally(() => {
        inFlight = undefined
      })
    return inFlight
  }

  function get(): B24Frame | undefined {
    return frame
  }

  function getOrThrow(): B24Frame {
    if (!frame) throw new Error('Приложение открыто не в Битрикс24')
    return frame
  }

  /** Один вызов REST v2: результат или B24CallError (app/utils/b24Call.ts). */
  async function call<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    return unwrapCallResult<T>(method, await getOrThrow().actions.v2.call.make({ method, params }))
  }

  function sliderOption(name: string): string | undefined {
    let options: unknown = frame?.placement?.options
    if (typeof options === 'string') {
      try {
        options = JSON.parse(options)
      } catch { options = null }
    }
    const values = options && typeof options === 'object' ? Object.entries(options) : []
    const place = values.find(([key]) => key.toLowerCase() === name)?.[1]
    if (typeof place === 'string' && place.trim()) return place.trim()
    if (!import.meta.client) return undefined
    return [...new URLSearchParams(window.location.search)].find(([key]) => [name, 'bx24_' + name].includes(key.toLowerCase()))?.[1]
  }

  async function openPage(place: 'aiconnect-settings' | 'aiconnect-help', title: string, section?: string): Promise<boolean> {
    const active = await init()
    if (!active) return false
    try {
      await active.slider.openSliderAppPage({ place, bx24_width: 1180, bx24_title: title, ...(section ? { section } : {}) })
      return true
    } catch { return false }
  }

  const sliderPlace = () => sliderOption('place')

  return { ready, init, get, getOrThrow, call, sliderPlace, sliderOption, openPage }
}
