import type { H3Event } from 'h3'
import { portalStore, requireFrameUser } from './requestContext'
import { getPortalByDomain } from './tokenStore'

export async function requireProductAdmin(event: H3Event) {
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const { user, frameCall, frameCallV3 } = await requireFrameUser(event)
  if (!user.isAdmin) throw createError({ statusCode: 403, statusMessage: 'administrator required' })
  const kv = portalStore()
  const portal = await getPortalByDomain(kv, user.portal.domain)
  if (!portal || portal.memberId !== user.portal.memberId) throw createError({ statusCode: 409, statusMessage: 'portal not installed' })
  return { kv, memberId: portal.memberId, userId: user.userId, domain: portal.domain, frameCall, frameCallV3 }
}
