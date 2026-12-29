import { portalStore, requireFrameUser } from '../../utils/requestContext'
import { getProductNote } from '../../utils/productNote'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const { user } = await requireFrameUser(event)
  return getProductNote(portalStore(), user.portal.memberId)
})
