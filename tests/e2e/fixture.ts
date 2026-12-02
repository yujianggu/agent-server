import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test as base } from '@playwright/test'

export { expect, type Page } from '@playwright/test'

type InstrumentedWindow = Window & { __coverage__?: object; captureAgentCoverage?: (data: object) => Promise<void> }

export const test = base.extend<{ browserCoverage: void }>({
  browserCoverage: [async ({ context }, use) => {
    const directory = process.env.AGENT_E2E_COVERAGE_DIR
    if (!directory) return use()
    const snapshots: object[] = []
    await context.exposeBinding('captureAgentCoverage', (_, data: object) => { snapshots.push(data) })
    await context.addInitScript(() => {
      const scope = window as InstrumentedWindow
      window.addEventListener('pagehide', () => {
        if (scope.__coverage__) void scope.captureAgentCoverage?.(scope.__coverage__)
      })
    })
    await use()
    for (const page of context.pages()) {
      const coverage = await page.evaluate(() => (window as InstrumentedWindow).__coverage__)
      if (coverage) snapshots.push(coverage)
    }
    if (snapshots.length) await writeFile(join(directory, randomUUID() + '.json'), JSON.stringify(snapshots))
  }, { auto: true }],
})
