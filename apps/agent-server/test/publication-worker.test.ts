import { expect, test, vi } from 'vitest'
import { createPublicationWorker } from '../src/modules/managed-skills/publication-worker.js'

test('recovers at startup, coalesces wakeups, waits for running work and stops the timer at shutdown', async t => {
  vi.useFakeTimers()
  t.onTestFinished(() => { vi.useRealTimers() })
  const controller = new AbortController()
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const recover = vi.fn(async () => {}).mockImplementationOnce(() => gate)
  const report = vi.fn()
  const worker = createPublicationWorker(recover, report)
  const running = worker.run(controller.signal)
  expect(recover).toHaveBeenCalledTimes(1)
  worker.wake()
  worker.wake()
  expect(recover).toHaveBeenCalledTimes(1)
  release()
  await vi.advanceTimersByTimeAsync(0)
  expect(recover).toHaveBeenCalledTimes(2)
  worker.wake()
  await vi.advanceTimersByTimeAsync(0)
  expect(recover).toHaveBeenCalledTimes(3)
  recover.mockRejectedValueOnce(new Error('sensitive details'))
  await vi.advanceTimersByTimeAsync(5_000)
  expect(recover).toHaveBeenCalledTimes(4)
  expect(report).toHaveBeenCalledTimes(1)
  expect(JSON.stringify(report.mock.calls)).not.toContain('sensitive')
  await vi.advanceTimersByTimeAsync(5_000)
  expect(recover).toHaveBeenCalledTimes(5)
  controller.abort()
  await running
  worker.wake()
  expect(vi.getTimerCount()).toBe(0)
  expect(recover).toHaveBeenCalledTimes(5)
})

test('shutdown drains the in-flight recovery without starting another scan', async () => {
  const controller = new AbortController()
  let release!: () => void
  const recover = vi.fn(() => new Promise<void>(resolve => { release = resolve }))
  const worker = createPublicationWorker(recover, vi.fn())
  const stopped = vi.fn()
  const running = worker.run(controller.signal).then(stopped)
  worker.wake()
  controller.abort()
  await Promise.resolve()
  expect(stopped).not.toHaveBeenCalled()
  release()
  await running
  expect(recover).toHaveBeenCalledTimes(1)
})
