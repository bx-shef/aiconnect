import { describe, expect, it } from 'vitest'
import { joinSiteUrl, siteUrlFallback } from '#shared/utils/siteUrl'

describe('joinSiteUrl', () => {
  it('без подпути — как раньше', () => {
    expect(joinSiteUrl('https://app.example.com', '/api/b24/events').toString()).toBe('https://app.example.com/api/b24/events')
    expect(joinSiteUrl('https://app.example.com/', '/api/engine/x.y/text').toString()).toBe('https://app.example.com/api/engine/x.y/text')
  })

  it('сохраняет подпуть сайта, слэш на конце не важен', () => {
    expect(joinSiteUrl('https://stand.example.com/aiconnect-ai', '/api/b24/events').toString()).toBe('https://stand.example.com/aiconnect-ai/api/b24/events')
    expect(joinSiteUrl('https://stand.example.com/aiconnect-ai/', '/api/engine/x.y/text').toString()).toBe('https://stand.example.com/aiconnect-ai/api/engine/x.y/text')
    expect(joinSiteUrl('https://stand.example.com/a/b//', 'api/x').toString()).toBe('https://stand.example.com/a/b/api/x')
  })

  it('query и hash самого адреса сайта отбрасываются', () => {
    expect(joinSiteUrl('https://h.example.com/p?x=1#y', '/api/z').toString()).toBe('https://h.example.com/p/api/z')
  })

  it('неабсолютный адрес сайта — исключение', () => {
    expect(() => joinSiteUrl('', '/api/z')).toThrow()
  })

  it('путь, уводящий за пределы сайта, — исключение', () => {
    expect(() => joinSiteUrl('https://h.example.com/p', '//evil.com/x')).toThrow()
    expect(() => joinSiteUrl('https://h.example.com', '//evil.com/x')).toThrow()
    expect(() => joinSiteUrl('https://h.example.com/p', 'https://evil.com/a')).toThrow()
    expect(() => joinSiteUrl('https://h.example.com/p', '/../x')).toThrow()
    expect(() => joinSiteUrl('https://h.example.com', '/a/../../x')).toThrow()
  })

  it('адрес сайта: только http(s), без логина и пароля', () => {
    expect(() => joinSiteUrl('ftp://h.example.com', '/api/z')).toThrow()
    expect(() => joinSiteUrl('javascript:alert(1)', '/api/z')).toThrow()
    expect(() => joinSiteUrl('https://user:pass@h.example.com', '/api/z')).toThrow()
    expect(() => joinSiteUrl('https://user@h.example.com', '/api/z')).toThrow()
    expect(joinSiteUrl('http://localhost:3000', '/api/z').toString()).toBe('http://localhost:3000/api/z')
  })
})

describe('siteUrlFallback', () => {
  it('источник запроса плюс baseURL приложения', () => {
    expect(siteUrlFallback('https://h.example.com', '/')).toBe('https://h.example.com/')
    expect(siteUrlFallback('https://h.example.com', '/aiconnect-ai/')).toBe('https://h.example.com/aiconnect-ai/')
    expect(siteUrlFallback('https://h.example.com', '/aiconnect-ai')).toBe('https://h.example.com/aiconnect-ai')
    expect(siteUrlFallback('https://h.example.com', '')).toBe('https://h.example.com/')
  })
  it('вместе с joinSiteUrl даёт адрес под подпутём', () => {
    expect(joinSiteUrl(siteUrlFallback('https://h.example.com', '/aiconnect-ai/'), '/api/b24/events').toString()).toBe('https://h.example.com/aiconnect-ai/api/b24/events')
  })
})
