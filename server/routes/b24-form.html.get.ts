/** Only the same-origin public landing may frame the fixed CRM trial form. */
export default defineEventHandler(async (event) => {
  const html = await useStorage('assets:server').getItem<string>('landing/b24-form.html')
  if (typeof html !== 'string') throw createError({ statusCode: 503, statusMessage: 'Form unavailable' })
  setResponseHeader(event, 'Content-Type', 'text/html; charset=utf-8')
  setResponseHeader(event, 'Content-Security-Policy', 'frame-ancestors \'self\'')
  setResponseHeader(event, 'Referrer-Policy', 'no-referrer-when-downgrade')
  return html
})
