export default defineEventHandler(event => sendRedirect(event, useRuntimeConfig(event).app.baseURL, 301))
