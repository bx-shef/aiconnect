import { afterEach, describe, expect, it, vi } from 'vitest'
import { downloadAudio, standAsrUrl, testAudioFile, transcribeAudio, validateMediaUrl } from '../../server/utils/productMedia'
import { memberIdFromSegment, portalSegment } from '../../server/engine/address'

afterEach(() => vi.unstubAllEnvs())

describe('audio transport', () => {
  it('allows only the verified portal and explicitly permitted CDN hosts', () => {
    expect(validateMediaUrl('https://cdn-ru.bitrix24.ru/audio/record.mp3', 'test.bitrix24.ru')).toContain('cdn-ru.bitrix24.ru')
    for (const url of ['http://cdn-ru.bitrix24.ru/audio', 'https://127.0.0.1/audio', 'https://evil.test/audio', 'https://cdn-ru.bitrix24.ru:444/audio']) {
      expect(() => validateMediaUrl(url, 'test.bitrix24.ru')).toThrow()
    }
    vi.stubEnv('AICONNECT_MEDIA_HOSTS', 'cdn.example.test')
    expect(validateMediaUrl('https://cdn.example.test/audio', 'test.bitrix24.ru')).toContain('cdn.example.test')
  })

  it('rejects redirects to unapproved hosts and oversized files', async () => {
    const redirect = vi.fn(async () => new Response(null, { status: 302, headers: { Location: 'https://internal.test/private' } })) as typeof fetch
    await expect(downloadAudio('https://cdn-ru.bitrix24.ru/audio', 'test.bitrix24.ru', 'mp3', 'audio/mpeg', redirect)).rejects.toThrow()
    expect(redirect).toHaveBeenCalledTimes(1)
    const oversized = vi.fn(async () => new Response('audio', { headers: { 'Content-Type': 'audio/mpeg', 'Content-Length': String(26 * 1024 * 1024) } })) as typeof fetch
    await expect(downloadAudio('https://cdn-ru.bitrix24.ru/audio', 'test.bitrix24.ru', 'mp3', '', oversized)).rejects.toMatchObject({ status: 413 })
  })

  it('sends the selected model, language and file as multipart to the configured ASR endpoint', async () => {
    vi.stubEnv('AICONNECT_STAND_ASR_URL', 'https://asr.example.test/secret/v1')
    const sample = testAudioFile(Buffer.from('524946460000000057415645', 'hex').toString('base64'), 'wav')
    const request = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe('https://asr.example.test/secret/v1/audio/transcriptions')
      expect(init.redirect).toBe('error')
      expect(init.headers).toMatchObject({ Authorization: 'Bearer test-key' })
      const form = init.body as FormData
      expect(form.get('model')).toBe('large-v3-turbo')
      expect(form.get('language')).toBe('en')
      expect(form.get('file')).toBeInstanceOf(Blob)
      return Response.json({ text: 'A test recording.' })
    }) as unknown as typeof fetch
    expect(await transcribeAudio(standAsrUrl(), 'test-key', 'large-v3-turbo', sample, 'English', request)).toBe('A test recording.')
    expect(() => testAudioFile('bad!', 'wav')).toThrow()
  })

  it('checks actual containers with no extension and rejects non-audio bytes before sending', async () => {
    const mp4 = Uint8Array.from(Buffer.from('00000018667479706d703432', 'hex'))
    const downloadable = vi.fn(async () => new Response(mp4, { headers: { 'Content-Type': 'application/octet-stream' } })) as typeof fetch
    const file = await downloadAudio('https://cdn-ru.bitrix24.ru/audio', 'test.bitrix24.ru', '', 'audio/mp4', downloadable)
    expect(file.extension).toBe('mp4')
    const fake = vi.fn(async () => new Response('not audio', { headers: { 'Content-Type': 'application/octet-stream' } })) as typeof fetch
    await expect(downloadAudio('https://cdn-ru.bitrix24.ru/audio', 'test.bitrix24.ru', 'mp3', '', fake)).rejects.toMatchObject({ status: 400 })
    expect(() => testAudioFile(Buffer.from('not audio').toString('base64'), 'mp3')).toThrow()
    await expect(downloadAudio('https://cdn-ru.bitrix24.ru/audio', 'test.bitrix24.ru', 'mp3', '', fake, Date.now() + 1000)).rejects.toMatchObject({ status: 408 })
    expect(fake).toHaveBeenCalledTimes(1)
  })

  it.each([
    { mime: 'video/mp4', extension: 'mp4', asrMime: 'audio/mp4', bytes: '00000018667479706d703432' },
    { mime: 'video/webm', extension: 'webm', asrMime: 'audio/webm', bytes: '1a45dfa300000000' }
  ])('accepts a video message without extension and checks container: $mime', async ({ mime, extension, asrMime, bytes }) => {
    const url = 'https://cdn-ru.bitrix24.ru/private/video'
    const content = Uint8Array.from(Buffer.from(bytes, 'hex'))
    const downloadable = vi.fn(async () => new Response(content, { headers: { 'Content-Type': mime } })) as typeof fetch
    // Bitrix24 may provide MIME in the request or in the CDN response only.
    for (const markerMime of [mime, '']) {
      const file = await downloadAudio(url, 'test.bitrix24.ru', '', markerMime, downloadable)
      expect(file).toMatchObject({ extension, mime: asrMime, bytes: content })
      const request = vi.fn(async (_url: string, init: RequestInit) => {
        const form = init.body as FormData
        const attachment = form.get('file') as File
        expect(attachment.name).toBe('recording.' + extension)
        expect(attachment.type).toBe(asrMime)
        return Response.json({ text: 'Video transcription' })
      }) as typeof fetch
      expect(await transcribeAudio('https://asr.example.test/v1', 'test-key', 'large-v3-turbo', file, 'ru', request)).toBe('Video transcription')
      expect(request).toHaveBeenCalledTimes(1)
    }
    const fake = vi.fn(async () => new Response('not a video', { headers: { 'Content-Type': mime } })) as typeof fetch
    await expect(downloadAudio(url, 'test.bitrix24.ru', '', mime, fake)).rejects.toMatchObject({ status: 400 })
    const wrongContainer = vi.fn(async () => new Response(Uint8Array.from(Buffer.from('524946460000000057415645', 'hex')), { headers: { 'Content-Type': mime } })) as typeof fetch
    await expect(downloadAudio(url, 'test.bitrix24.ru', '', '', wrongContainer)).rejects.toMatchObject({ status: 400 })
  })

  it('does not authorize audio with the previously issued text address', () => {
    const key = Buffer.alloc(32, 9)
    const text = portalSegment('test', key)
    const productText = portalSegment('test', key, 'product-text')
    const audio = portalSegment('test', key, 'product-audio')
    const call = portalSegment('test', key, 'product-call')
    expect(memberIdFromSegment(text, key, 'product-audio')).toBeNull()
    expect(memberIdFromSegment(text, key, 'product-text')).toBeNull()
    expect(memberIdFromSegment(productText, key)).toBeNull()
    expect(memberIdFromSegment(productText, key, 'product-audio')).toBeNull()
    expect(memberIdFromSegment(productText, key, 'product-text')).toBe('test')
    expect(memberIdFromSegment(audio, key)).toBeNull()
    expect(memberIdFromSegment(audio, key, 'product-audio')).toBe('test')
    expect(memberIdFromSegment(call, key, 'product-audio')).toBeNull()
    expect(memberIdFromSegment(call, key, 'product-call')).toBe('test')
  })
})
