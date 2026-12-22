import { requireProductAdmin } from '../../utils/productAccess'
import { getProductTrace } from '../../utils/productTrace'

export default defineEventHandler(async (event) => {
  const { kv, memberId } = await requireProductAdmin(event)
  return getProductTrace(kv, memberId)
})
