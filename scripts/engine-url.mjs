import { portalSegment } from '../server/engine/address.ts'
import { loadEncKey } from '../server/utils/secretCrypto.ts'
import { joinSiteUrl } from '../shared/utils/siteUrl.ts'

const [member, category, ...extra] = process.argv.slice(2)
try {
  if (!member || !/^[0-9a-z]{1,64}$/i.test(member) || !['text', 'audio', 'call'].includes(category) || extra.length) {
    throw new Error('Usage: node --experimental-strip-types scripts/engine-url.mjs <member_id> <category>')
  }
  const site = process.env.NUXT_PUBLIC_SITE_URL
  if (!site) throw new Error('NUXT_PUBLIC_SITE_URL is required')
  const segment = portalSegment(member, loadEncKey(), `product-${category}`)
  const url = joinSiteUrl(site, `/api/engine/${segment}/${category}`)
  process.stdout.write(`${url.href}\n`)
} catch (error) {
  process.stderr.write(`${error.message}\n`)
  process.exitCode = 1
}
