import { requireProductAdmin } from '../../utils/productAccess'
import { getProductLicense, productAgreement } from '../../utils/productLicense'

export default defineEventHandler(async (event) => {
  const { kv, memberId } = await requireProductAdmin(event)
  return { ...await getProductLicense(kv, memberId), ...await productAgreement() }
})
