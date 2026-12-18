import { portalStore, requireFrameUser } from '../../utils/requestContext'
import { getPortalByDomain } from '../../utils/tokenStore'
import { portalConfigHealth } from '../../utils/b24Client'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const { user } = await requireFrameUser(event)
  if (!user.isAdmin) throw createError({ statusCode: 403, statusMessage: 'administrator required' })
  // The frame verification cache can still hold the previous installation.
  const record = await getPortalByDomain(portalStore(), user.portal.domain)
  if (!record || record.memberId !== user.portal.memberId) {
    throw createError({ statusCode: 409, statusMessage: 'portal not installed' })
  }
  return {
    lastInstallAt: record.lastInstallAt ?? record.installedAt,
    config: portalConfigHealth(record.domain)
  }
})
