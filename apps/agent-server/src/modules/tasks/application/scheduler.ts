import { setTimeout as delay } from 'node:timers/promises'
import type { ReportEvent } from '../../turns/application/runner.js'
import type { TaskRepository } from '../ports/task-repository.js'

export async function runScheduler(tasks: Pick<TaskRepository, 'dispatchNext'>, signal: AbortSignal, report: ReportEvent) {
  while (!signal.aborted) {
    try {
      for (let claimed = 0; claimed < 16 && !signal.aborted; claimed++) {
        if (!await tasks.dispatchNext()) break
      }
    } catch {
      report('scheduler.poll_failed')
    }
    await delay(1000, undefined, { signal }).catch(() => {})
  }
}
