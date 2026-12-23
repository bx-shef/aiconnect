import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = join(import.meta.dirname, '..')
const read = (path: string) => readFileSync(join(root, path), 'utf8')
const html = read('server/assets/landing/index.html')
const form = read('server/assets/landing/b24-form.html')

describe('AI Connect public landing', () => {
  it('has canonical offer, price, trial, SEO and local assets', () => {
    expect(html).toContain('<link rel="canonical" href="https://aiconnect.bx-shef.by/">')
    expect(html).toContain('400')
    expect(html).toContain('15 дней')
    expect(html).toContain('https://cowork.bx-shef.by/toolsai')
    expect(html).toContain('AI Connect не поддерживает генерацию изображений')
    expect(html).not.toContain('https://cowork.bx-shef.by/ai-connect')
    const ld = /<script type="application\/ld\+json">([\s\S]+?)<\/script>/.exec(html)
    expect(JSON.parse(ld![1]!)).toMatchObject({ '@context': 'https://schema.org' })
    for (const asset of ['favicon.svg', 'cookie-consent.js', 'brand/cornflower-iris-96.png', 'brand/cornflower-white-96.png', 'og-ai-connect.jpg', 'ai-connect.md', 'llms.txt', 'robots.txt', 'sitemap.xml']) {
      expect(existsSync(join(root, 'public', asset)), asset).toBe(true)
    }
    expect(read('public/sitemap.xml')).toContain('<loc>https://aiconnect.bx-shef.by/</loc>')
  })

  it('locks CRM attribution to the published AI Connect trial form', () => {
    expect(html).toContain('b24-form.html?product=shef.aiconnect&amp;type=trial')
    expect(form).toContain('var product = \'shef.aiconnect\'')
    expect(form).toContain('var type = \'trial\'')
    expect(form).toContain('inline/5/8i8drp')
    expect(form).toContain('https://cdn-ru.bitrix24.by/b37817748/crm/form/loader_5.js')
    expect(form).toContain('form.setProperty(\'param_product\', product)')
    expect(form).toContain('form.setProperty(\'param_type\', type)')
    expect(form).toContain('url.search = new URLSearchParams({ product: product, type: type }).toString()')
    expect(form).toContain('BxConsent.granted()')
    expect(form).not.toContain('qs.get(\'script\')')
    expect(form).toContain('noindex, nofollow')
  })
})
