import { requireProductAdmin } from '../../utils/productAccess'
import { changeProductTrace } from '../../utils/productTrace'

export default defineEventHandler(async (event) => {
  const { kv, memberId } = await requireProductAdmin(event)
  const body = await readBody(event).catch(() => null)
  if (!['enable', 'disable', 'clear'].includes(body?.action)) throw createError({ statusCode: 400, statusMessage: 'Invalid action' })
  return changeProductTrace(kv, memberId, body.action)
})
