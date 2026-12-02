import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import coverage from 'istanbul-lib-coverage'
import report from 'istanbul-lib-report'
import reports from 'istanbul-reports'

const directory = await mkdtemp(join(tmpdir(), 'agent-server-coverage-'))
const browser = join(directory, 'browser')
const unit = join(directory, 'unit')
await mkdir(browser)
const env = { ...process.env, AGENT_E2E_COVERAGE_DIR: browser, AGENT_UNIT_COVERAGE_DIR: unit }

function run(script, ...args) {
  const executable = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  const result = spawnSync(executable, ['exec', '--', script, ...args], { env, stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${script} exited with status ${result.status}`)
}

try {
  run('vitest', 'run', '--coverage')
  run('playwright', 'test')
  const map = coverage.createCoverageMap(JSON.parse(await readFile(join(unit, 'coverage-final.json'), 'utf8')))
  const files = await readdir(browser)
  if (!files.length) throw new Error('Playwright did not record browser coverage')
  for (const file of files) {
    const snapshots = JSON.parse(await readFile(join(browser, file), 'utf8'))
    for (const snapshot of snapshots) map.merge(snapshot)
  }
  const context = report.createContext({ dir: 'coverage', coverageMap: map })
  reports.create('text-summary').execute(context)
  reports.create('html').execute(context)
  if (map.getCoverageSummary().lines.pct < 80) {
    throw new Error('Combined test line coverage is below 80%')
  }
} finally {
  await rm(directory, { recursive: true, force: true })
}
