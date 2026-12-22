import type { H3Event } from 'h3'
import { productModeEnabled } from '#shared/productSettings'
import { portalStore, requireFrameUser } from './requestContext'
import { getPortalByDomain } from './tokenStore'

export function assertProductMode(event: H3Event, expected: boolean): void {
  if (productModeEnabled(useRuntimeConfig(event).public.productMode) !== expected) {
    throw createError({ statusCode: 404, statusMessage: 'not available in this deployment' })
  }
}

export async function requireProductAdmin(event: H3Event) {
  assertProductMode(event, true)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const { user, frameCall, frameCallV3 } = await requireFrameUser(event)
  if (!user.isAdmin) throw createError({ statusCode: 403, statusMessage: 'administrator required' })
  const kv = portalStore()
  const portal = await getPortalByDomain(kv, user.portal.domain)
  if (!portal || portal.memberId !== user.portal.memberId) throw createError({ statusCode: 409, statusMessage: 'portal not installed' })
  return { kv, memberId: portal.memberId, userId: user.userId, domain: portal.domain, frameCall, frameCallV3 }
}
