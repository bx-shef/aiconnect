import { joinSiteUrl, siteUrlFallback } from '#shared/utils/siteUrl'
import { requireProductAdmin } from '../../utils/productAccess'
import { portalSegment } from '../../engine/address'
import { loadEncKey } from '../../utils/secretCrypto'
import { productJobSummary } from '../../utils/productQueue'

export default defineEventHandler(async (event) => {
  const { kv, memberId } = await requireProductAdmin(event)
  const config = useRuntimeConfig(event)
  const site = config.public.siteUrl || siteUrlFallback(getRequestURL(event).origin, config.app.baseURL)
  const segment = portalSegment(memberId, loadEncKey())
  return {
    engine: {
      category: 'text',
      code: 'sh_aiconnect_text',
      name: 'AI Connect — текст',
      completionsUrl: joinSiteUrl(site, `/api/engine/${segment}/text`).toString()
    },
    jobs: await productJobSummary(kv, memberId)
  }
})
