import { link, lstat, mkdir, mkdtemp, readFile, readlink, realpath, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type TestContext, vi } from 'vitest'
import { codexSkillLocation } from '../src/adapters/providers/codex/skill-location.js'
import { hasPendingInstall, readSkillPins, stageAvailableSkills, stageSkills } from '../src/adapters/providers/codex/skill-installer.js'
import { compareSkills, type SkillReference } from '../src/modules/managed-skills/skill-change-plan.js'
import { safeSkillSegment } from '../src/modules/managed-skills/git-repository.js'

vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return { ...fs, symlink: vi.fn(fs.symlink), unlink: vi.fn(fs.unlink) }
})

const pin = { skillCode: 'notes', source: 'mine', skillId: '1', version: 1, sourceCommit: 'a'.repeat(40) }
const next = { ...pin, version: 2, sourceCommit: 'b'.repeat(40) }
const foreign = { skillCode: '../résumé', source: 'repository', repositoryItemId: '2', version: 2,
  sourceCommit: 'c'.repeat(40), contentHash: 'd'.repeat(64) }

async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'skill-install-')))
  t.onTestFinished(() => rm(root, { recursive: true, force: true }))
  const location = codexSkillLocation(root)
  const path = (code: string) => join(location.directory, safeSkillSegment(code))
  const inventory = join(location.directory, '.agent-server-skills.json')
  const version = async (label: string) => {
    const directory = join(root, label)
    await mkdir(directory)
    await writeFile(join(directory, 'SKILL.md'), label)
    return directory
  }
  const one = await version('one')
  const two = await version('two')
  const plan = async (expected: SkillReference[]) => compareSkills('token', expected, await location.listInstalledSkills(expected))
  const stage = async (expected: SkillReference[]) => stageSkills(location, await plan(expected),
    new Map(expected.map(item => [item.skillCode, item.version === 1 ? one : two])))
  const available = async (expected: SkillReference[], targets = new Map(expected.map(item =>
    [item.skillCode, item.version === 1 ? one : two]))) => {
    const installed = await location.listInstalledSkills(expected, { repair: true })
    return stageAvailableSkills(location, compareSkills('token', expected, installed), targets)
  }
  return { root, location, path, inventory, one, two, stage, plan, available }
}

test('repairs missing and redirected managed links without following an invalid destination', async t => {
  const { location, path, one, two, stage, available } = await fixture(t)
  await (await stage([pin, foreign])).commit()
  const name = path(pin.skillCode)
  await unlink(name)
  await symlink(name, name)
  await unlink(path(foreign.skillCode))
  await expect(location.listInstalledSkills([pin, foreign])).rejects.toThrow()
  const damaged = await location.listInstalledSkills([pin, foreign], { repair: true })
  expect(damaged.map(item => item.damaged)).toEqual([true, true])
  const tx = await available([pin, foreign])
  expect(tx.failures.size).toBe(0)
  expect(await readlink(name)).toBe(one)
  expect(await readlink(path(foreign.skillCode))).toBe(two)
  await tx.commit()
  expect(await location.listInstalledSkills([pin, foreign])).toEqual([pin, foreign])
  await unlink(name)
  await symlink(two, name)
  await (await available([foreign])).commit()
  await expect(lstat(name)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await readFile(join(two, 'SKILL.md'), 'utf8')).toBe('two')
})

test('preserves unmanaged collisions while publishing only usable managed pins', async t => {
  const { location, path, one, two, stage, available } = await fixture(t)
  await (await stage([pin])).commit()
  await unlink(path(pin.skillCode))
  await mkdir(path(pin.skillCode))
  const userFile = join(path(pin.skillCode), 'SKILL.md')
  await writeFile(userFile, 'user skill')
  const local = { ...pin, skillCode: 'local' }
  const another = { ...pin, skillCode: 'another' }
  await symlink(one, path(local.skillCode))
  await writeFile(path(another.skillCode), 'personal')
  const tx = await available([pin, foreign, local, another])
  expect(tx.failures).toEqual(new Map([['notes', 'SKILL_NAME_CONFLICT'], ['local', 'SKILL_NAME_CONFLICT'],
    ['another', 'SKILL_NAME_CONFLICT']]))
  await tx.commit()
  expect(await readFile(userFile, 'utf8')).toBe('user skill')
  expect(await readlink(path(local.skillCode))).toBe(one)
  expect(await readFile(path(another.skillCode), 'utf8')).toBe('personal')
  expect(await readlink(path(foreign.skillCode))).toBe(two)
  expect(await readSkillPins(location)).toEqual([foreign])
})

test('isolates a bad target, rolls back old links, and does not leave failed pins discoverable', async t => {
  const { root, location, path, one, two, stage, available } = await fixture(t)
  await (await stage([pin])).commit()
  const alias = join(root, 'alias')
  await symlink(one, alias)
  const targets = new Map([[next.skillCode, alias], [foreign.skillCode, two]])
  const tx = await available([next, foreign], targets)
  expect(tx.failures).toEqual(new Map([[pin.skillCode, 'SKILL_INSTALL_FAILED']]))
  await expect(lstat(path(pin.skillCode))).rejects.toMatchObject({ code: 'ENOENT' })
  await tx.rollback()
  expect(await readlink(path(pin.skillCode))).toBe(one)
  expect(await readSkillPins(location)).toEqual([pin])
  await (await available([next, foreign], targets)).commit()
  await expect(lstat(path(pin.skillCode))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await readSkillPins(location)).toEqual([foreign])
  expect(await readFile(join(one, 'SKILL.md'), 'utf8')).toBe('one')
})

test('repair cannot overwrite a replacement that appears after staging', async t => {
  const { path, stage, available } = await fixture(t)
  await (await stage([pin])).commit()
  await unlink(path(pin.skillCode))
  const tx = await available([pin])
  await unlink(path(pin.skillCode))
  await writeFile(path(pin.skillCode), 'concurrent')
  await expect(tx.commit()).rejects.toThrow()
  await expect(tx.rollback()).rejects.toThrow()
  expect(await readFile(path(pin.skillCode), 'utf8')).toBe('concurrent')
})

test('retries one transient link creation and isolates repeated failures without retaining the old version', async t => {
  const { available, location, path, two } = await fixture(t)
  const error = Object.assign(new Error('Temporary file system failure'), { code: 'EIO' })
  const create = vi.mocked(symlink).mockClear().mockRejectedValueOnce(error)
  const first = await available([pin])
  expect(first.failures.size).toBe(0)
  expect(create).toHaveBeenCalledTimes(2)
  await first.commit()
  create.mockRejectedValueOnce(error).mockRejectedValueOnce(error)
  const update = await available([next, foreign])
  expect(update.failures.get(pin.skillCode)).toBe('SKILL_INSTALL_FAILED')
  await update.commit()
  await expect(lstat(path(pin.skillCode))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await readlink(path(foreign.skillCode))).toBe(two)
  expect(await readSkillPins(location)).toEqual([foreign])
  create.mockRejectedValueOnce(error).mockRejectedValueOnce(error)
  const addition = await available([pin, foreign])
  expect(addition.failures.get(pin.skillCode)).toBe('SKILL_INSTALL_FAILED')
  await addition.commit()
  expect(await readSkillPins(location)).toEqual([foreign])
  expect(await hasPendingInstall(location)).toBe(false)
})

test('aborts when revocation cannot remove a prior managed link', async t => {
  const { location, path, stage, available, one } = await fixture(t)
  await (await stage([pin])).commit()
  const remove = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  const fail = vi.mocked(unlink).mockImplementation(async entry => {
    if (entry === path(pin.skillCode)) throw Object.assign(new Error('Cannot unlink'), { code: 'EPERM' })
    await remove.unlink(entry)
  })
  try { await expect(available([])).rejects.toThrow('Cannot unlink') }
  finally { fail.mockReset() }
  expect(await readlink(path(pin.skillCode))).toBe(one)
  expect(await readSkillPins(location)).toEqual([pin])
  expect(await hasPendingInstall(location)).toBe(false)
})

test('does not claim a new foreign symlink after a plan was built or a first add was interrupted', async t => {
  const { location, path, stage, plan, available, one, two } = await fixture(t)
  await (await stage([pin])).commit()
  const stale = await plan([next])
  await unlink(path(pin.skillCode))
  await symlink(two, path(pin.skillCode))
  await expect(stageAvailableSkills(location, stale, new Map([[next.skillCode, two]]))).rejects.toThrow()
  expect(await readlink(path(pin.skillCode))).toBe(two)
  await (await available([])).commit()
  await stage([pin])
  await unlink(path(pin.skillCode))
  await symlink(two, path(pin.skillCode))
  const result = await available([pin])
  expect(result.failures.get(pin.skillCode)).toBe('SKILL_NAME_CONFLICT')
  await result.commit()
  expect(await readlink(path(pin.skillCode))).toBe(two)
  expect(await readFile(join(one, 'SKILL.md'), 'utf8')).toBe('one')
})

test('refuses a different redirected link inserted between damage inspection and repair', async t => {
  const { location, path, stage, one, two, root } = await fixture(t)
  await (await stage([pin])).commit()
  const name = path(pin.skillCode)
  await unlink(name)
  for (const damaged of [undefined, two]) {
    if (damaged) await symlink(damaged, name)
    const current = await location.listInstalledSkills([pin], { repair: true })
    const plan = compareSkills('token', [pin], current)
    if (damaged) await unlink(name)
    await symlink(root, name)
    await expect(stageAvailableSkills(location, plan, new Map([[pin.skillCode, one]]))).rejects.toThrow()
    expect(await readlink(name)).toBe(root)
    await unlink(name)
  }
})

test('stages a guarded link diff, then atomically publishes pins without paths or transient flags', async t => {
  const { location, path, inventory, one, two, stage } = await fixture(t)
  const transaction = await stage([pin, foreign])
  expect(await hasPendingInstall(location)).toBe(true)
  await expect(lstat(inventory)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await readlink(path(pin.skillCode))).toBe(one)
  expect(await readlink(path(foreign.skillCode))).toBe(two)
  await transaction.commit()
  expect(await hasPendingInstall(location)).toBe(false)
  expect((await lstat(inventory)).mode & 0o777).toBe(0o600)
  expect(await readFile(inventory, 'utf8')).not.toContain(one)
  expect(await readSkillPins(location)).toEqual([pin, foreign])
  expect(await location.listInstalledSkills([pin, foreign])).toEqual([pin, foreign])
  const stable = await lstat(path(foreign.skillCode))
  await (await stage([next, foreign])).commit()
  expect(await readlink(path(pin.skillCode))).toBe(two)
  expect((await lstat(path(foreign.skillCode))).ino).toBe(stable.ino)
  await (await stage([])).commit()
  expect(await location.hasInventory()).toBe(false)
  expect(await readSkillPins(location)).toEqual([])
  expect(await readFile(join(two, 'SKILL.md'), 'utf8')).toBe('two')
})

test('repairs dangling links, replaces stale targets for identical pins and can roll back prior to commit', async t => {
  const { location, path, one, two, stage, plan } = await fixture(t)
  await (await stage([pin])).commit()
  const staged = await stage([next, foreign])
  await staged.rollback()
  expect(await readSkillPins(location)).toEqual([pin])
  expect(await readlink(path(pin.skillCode))).toBe(one)
  await expect(lstat(path(foreign.skillCode))).rejects.toMatchObject({ code: 'ENOENT' })
  const removal = await stage([])
  await removal.rollback()
  expect(await readlink(path(pin.skillCode))).toBe(one)
  await rm(one, { recursive: true })
  await (await stageSkills(location, await plan([pin]), new Map([[pin.skillCode, two]]))).commit()
  expect(await readlink(path(pin.skillCode))).toBe(two)
  await unlink(path(pin.skillCode))
  expect((await plan([pin])).update[0]?.current.damaged).toBe(true)
  await (await stage([next])).commit()
  expect(await readSkillPins(location)).toEqual([next])
})

test('an interrupted add, replacement or removal is recoverable from the next authorized plan', async t => {
  const { location, stage, path, one } = await fixture(t)
  await stage([pin, foreign])
  await (await stage([pin])).commit()
  expect(await readSkillPins(location)).toEqual([pin])
  const replacement = { ...pin, source: 'market', version: 2 }
  await stage([replacement])
  await (await stage([replacement])).commit()
  expect(await readSkillPins(location)).toEqual([replacement])
  await stage([])
  await (await stage([pin])).commit()
  expect(await readlink(path(pin.skillCode))).toBe(one)
  expect(await hasPendingInstall(location)).toBe(false)
})

test('preserves unrelated skills, refuses ordinary directories even with a forged receipt and never follows a foreign link', async t => {
  const { location, stage, inventory, path, one, two } = await fixture(t)
  await location.ensureDirectory(true)
  const custom = path('custom')
  await mkdir(custom)
  const name = path(pin.skillCode)
  await mkdir(name)
  await writeFile(join(name, 'SKILL.md'), 'user')
  await expect(stage([pin])).rejects.toThrow()
  await writeFile(inventory, JSON.stringify([pin]), { mode: 0o600 })
  await expect(stage([])).rejects.toThrow()
  expect(await readFile(join(name, 'SKILL.md'), 'utf8')).toBe('user')
  await rm(name, { recursive: true })
  await unlink(inventory)
  await (await stage([pin])).commit()
  await unlink(name)
  await symlink(two, name)
  await expect(stage([])).rejects.toThrow()
  expect(await readlink(name)).toBe(two)
  expect(await readFile(join(one, 'SKILL.md'), 'utf8')).toBe('one')
  expect((await lstat(custom)).isDirectory()).toBe(true)
})

test('unsafe file targets and receipt aliases fail before any managed skill changes', async t => {
  const { location, stage, path, inventory, root, one, two, plan } = await fixture(t)
  await (await stage([pin])).commit()
  await unlink(join(two, 'SKILL.md'))
  await symlink(join(one, 'SKILL.md'), join(two, 'SKILL.md'))
  await expect(stage([next])).rejects.toThrow()
  await expect(stageSkills(location, await plan([next]), new Map())).rejects.toThrow()
  expect(await readlink(path(pin.skillCode))).toBe(one)
  await link(inventory, join(root, 'hardlink'))
  await expect(readSkillPins(location)).rejects.toThrow()
  await unlink(inventory)
  await symlink(join(root, 'hardlink'), inventory)
  await expect(readSkillPins(location)).rejects.toThrow()
})

test('concurrent edits block rollback from overwriting user files', async t => {
  const { stage, path } = await fixture(t)
  const transaction = await stage([pin])
  const name = path(pin.skillCode)
  await unlink(name)
  await writeFile(name, 'user')
  await expect(transaction.rollback()).rejects.toThrow()
  expect(await readFile(name, 'utf8')).toBe('user')
})

test('a stale removal cannot delete a newer pin and malformed receipts cannot supply paths', async t => {
  const { stage, inventory, plan, location, path, two } = await fixture(t)
  await (await stage([pin])).commit()
  const stale = await plan([])
  await (await stage([next])).commit()
  await expect(stageSkills(location, stale, new Map())).rejects.toThrow()
  expect(await readlink(path(pin.skillCode))).toBe(two)
  for (const pins of [[{ ...pin, path: '../outside' }], [pin, pin]]) {
    await writeFile(inventory, JSON.stringify(pins))
    await expect(readSkillPins(location)).rejects.toThrow()
  }
})

test('retrying a partially applied deletion recognizes the previous links still on disk', async t => {
  const { location, stage, path, one } = await fixture(t)
  await (await stage([pin, foreign])).commit()
  await stage([])
  await symlink(one, path(pin.skillCode))
  await (await stage([])).commit()
  expect(await readSkillPins(location)).toEqual([])
  await expect(lstat(path(pin.skillCode))).rejects.toMatchObject({ code: 'ENOENT' })
})

test('rejects redirected checkout parents and refuses publication over a changed receipt', async t => {
  const { root, location, path, one, plan, inventory, stage } = await fixture(t)
  const alias = join(root, 'alias')
  await symlink(root, alias)
  await expect(stageSkills(location, await plan([pin]), new Map([[pin.skillCode, join(alias, 'one')]]))).rejects.toThrow()
  const transaction = await stage([pin])
  await writeFile(inventory, 'user data', { mode: 0o600 })
  await expect(transaction.commit()).rejects.toThrow()
  await transaction.rollback()
  await expect(lstat(path(pin.skillCode))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await readFile(inventory, 'utf8')).toBe('user data')
  expect(await readFile(join(one, 'SKILL.md'), 'utf8')).toBe('one')
})
