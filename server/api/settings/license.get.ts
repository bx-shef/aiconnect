import { requireProductAdmin } from '../../utils/productAccess'
import { getProductLicense } from '../../utils/productLicense'

export default defineEventHandler(async (event) => {
  const { kv, memberId } = await requireProductAdmin(event)
  return getProductLicense(kv, memberId)
})
