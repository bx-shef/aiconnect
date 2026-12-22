import { expect, it } from 'vitest'
import { consumeSupportProof, discardSupportProof, registerSupportProof } from '../../server/utils/supportProof'

it('proves only the exact authorized body once and expires the proof', () => {
  const hash = registerSupportProof('authorized', 100)
  expect(consumeSupportProof('0'.repeat(64), 101)).toBe(false)
  expect(consumeSupportProof(hash, 101)).toBe(true)
  expect(consumeSupportProof(hash, 102)).toBe(false)
  const expired = registerSupportProof('expired', 100)
  expect(consumeSupportProof(expired, 45100)).toBe(false)
  const discarded = registerSupportProof('discarded', 100)
  discardSupportProof(discarded)
  expect(consumeSupportProof(discarded, 101)).toBe(false)
})
