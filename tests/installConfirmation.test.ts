import { afterEach, expect, it, vi } from 'vitest'
import { observeInstallRecord } from '../app/utils/installConfirmation'

afterEach(() => vi.useRealTimers())

it('waits for a newer installation record', async () => {
  vi.useFakeTimers()
  const read = vi.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(2)
  const confirmation = observeInstallRecord(1, read)
  await vi.advanceTimersByTimeAsync(1000)
  expect(await confirmation).toBe('confirmed')
  expect(read).toHaveBeenCalledTimes(2)
})

it('confirms the first installation after an empty baseline', async () => {
  expect(await observeInstallRecord(0, async () => 1)).toBe('confirmed')
})

it('leaves an unchanged record unconfirmed after the bounded wait', async () => {
  vi.useFakeTimers()
  const read = vi.fn().mockResolvedValue(1)
  const confirmation = observeInstallRecord(1, read)
  await vi.advanceTimersByTimeAsync(16_000)
  expect(await confirmation).toBe('pending')
  expect(read).toHaveBeenCalledTimes(6)
})

it.each([null, -1])('never confirms installation from an invalid baseline (%s)', async (baseline) => {
  const read = vi.fn()
  expect(await observeInstallRecord(baseline, read)).toBe('pending')
  expect(read).not.toHaveBeenCalled()
})

it('stops on an authorization failure', async () => {
  const read = vi.fn().mockResolvedValue(null)
  expect(await observeInstallRecord(1, read)).toBe('pending')
  expect(read).toHaveBeenCalledTimes(1)
})
