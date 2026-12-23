import { joinSiteUrl, siteUrlFallback } from '#shared/utils/siteUrl'
import { requireProductAdmin } from '../../utils/productAccess'
import { portalSegment } from '../../engine/address'
import { loadEncKey } from '../../utils/secretCrypto'
import { productJobSummary } from '../../utils/productQueue'
import { resolveAudioModel } from '../../utils/productSettings'

export default defineEventHandler(async (event) => {
  const { kv, memberId } = await requireProductAdmin(event)
  const config = useRuntimeConfig(event)
  const site = config.public.siteUrl || siteUrlFallback(getRequestURL(event).origin, config.app.baseURL)
  const segment = portalSegment(memberId, loadEncKey(), 'product-text')
  let audioAvailable = false
  try {
    audioAvailable = Boolean(await resolveAudioModel(kv, memberId))
  } catch { /* Configuration diagnostics never return the operator URL. */ }
  return {
    engine: {
      category: 'text',
      code: 'sh_aiconnect_text',
      name: 'AI Connect — текст',
      completionsUrl: joinSiteUrl(site, `/api/engine/${segment}/text`).toString()
    },
    audioEngine: {
      category: 'audio',
      code: 'sh_aiconnect_audio',
      name: 'AI Connect — речь',
      completionsUrl: joinSiteUrl(site, `/api/engine/${portalSegment(memberId, loadEncKey(), 'product-audio')}/audio`).toString()
    },
    callEngine: {
      category: 'call',
      code: 'sh_aiconnect_call',
      name: 'AI Connect — видеозвонки',
      completionsUrl: joinSiteUrl(site, `/api/engine/${portalSegment(memberId, loadEncKey(), 'product-call')}/call`).toString()
    },
    audioAvailable,
    jobs: await productJobSummary(kv, memberId)
  }
})
