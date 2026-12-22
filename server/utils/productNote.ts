import { createHash, createHmac } from 'node:crypto'
import { HELP_ARTICLES } from '#shared/helpArticles'
import { getPortal, productNoteKey, productSettingsKey, type KeyValue } from './tokenStore'
import { withKeyLock } from './keyLock'
import { LEGACY_HELP_ARTICLES } from './legacyHelpArticles'
import type { RestV3Call } from './b24Client'

const COLLECTION_NAME = 'AI Connect — справка'
interface NoteState {
  collectionId?: number
  articles: Record<string, number>
  articleRevision?: Record<string, number>
}
const HELP_REVISION = 2
interface CollectionItem { id: number, name: string, isArchived?: boolean, accessLevel?: string }
interface TreeItem { id: number, title: string }

const keyFor = (memberId: string, operation: string) => createHash('sha256').update('aiconnect-note|' + memberId + '|' + operation).digest('hex')
function articleMarker(memberId: string, collectionId: number, section: string): string {
  const secret = process.env.B24_TOKEN_ENC_KEY
  if (!secret) throw new Error('Missing server encryption key')
  return 'AI Connect — код комплекта: ' + createHmac('sha256', secret).update(memberId.toLowerCase() + '|' + collectionId + '|' + section).digest('hex')
}

async function ownedArticle(call: RestV3Call, memberId: string, collectionId: number, section: string, id: number): Promise<boolean> {
  const content = await call('note.document.content.get', { id }) as { item?: { markdown?: unknown } }
  return typeof content?.item?.markdown === 'string' && content.item.markdown.includes(articleMarker(memberId, collectionId, section))
}

/** Update only the unchanged published help. Keep attached images and any locally edited article. */
async function refreshArticle(call: RestV3Call, memberId: string, collectionId: number, article: typeof HELP_ARTICLES[number], id: number): Promise<void> {
  const result = await call('note.document.content.get', { id }) as { item?: { markdown?: unknown } }
  const markdown = result.item?.markdown
  const marker = articleMarker(memberId, collectionId, article.value)
  if (typeof markdown !== 'string' || !markdown.includes(marker)) return
  const normalize = (text: string) => text.replace(/\s+/g, ' ').trim()
  const segments = markdown.split(marker).flatMap(text => text.split(/\[\[(?:image|file|video)\b[^\]]*\]\]/g)).map(text => text.trim()).filter(Boolean)
  const current = normalize(segments.join(' '))
  const legacy = LEGACY_HELP_ARTICLES.some(item => item.value === article.value && normalize(item.content) === current)
  if (!legacy || segments.length !== 1 || !segments[0]) return
  await call('note.document.content.edit', { id, edits: [{ old: segments[0], new: article.content, replaceAll: false }] }, keyFor(memberId, `refresh:${collectionId}:${id}:${HELP_REVISION}`))
}

const validId = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0

export async function getProductNote(kv: KeyValue, memberId: string): Promise<NoteState> {
  return (await kv.getItem(productNoteKey(memberId)) as NoteState | null) ?? { articles: {} }
}

/** Install help in this portal. Persist progress after each successful write and adopt the named collection after reinstall. */
export async function ensureProductNote(kv: KeyValue, memberId: string, call: RestV3Call): Promise<NoteState> {
  await withKeyLock(productSettingsKey(memberId), async () => {
    if (!await getPortal(kv, memberId)) throw new Error('Portal installation is missing')
    const state = await getProductNote(kv, memberId)

    if (!state.collectionId) {
      const found: CollectionItem[] = []
      let afterCursor: unknown = undefined
      for (let page = 0; page < 20; page++) {
        const result = await call('note.collection.list', { pagination: { limit: 50, ...(afterCursor ? { afterCursor } : {}) } }) as { items?: CollectionItem[], nextCursor?: unknown }
        if (!Array.isArray(result?.items)) throw new Error('Invalid Note collection response')
        found.push(...result.items.filter(item => item.name === COLLECTION_NAME && !item.isArchived && validId(item.id)))
        afterCursor = result.nextCursor
        if (!afterCursor) break
        if (page === 19) throw new Error('Note collection list is too large')
      }
      if (found.length > 1) throw new Error('Multiple AI Connect knowledge bases found')
      if (found[0]) {
        if (found[0].accessLevel !== 'full') throw new Error('The existing knowledge base is not writable')
        const tree = await call('note.document.tree.list', { collectionId: found[0].id }) as { items?: TreeItem[], truncated?: boolean }
        if (!Array.isArray(tree?.items) || tree.truncated) throw new Error('Invalid Note document tree')
        // A partial import may contain only the last articles in the reading order.
        // Confirm ownership using any existing article from the managed collection.
        const known = HELP_ARTICLES.find(article => tree.items!.some(item => item.title === article.label && validId(item.id)))
        const existing = tree.items.find(item => item.title === known?.label && validId(item.id))
        if (!known || !existing || !await ownedArticle(call, memberId, found[0].id, known.value, existing.id)) throw new Error('Existing collection is not owned by AI Connect')
        state.collectionId = found[0].id
      } else {
        const result = await call('note.collection.add', { fields: { name: COLLECTION_NAME } }, keyFor(memberId, 'collection')) as { item?: CollectionItem }
        if (!validId(result?.item?.id)) throw new Error('Invalid Note collection creation response')
        state.collectionId = result.item.id
      }
      await kv.setItem(productNoteKey(memberId), state)
    }

    const result = await call('note.document.tree.list', { collectionId: state.collectionId }) as { items?: TreeItem[], truncated?: boolean }
    if (!Array.isArray(result?.items) || result.truncated) throw new Error('Invalid or truncated Note document tree')
    // Note inserts new root documents at the top of the sidebar.
    // Creating in reverse gives a fresh collection the reading order of HELP_ARTICLES.
    const revisions = state.articleRevision ??= {}
    for (const article of [...HELP_ARTICLES].reverse()) {
      const previousId = state.articles[article.value]
      if (validId(previousId) && result.items.some(item => item.id === previousId)) {
        if (revisions[article.value] !== HELP_REVISION) {
          await refreshArticle(call, memberId, state.collectionId, article, previousId)
          revisions[article.value] = HELP_REVISION
          await kv.setItem(productNoteKey(memberId), state)
        }
        continue
      }
      const match = result.items.filter(item => item.title === article.label && validId(item.id))
      if (match.length > 1) throw new Error('Duplicate help articles in Note')
      if (match[0]) {
        if (!await ownedArticle(call, memberId, state.collectionId!, article.value, match[0].id)) throw new Error('Existing article is not owned by AI Connect')
        await refreshArticle(call, memberId, state.collectionId, article, match[0].id)
        state.articles[article.value] = match[0].id
      } else {
        const markdown = article.content + '\n\n' + articleMarker(memberId, state.collectionId!, article.value)
        const created = await call('note.document.add', { fields: { collectionId: state.collectionId, title: article.label, markdown } }, keyFor(memberId, state.collectionId + ':' + article.value + ':' + (previousId ?? 'first'))) as { item?: TreeItem }
        if (!validId(created?.item?.id)) throw new Error('Invalid Note document creation response')
        state.articles[article.value] = created.item.id
      }
      revisions[article.value] = HELP_REVISION
      await kv.setItem(productNoteKey(memberId), state)
    }
  })
  return getProductNote(kv, memberId)
}
