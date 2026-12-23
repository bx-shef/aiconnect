/** Serve the independent SEO-ready product landing at the public root. */
export default defineEventHandler(async (event) => {
  const html = await useStorage('assets:server').getItem<string>('landing/index.html')
  if (typeof html !== 'string') throw createError({ statusCode: 503, statusMessage: 'Landing unavailable' })
  setResponseHeader(event, 'Content-Type', 'text/html; charset=utf-8')
  setResponseHeader(event, 'Content-Security-Policy', 'frame-ancestors \'none\'')
  return html
})
