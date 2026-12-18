import { setTimeout as delay } from 'node:timers/promises'

interface Recovery {
  backfill(): Promise<{ enqueued: number; skipped: number; unresolved: number }>
  recover(limit: number): Promise<{ processed: number; failed: number }>
}

export async function recoverInstalledSkills(sync: Recovery, signal: AbortSignal,
  report: (event: string, counts?: Record<string, number>) => void, pollMs = 10_000,
  backfillSystem?: (signal: AbortSignal) => Promise<void>) {
  const batchSize = 32
  let scanned = false
  let checkedSystem = false
  while (!signal.aborted) {
    if (!scanned) {
      try {
        const counts = await sync.backfill()
        if (counts.enqueued || counts.unresolved) report('skill_install.backfill', counts)
        scanned = true
      } catch {
        report('skill_install.backfill_failed')
      }
    }
    if (!checkedSystem && backfillSystem && !signal.aborted) {
      try {
        await backfillSystem(signal)
        checkedSystem = true
      } catch {
        if (!signal.aborted) report('plugin_install.system_backfill_failed')
      }
    }
    if (signal.aborted) return
    try {
      const { processed, failed } = await sync.recover(batchSize)
      if (failed) report('skill_install.retry_pending', { failed })
      if (processed >= batchSize && !failed) continue
    } catch {
      report('skill_install.recovery_failed')
    }
    if (!signal.aborted) {
      try { await delay(pollMs, undefined, { signal }) }
      catch (error) { if (!signal.aborted) throw error }
    }
  }
}
