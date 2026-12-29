// Licensed AI engine endpoint. Validate the signed portal address before reading requests.
import { loadEncKey } from '../../../utils/secretCrypto'
import { SlidingWindow } from '../../../utils/rateLimit'
import { portalStore } from '../../../utils/requestContext'
import { ENGINE_REQUESTS_PER_PORTAL } from '../../../utils/requestLimits'
import { getPortal } from '../../../utils/tokenStore'
import { memberIdFromSegment } from '../../../engine/address'
import { enqueueProductRequest } from '../../../utils/productQueue'
import { SettingsError } from '../../../utils/productProvider'
import { resolveAudioModel } from '../../../utils/productSettings'

const windows = new SlidingWindow()

export default defineEventHandler(async (event) => {
  const segment = getRouterParam(event, 'portal') ?? ''
  const category = getRouterParam(event, 'category') ?? ''
  const encKey = loadEncKey()
  const kv = portalStore()

  const getPortalDomain = async (id: string) => (await getPortal(kv, id))?.domain ?? null

  if (category !== 'text' && category !== 'audio' && category !== 'call') {
    throw createError({ statusCode: 404, statusMessage: 'unknown endpoint' })
  }
  const scopes = { text: 'product-text', audio: 'product-audio', call: 'product-call' } as const
  const scope = scopes[category]
  const memberId = memberIdFromSegment(segment, encKey, scope)
  if (!memberId || !await getPortalDomain(memberId)) {
    throw createError({ statusCode: 404, statusMessage: 'unknown endpoint' })
  }
  if (category === 'audio' || category === 'call') {
    try {
      await resolveAudioModel(kv, memberId)
    } catch {
      throw createError({ statusCode: 503, statusMessage: 'audio engine not configured' })
    }
  }
  if (event.method === 'GET' || event.method === 'HEAD') return { ready: true }
  if (event.method !== 'POST') throw createError({ statusCode: 405, statusMessage: 'method not allowed' })
  if (!windows.take([[`product:${memberId}`, ENGINE_REQUESTS_PER_PORTAL]])) {
    throw createError({ statusCode: 429, statusMessage: 'too many requests' })
  }
  try {
    await enqueueProductRequest(kv, memberId, (await readRawBody(event)) || '', category)
  } catch (error) {
    if (error instanceof SettingsError) throw createError({ statusCode: error.status, statusMessage: error.message })
    throw createError({ statusCode: 503, statusMessage: 'queue unavailable' })
  }
  setResponseStatus(event, 202)
  return { result: 'OK' }
})
