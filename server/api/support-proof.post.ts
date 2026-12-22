import { assertProductMode } from '../utils/productAccess'
import { consumeSupportProof } from '../utils/supportProof'

export default defineEventHandler(async (event) => {
  assertProductMode(event, true)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of event.node.req) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += bytes.length
    if (size > 64) throw createError({ statusCode: 413, statusMessage: 'Payload too large' })
    chunks.push(bytes)
  }
  const hash = Buffer.concat(chunks).toString('utf8')
  if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash) || !consumeSupportProof(hash)) {
    throw createError({ statusCode: 403, statusMessage: 'Invalid support proof' })
  }
  setResponseStatus(event, 204)
  return null
})
