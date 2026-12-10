import { expect, test, vi } from 'vitest'
import { recoverInstalledSkills } from '../src/installed-skill-recovery.js'

test('retries a failed historical scan, drains the journal in batches and exits on shutdown', async () => {
  const controller = new AbortController()
  const events: string[] = []
  const backfill = vi.fn().mockRejectedValueOnce(new Error('temporary database error'))
    .mockResolvedValue({ enqueued: 2, skipped: 0, unresolved: 1 })
  const recover = vi.fn().mockResolvedValueOnce({ processed: 0, failed: 0 })
    .mockResolvedValueOnce({ processed: 32, failed: 0 })
    .mockImplementationOnce(async () => {
      controller.abort()
      return { processed: 1, failed: 0 }
    })
  await recoverInstalledSkills({ backfill, recover }, controller.signal, event => events.push(event), 1)
  expect(backfill).toHaveBeenCalledTimes(2)
  expect(recover).toHaveBeenCalledTimes(3)
  expect(events).toEqual(['skill_install.backfill_failed', 'skill_install.backfill'])
})
