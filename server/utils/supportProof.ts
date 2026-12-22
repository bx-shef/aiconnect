import { createHash } from 'node:crypto'

const proofs = new Map<string, number>()
const ttl = 45_000
const maxProofs = 1024

/** Only a request already authenticated by the product backend may receive a proof. */
export function registerSupportProof(raw: string, now = Date.now()): string {
  for (const [hash, expiry] of proofs) if (expiry <= now) proofs.delete(hash)
  if (proofs.size >= maxProofs) throw new Error('Support proof capacity reached')
  const hash = createHash('sha256').update(raw).digest('hex')
  proofs.set(hash, now + ttl)
  return hash
}

export function consumeSupportProof(hash: string, now = Date.now()): boolean {
  const expiry = proofs.get(hash)
  proofs.delete(hash)
  return expiry !== undefined && expiry > now
}

export function discardSupportProof(hash: string): void {
  proofs.delete(hash)
}
