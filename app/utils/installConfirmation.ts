const delays = [1000, 2000, 3000, 4000, 6000, 0]

/** Zero means no record; null from the reader means access is denied. */
export async function observeInstallRecord(
  baseline: number | null,
  read: () => Promise<number | null>
): Promise<'confirmed' | 'pending'> {
  if (baseline === null || !Number.isSafeInteger(baseline) || baseline < 0) return 'pending'
  for (const delay of delays) {
    const current = await read().catch(() => 0)
    if (current === null) return 'pending'
    if (current > baseline) return 'confirmed'
    if (delay) await new Promise(resolve => setTimeout(resolve, delay))
  }
  return 'pending'
}
