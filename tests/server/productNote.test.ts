import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { HELP_ARTICLES } from '../../shared/helpArticles'
import { ensureProductNote } from '../../server/utils/productNote'
import { productNoteKey, removePortal, saveInstall, type KeyValue } from '../../server/utils/tokenStore'

const data = new Map<string, unknown>()
const kv: KeyValue = {
  getItem: async key => data.get(key) ?? null,
  setItem: async (key, value) => void data.set(key, structuredClone(value)),
  removeItem: async key => void data.delete(key)
}
beforeEach(async () => {
  data.clear()
  vi.stubEnv('B24_TOKEN_ENC_KEY', 'a'.repeat(64))
  await saveInstall(kv, { memberId: 'one', domain: 'one.bitrix24.ru', accessToken: 'AT', refreshToken: 'RT', expiresIn: 3600, applicationToken: 'app' })
})
afterEach(() => vi.unstubAllEnvs())

it('creates the tenant help collection once, resumes an interrupted import, and removes only local metadata on uninstall', async () => {
  const docs: { id: number, title: string, markdown: string }[] = []
  let fail = true
  const call = vi.fn(async (method: string, params?: Record<string, unknown>, key?: string) => {
    if (method === 'note.collection.list') return { items: [], nextCursor: null }
    if (method === 'note.collection.add') {
      expect(key).toBeTruthy()
      return { item: { id: 42 } }
    }
    if (method === 'note.document.content.get') return { item: docs.find(item => item.id === params?.id) }
    if (method === 'note.document.tree.list') return { items: [...docs], truncated: false }
    const fields = params?.fields as { collectionId: number, title: string, markdown: string }
    expect(fields.collectionId).toBe(42)
    expect(fields.markdown).toBeTruthy()
    expect(key).toBeTruthy()
    if (docs.length === 1 && fail) {
      fail = false
      throw new Error('temporary failure')
    }
    const item = { id: 100 + docs.length, title: fields.title, markdown: fields.markdown }
    docs.push(item)
    return { item }
  })
  await expect(ensureProductNote(kv, 'one', call)).rejects.toThrow('temporary failure')
  expect((await ensureProductNote(kv, 'one', call)).articles).toHaveProperty('license')
  expect(docs).toHaveLength(HELP_ARTICLES.length)
  const calls = call.mock.calls.length
  await ensureProductNote(kv, 'one', call)
  expect(call.mock.calls).toHaveLength(calls + 1)
  expect(docs).toHaveLength(HELP_ARTICLES.length)
  await removePortal(kv, 'one')
  expect(data.has(productNoteKey('one'))).toBe(false)
})
