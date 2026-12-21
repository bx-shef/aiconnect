import { requireProductAdmin } from '../../utils/productAccess'
import { checkProductModel } from '../../utils/productSettings'
import { SettingsError } from '../../utils/productProvider'
import { SlidingWindow } from '../../utils/rateLimit'
import { requireProductLicense } from '../../utils/productLicense'

const windows = new SlidingWindow()

export default defineEventHandler(async (event) => {
  const { kv, memberId } = await requireProductAdmin(event)
  const body = await readBody(event).catch(() => null)
  if (!windows.take([[`model-test:${memberId}`, { max: 6, windowMs: 60_000 }]])) {
    throw createError({ statusCode: 429, statusMessage: 'settings error', data: { error: 'Слишком много проверок. Повторите через минуту.' } })
  }
  try {
    await requireProductLicense(kv, memberId)
    return await checkProductModel(kv, memberId, body)
  } catch (error) {
    if (error instanceof SettingsError) throw createError({ statusCode: error.status, statusMessage: 'settings error', data: { error: error.message } })
    throw createError({ statusCode: 503, statusMessage: 'settings error', data: { error: 'Не удалось проверить модель.' } })
  }
})
