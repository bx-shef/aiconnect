import { requireProductAdmin } from '../../utils/productAccess'
import { ensureProductNote } from '../../utils/productNote'

export default defineEventHandler(async (event) => {
  const { kv, memberId, frameCall, frameCallV3 } = await requireProductAdmin(event)
  const scope = await frameCall('scope')
  if (!Array.isArray(scope) || !scope.includes('note')) {
    throw createError({ statusCode: 403, statusMessage: 'Note scope required', data: { error: 'Добавьте право «База знаний 2.0» (note) и переустановите приложение.' } })
  }
  try {
    return await ensureProductNote(kv, memberId, frameCallV3)
  } catch {
    throw createError({ statusCode: 503, statusMessage: 'Note provisioning failed', data: { error: 'Не удалось создать справку Note. Повторите открытие приложения.' } })
  }
})
