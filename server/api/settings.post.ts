import { requireProductAdmin } from '../utils/productAccess'
import { changeProductSettings } from '../utils/productSettings'
import { SettingsError } from '../utils/productProvider'

export default defineEventHandler(async (event) => {
  const { kv, memberId } = await requireProductAdmin(event)
  const body = await readBody(event).catch(() => null)
  try {
    return await changeProductSettings(kv, memberId, body)
  } catch (error) {
    if (error instanceof SettingsError) throw createError({ statusCode: error.status, statusMessage: 'settings error', data: { error: error.message } })
    throw createError({ statusCode: 503, statusMessage: 'settings error', data: { error: 'Не удалось сохранить настройки.' } })
  }
})
