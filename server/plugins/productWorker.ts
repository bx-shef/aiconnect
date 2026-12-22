import { productModeEnabled } from '#shared/productSettings'
import { processTextJob } from '../utils/productQueue'
import { portalStore } from '../utils/requestContext'

/** Durable job polling is needed even if the original HTTP request or process ended. */
export default defineNitroPlugin((nitroApp) => {
  if (!productModeEnabled(useRuntimeConfig().public.productMode)) return
  const active = new Map<string, Promise<void>>()
  let scanning = false
  let cursor = 0
  async function tick() {
    if (scanning || active.size >= 4) return
    scanning = true
    try {
      const keys = await useStorage('portals').getKeys('productJobs')
      const members = keys.map(key => key.slice('productJobs:'.length)).filter(id => /^[0-9a-z]{1,64}$/.test(id))
      for (let step = 0; step < members.length && active.size < 4; step++) {
        const member = members[(cursor + step) % members.length]!
        if (active.has(member)) continue
        const work = processTextJob(portalStore(), member)
          .catch(() => console.error('[product-engine] queue processing failed'))
          .finally(() => active.delete(member))
        active.set(member, work)
      }
      if (members.length) cursor = (cursor + 4) % members.length
    } catch {
      console.error('[product-engine] queue scan failed')
    } finally {
      scanning = false
    }
  }
  const timer = setInterval(() => void tick(), 1000)
  timer.unref()
  nitroApp.hooks.hook('close', async () => {
    clearInterval(timer)
    await Promise.allSettled(active.values())
  })
})
