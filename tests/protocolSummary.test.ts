import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'

it('summarizes contract shapes without exporting prompt, auth, callback or marker values', () => {
  const dir = mkdtempSync(join(tmpdir(), 'aiconnect-protocol-'))
  try {
    const path = join(dir, 'journal.json')
    writeFileSync(path, JSON.stringify([
      { category: 'text', body: { prompt: 'secret-prompt', payload_raw: 'zero_prompt', payload_provider: 'prompt', auth: { access_token: 'secret-token' }, callbackUrl: 'https://example.test/secret-callback', payload_markers: { user_message: 'secret-marker' } } },
      { category: 'text', body: { prompt: 'another-message', payload_raw: 'zero_prompt', payload_provider: 'prompt', auth: {}, callbackUrl: 'https://example.test/other', payload_markers: { user_message: 'other' } } },
      { category: 'text', body: { payload_raw: 'secret_opaque_value', payload_provider: 'unsafe raw value' } },
      { category: 'audio', body: 'unparsed' }
    ]))
    const result = spawnSync(process.execPath, ['scripts/protocol-summary.mjs', path], { encoding: 'utf8' })
    expect(result.status).toBe(0)
    expect(result.stdout).not.toMatch(/secret[-_]|unsafe raw value|another-message|example\.test/)
    const summary = JSON.parse(result.stdout)
    expect(summary).toMatchObject({ records: 4, skipped: 1, groups: expect.arrayContaining([expect.objectContaining({ promptCode: 'zero_prompt', count: 2, markers: 'user_message' })]) })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
