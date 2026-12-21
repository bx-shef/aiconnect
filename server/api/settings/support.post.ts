import { requireProductAdmin } from '../../utils/productAccess'
import { sendProductSupport } from '../../utils/productSupport'
import { SettingsError } from '../../utils/productProvider'

export default defineEventHandler(async (event) => {
  const { kv, memberId, userId } = await requireProductAdmin(event)
  try {
    return await sendProductSupport(kv, memberId, userId, await readBody(event).catch(() => null))
  } catch (error) {
    if (error instanceof SettingsError) throw createError({ statusCode: error.status, statusMessage: 'Support error', data: { error: error.message } })
    throw createError({ statusCode: 503, statusMessage: 'Support error', data: { error: 'Не удалось отправить обращение.' } })
  }
})
