import { createManagedPluginService } from '../managed-plugins/service.js'
import { createManagedSkillService, type ManagedSkills } from './service.js'

// Keep a single scan in flight per package kind. Wakeups during a scan trigger
// one follow-up pass, including when a new request arrived after the last claim.
export function createPublicationWorker(recover: () => Promise<void>, failed: () => void, pollMs = 5_000) {
  let requested = false
  let resume: (() => void) | undefined
  function wake() {
    requested = true
    resume?.()
  }
  function wait() {
    return new Promise<void>(resolve => {
      const timer = setTimeout(finish, pollMs)
      function finish() {
        clearTimeout(timer)
        resume = undefined
        resolve()
      }
      resume = finish
    })
  }
  async function run(signal: AbortSignal) {
    signal.addEventListener('abort', wake, { once: true })
    try {
      while (!signal.aborted) {
        requested = false
        try { await recover() }
        catch { failed() }
        if (!signal.aborted && !requested) await wait()
      }
    } finally { signal.removeEventListener('abort', wake) }
  }
  return { run, wake }
}

export function publicationRuntime(options: ManagedSkills | undefined, kind: 'skill' | 'plugin',
  report: (event: string, fields?: { requestId: string; code: string; version: number }) => void) {
  if (!options) return
  const service = kind === 'skill' ? createManagedSkillService(options) : createManagedPluginService(options)
  const worker = createPublicationWorker(
    () => service.recoverPublications(fields => report(kind + '_publication.attempt_failed', fields)),
    () => report(kind + '_publication.recovery_failed'))
  return { options: { ...options, wakePublications: worker.wake }, run: worker.run }
}
