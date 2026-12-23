import { afterEach, describe, expect, it, vi } from 'vitest'
import { extractFile, extractSample } from '../../server/utils/productExtract'
import { standExtractUrl } from '../../server/utils/productMedia'

afterEach(() => vi.unstubAllEnvs())

describe('file-extract diagnostic adapter', () => {
  it('sends raw bytes with the expected headers and returns actual description and text', async () => {
    vi.stubEnv('AICONNECT_STAND_EXTRACT_URL', 'https://extract.test/secret/v1')
    const sample = extractSample(Buffer.from('synthetic text').toString('base64'), 'txt')
    const send = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe('https://extract.test/secret/v1/extract')
      expect(init.headers).toMatchObject({ 'Authorization': 'Bearer test-key', 'X-File-Name': 'sample.txt' })
      expect(await (init.body as Blob).text()).toBe('synthetic text')
      return Response.json({ text: 'Extracted text', description: 'Picture description', ocr: true, truncated: false })
    }) as unknown as typeof fetch
    expect(await extractFile(standExtractUrl(), 'test-key', sample, send)).toEqual({
      text: 'Extracted text', description: 'Picture description', ocr: true, truncated: false
    })
  })

  it('rejects unapproved types and empty or oversized samples', () => {
    expect(() => extractSample('YQ==', 'exe')).toThrow()
    expect(() => extractSample('', 'txt')).toThrow()
    expect(() => extractSample(Buffer.alloc(400 * 1024).toString('base64'), 'pdf')).toThrow()
  })

  it.each(['private-capability', 'ab1234', 'bad%zz/ab1234'])('never returns the operator URL, access path or consumer key in text or vision preview (%s)', async (capability) => {
    const endpoint = `https://extract.test/${capability}/extract/v1`
    const send = vi.fn(async () => Response.json({
      text: `Report ${endpoint}, test-key`,
      description: 'A picture of ' + capability.split('/').at(-1)
    })) as typeof fetch
    const result = await extractFile(endpoint, 'test-key', extractSample('YQ==', 'txt'), send)
    expect(result.text).toBe('Report [скрыто], [скрыто]')
    expect(result.description).toBe('A picture of [скрыто]')
  })
})
