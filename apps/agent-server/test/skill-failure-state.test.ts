import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type TestContext } from 'vitest'
import { codexSkillLocation } from '../src/adapters/providers/codex/skill-location.js'
import { readFailures, saveFailures, recordFailures, dueForRetry } from '../src/modules/managed-skills/skill-failure-state.js'

const a = { skillCode: 'notes', skillId: '1', source: 'mine', sourceCommit: 'a'.repeat(40), version: 1 }
const failed = new Map([['notes', 'SKILL_NOT_FOUND']])
const pathName = '.agent-server-skill-errors.json'
async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'failure-state-'))
  t.onTestFinished(() => rm(root, { recursive: true, force: true }))
  return codexSkillLocation(root)
}

test('progressively backs off only repeated failures and resets on version change', () => {
  let prev = new Map()
  let now = 1_000
  for (const [index, delay] of [0, 60_000, 300_000, 1_800_000, 1_800_000].entries()) {
    const { errors, notices } = recordFailures(prev, [a], failed, new Set(), now)
    expect(notices).toMatchObject([{ state: 'unavailable', notify: !index, retryCount: index + 1 }])
    const failure = errors.get('notes')!
    expect(failure).toMatchObject({ firstFailedAt: 1000, lastFailedAt: now, nextRetryAt: now + delay })
    expect(dueForRetry(failure, new Set(), now + delay)).toBe(true)
    if (delay) expect(dueForRetry(failure, new Set(), now)).toBe(false)
    expect(dueForRetry(failure, new Set(['notes']), now)).toBe(true)
    now += delay + 50
    prev = errors
  }
  const waiting = recordFailures(prev, [a], new Map(), new Set(['notes']), now)
  expect(waiting.errors).toEqual(prev)
  expect(waiting.notices).toEqual([])
  expect(recordFailures(prev, [{ ...a, version: 2 }], failed, new Set(), now).notices)
    .toMatchObject([{ notify: true, retryCount: 1 }])
  expect(recordFailures(prev, [a], new Map(), new Set(), now).notices).toMatchObject([{ state: 'recovered' }])
  expect(recordFailures(prev, [], new Map(), new Set(), now)).toEqual({ errors: new Map(), notices: [] })
})

test('keeps per-project private failure state, removes it on recovery and refuses redirects', async t => {
  const location = await fixture(t)
  const { errors } = recordFailures(new Map(), [a], failed, new Set(), Date.now())
  expect(await readFailures(location)).toEqual(new Map())
  await saveFailures(location, errors)
  expect(await readFailures(location)).toEqual(errors)
  await saveFailures(location, new Map())
  expect(await readdir(location.directory)).toEqual([])
  const other = join(location.directory, 'other')
  await writeFile(other, 'no changes')
  await symlink(other, join(location.directory, pathName))
  await expect(readFailures(location)).rejects.toThrow()
  await expect(saveFailures(location, errors)).rejects.toThrow()
  expect(await readFile(other, 'utf8')).toBe('no changes')
})

test('an invalid record cannot be used as an authorization source', async t => {
  const location = await fixture(t)
  await mkdir(location.directory, { recursive: true, mode: 0o700 })
  await writeFile(join(location.directory, pathName), '[{"skillCode":"notes","path":"unexpected"}]', { mode: 0o600 })
  await expect(readFailures(location)).rejects.toThrow()
})

test('does not overwrite a changed receipt or delete an unrelated private file', async t => {
  const location = await fixture(t)
  const { errors } = recordFailures(new Map(), [a], failed, new Set(), 50)
  await saveFailures(location, errors)
  const file = join(location.directory, pathName)
  await writeFile(file, 'private data')
  await expect(saveFailures(location, new Map(), errors)).rejects.toThrow()
  expect(await readFile(file, 'utf8')).toBe('private data')
  const entry = errors.get('notes')
  await writeFile(file, JSON.stringify([entry, entry]))
  await expect(readFailures(location)).rejects.toThrow()
})
