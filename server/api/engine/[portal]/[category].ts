// completions_url of the stage 1 protocol spy: GET → 200 (Bitrix24 checks the URL on
// ai.engine.register), POST → capture, 202 at once, callback afterwards. Decisions are in
// server/utils/spy.ts (engineGate, handleEngineRequest — covered by tests); here only the body and
// live dependencies.

import { loadEncKey } from '../../../utils/secretCrypto'
import { engineGate, handleEngineRequest } from '../../../utils/spy'
import { SlidingWindow } from '../../../utils/rateLimit'
import { portalStore } from '../../../utils/requestContext'
import { ENGINE_REQUESTS_PER_PORTAL } from '../../../utils/requestLimits'
import { getPortal } from '../../../utils/tokenStore'
import { assertProductMode } from '../../../utils/productAccess'
import { productModeEnabled } from '#shared/productSettings'
import { memberIdFromSegment } from '../../../engine/address'
import { enqueueProductRequest } from '../../../utils/productQueue'
import { SettingsError } from '../../../utils/productProvider'
import { resolveAudioModel } from '../../../utils/productSettings'

const windows = new SlidingWindow()
const CALLBACK_TIMEOUT_MS = 10_000

export default defineEventHandler(async (event) => {
  const segment = getRouterParam(event, 'portal') ?? ''
  const category = getRouterParam(event, 'category') ?? ''
  const encKey = loadEncKey()
  const kv = portalStore()
  const getPortalDomain = async (id: string) => (await getPortal(kv, id))?.domain ?? null

  if (productModeEnabled(useRuntimeConfig(event).public.productMode)) {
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
  }
  assertProductMode(event, false)

  // Everything is checked before the body is read: up to 16 MB is buffered only for real portals where the spy is on.
  const gate = await engineGate(segment, category, event.method, {
    encKey,
    getPortalDomain,
    allow: memberId => windows.take([[`engine:${memberId}`, ENGINE_REQUESTS_PER_PORTAL]])
  })
  if (!gate.ok) throw createError({ statusCode: gate.status, statusMessage: gate.message })
  if (gate.answer === 'ready') return { ready: true }

  const verdict = await handleEngineRequest(segment, category, (await readRawBody(event)) || '', getRequestHeader(event, 'content-type') ?? '', {
    kv,
    encKey,
    getPortalDomain,
    postJson: async (url, body) => {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        redirect: 'manual',
        signal: AbortSignal.timeout(CALLBACK_TIMEOUT_MS)
      })
      return { status: res.status }
    },
    log: line => console.info(line)
  })
  setResponseStatus(event, verdict.status)
  if (verdict.status === 202) {
    // Not awaited: Bitrix24 expects 202 within 5 s; the callback follows on its own.
    const pending = verdict.followUp().catch(e => console.error(`[engine] follow-up failed: ${(e as Error)?.message}`))
    event.waitUntil?.(pending)
  }
  return verdict.body
})
