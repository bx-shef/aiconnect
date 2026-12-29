import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { memberIdFromSegment } from '../server/engine/address'

const key = Buffer.alloc(32, 7)
const env = { ...process.env, B24_TOKEN_ENC_KEY: key.toString('base64'), NUXT_PUBLIC_SITE_URL: 'https://example.test/aiconnect-ai/' }
const invoke = (...args: string[]) => spawnSync(process.execPath, ['--experimental-strip-types', 'scripts/engine-url.mjs', ...args], { env, encoding: 'utf8' })

describe('engine URL command', () => {
  it('prints one endpoint accepted by the server under the configured subpath', () => {
    const result = invoke('ABC123', 'audio')
    expect(result.status, result.stderr).toBe(0)
    const url = new URL(result.stdout.trim())
    const [, base, api, engine, segment, category] = url.pathname.split('/')
    expect([url.origin, base, api, engine, category]).toEqual(['https://example.test', 'aiconnect-ai', 'api', 'engine', 'audio'])
    expect(memberIdFromSegment(segment!, key, 'product-audio')).toBe('abc123')
    expect(memberIdFromSegment(segment!, key)).toBeNull()
    expect(result.stdout).toBe(url.href + '\n')
  })

  it.each([['bad/id', 'text'], ['abc', 'unknown'], ['abc', 'image'], ['abc', 'vision'], ['abc', 'classify'], ['abc'], ['abc', 'text', 'extra']])('rejects invalid arguments %j', (...args) => {
    const result = invoke(...args)
    expect(result.stderr).toContain('Usage:')
    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
  })
})
