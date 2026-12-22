import { requireProductAdmin } from '../../utils/productAccess'
import { changeProductLicense, productAgreement } from '../../utils/productLicense'
import { SettingsError } from '../../utils/productProvider'

export default defineEventHandler(async (event) => {
  const { kv, memberId, userId } = await requireProductAdmin(event)
  try {
    return { ...await changeProductLicense(kv, memberId, userId, await readBody(event).catch(() => null)), ...await productAgreement() }
  } catch (error) {
    if (error instanceof SettingsError) throw createError({ statusCode: error.status, statusMessage: 'License error', data: { error: error.message } })
    throw createError({ statusCode: 503, statusMessage: 'License error', data: { error: 'Не удалось проверить лицензию.' } })
  }
})
