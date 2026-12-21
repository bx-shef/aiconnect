import { requireProductAdmin } from '../utils/productAccess'
import { getProductSettings } from '../utils/productSettings'
import { SettingsError } from '../utils/productProvider'

export default defineEventHandler(async (event) => {
  const { kv, memberId } = await requireProductAdmin(event)
  try {
    return await getProductSettings(kv, memberId)
  } catch (error) {
    if (error instanceof SettingsError) throw createError({ statusCode: error.status, statusMessage: 'settings error', data: { error: error.message } })
    throw createError({ statusCode: 503, statusMessage: 'settings error', data: { error: 'Не удалось загрузить настройки.' } })
  }
})
