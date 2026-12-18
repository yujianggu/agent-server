import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { isBuiltin } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi, type TestContext } from 'vitest'
import { withAuditUser } from '../src/audit-actor.js'
import { seedAdminSkillInstallations } from './admin-skill-installations-fixture.js'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { codexSkillLocation } from '../src/adapters/providers/codex/skill-location.js'
import { MockProvider } from '../src/adapters/providers/mock.js'
import { createMarketRuntime } from '../src/market-runtime.js'
import { markSkillChange } from '../src/modules/managed-skills/resource-changes.js'
import type { SkillReference } from '../src/modules/managed-skills/skill-change-plan.js'
import { createRunner } from '../src/modules/turns/application/runner.js'

const owner = { userId: 'owner' }
const notes = { skillCode: 'notes', source: 'mine', skillId: '1', version: 2, sourceCommit: 'a'.repeat(40) }
const project = { ...owner, projectKind: 'project' as const, projectId: '5' }
const personal = { ...owner, projectKind: 'personal' as const, projectId: '8' }

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'skill-scope-'))
  const db = await openDatabase(isBuiltin('node:sqlite') ? { databaseUrl: 'sqlite::memory:' } : {})
  t.onTestFinished(async () => {
    await db.close()
    await rm(dir, { recursive: true, force: true })
  })
  const git = join(dir, 'git')
  const { store, managedSkills } = createMarketRuntime(db, join(dir, 'market'),
    { skill_repo_dir: git, plugin_repo_dir: join(dir, 'plugins') })
  await store.ensureLocalActor(owner)
  const location = codexSkillLocation(dir)
  const current = () => db.transaction(async tx => {
    await markSkillChange(tx, owner.userId)
    const [row] = await tx.rows<{ change_token: string }>("SELECT change_token FROM user_resource_changes WHERE resource_type='skill'")
    return row!.change_token
  })
  const token = await current()
  const metadata = join(location.directory, '.agent-server-skills.json')
  const marker = join(location.directory, '.change-token')
  const save = async (pins: SkillReference[]) => {
    await location.ensureDirectory(true)
    await writeFile(metadata, JSON.stringify(pins), { mode: 0o600 })
    for (const pin of pins) {
      const root = join(location.directory, pin.skillCode)
      await mkdir(root, { mode: 0o700, recursive: true })
      await writeFile(join(root, 'SKILL.md'), 'test')
    }
  }
  const select = vi.spyOn(managedSkills.repository, 'effectiveChatSkills').mockResolvedValue([notes])
  return { db, location, select, marker, metadata, store, token, current, save, git, resolver: managedSkills.skillChanges }
}

test('an empty diff advances only this project, and the next chat skips both inventories', async t => {
  const { location, token, select, marker, resolver, save, git } = await fixture(t)
  const read = vi.spyOn(location, 'listInstalledSkills')
  await save([notes])
  expect(await resolver.inspect(project, location, token)).toBeUndefined()
  expect(select).toHaveBeenCalledWith(owner, project.projectId)
  expect(await readFile(marker, 'utf8')).toBe(token)
  expect(await resolver.inspect(project, location, token)).toBeUndefined()
  expect(read).toHaveBeenCalledTimes(1)
  expect(select).toHaveBeenCalledTimes(1)
  await expect(readdir(git)).rejects.toMatchObject({ code: 'ENOENT' })
})

test('first use, inherited fallback and fresh environments return changes without installing or acknowledging', async t => {
  const { location, token, select, marker, resolver, save } = await fixture(t)
  expect((await resolver.inspect(personal, location, token))?.add).toEqual([notes])
  expect(select).toHaveBeenCalledWith(owner, undefined)
  await expect(readdir(location.directory)).rejects.toMatchObject({ code: 'ENOENT' })
  const override = { ...notes, version: 3 }
  await save([override])
  await writeFile(marker, 'previous')
  expect((await resolver.inspect(project, location, token))?.update).toEqual([{ current: override, target: notes }])
  expect((await resolver.inspect(project, null, token))?.add).toEqual([notes])
  expect(await readFile(marker, 'utf8')).toBe('previous')
  expect(await resolver.inspect(personal, null, null)).toBeUndefined()
})

test('missing local file requires repair, last uninstall removes only managed entries, conflicts fail safely', async t => {
  const { location, token, select, resolver, save, metadata } = await fixture(t)
  await save([notes])
  const entry = join(location.directory, 'notes', 'SKILL.md')
  await rm(entry)
  expect((await resolver.inspect(project, location, token))?.update[0]?.current.damaged).toBe(true)
  await symlink(metadata, entry)
  await expect(resolver.inspect(project, location, token)).rejects.toThrow()
  await rm(entry)
  await save([notes])
  await mkdir(join(location.directory, 'custom'))
  select.mockResolvedValueOnce([])
  expect((await resolver.inspect(project, location, token))?.remove).toEqual([notes])
  await rm(metadata)
  await expect(resolver.inspect(project, location, token)).rejects.toThrow(/conflict/)
  await writeFile(metadata, 'not-json')
  await expect(resolver.inspect(project, location, token)).rejects.toThrow()
  expect(await readFile(entry, 'utf8')).toBe('test')
})

test('a concurrent database change cannot validate an old plan or mark the new token as processed', async t => {
  const { location, token, select, resolver, current, save, marker } = await fixture(t)
  await save([notes])
  select.mockImplementationOnce(async () => {
    await current()
    return [notes]
  }).mockResolvedValue([])
  expect((await resolver.inspect(project, location, token))?.remove).toEqual([notes])
  await expect(readFile(marker)).rejects.toMatchObject({ code: 'ENOENT' })
})

test('a new authorized turn reports pending work, errors remain isolated, and no token is sent to the model', async t => {
  const { token, store, resolver } = await fixture(t)
  const report = vi.fn()
  const provider = new MockProvider({ delayMs: 0 })
  const run = vi.spyOn(provider, 'run')
  const inspect = vi.spyOn(resolver, 'inspect')
  const runner = createRunner(store, provider, 10, report, undefined, undefined, false, undefined, resolver)
  runner.start()
  try {
    const submit = async (key: string) => {
      const result = await store.submit(owner, key, { text: 'Hello', providerId: 'codex' })
      await vi.waitFor(async () => {
        expect((await store.detail(owner, result.conversationId, 5)).turns[0]?.status).toBe('completed')
      })
      return result
    }
    const first = await submit('first')
    expect(inspect).toHaveBeenCalledWith(expect.objectContaining({ userId: 'owner', projectKind: 'personal' }), null, token)
    expect(report).toHaveBeenCalledWith('turn.skill_changes_pending', expect.objectContaining({ turnId: first.turnId }))
    expect(JSON.stringify(run.mock.calls)).not.toContain(token)
    inspect.mockRejectedValueOnce(new Error('private path'))
    const second = await submit('second')
    expect(report).toHaveBeenCalledWith('turn.skill_change_check_failed', { turnId: second.turnId })
    expect(JSON.stringify(report.mock.calls)).not.toContain('private path')
  } finally { await runner.close() }
})

test('no tokens and no receipt avoid all detailed reads, but local residue still needs cleanup', async t => {
  const { location, resolver, select, save, db } = await fixture(t)
  await db.transaction(tx => tx.run('DELETE FROM user_resource_changes'))
  const read = vi.spyOn(location, 'listInstalledSkills')
  expect(await resolver.inspect(personal, location, null)).toBeUndefined()
  expect(read).not.toHaveBeenCalled()
  expect(select).not.toHaveBeenCalled()
  await save([notes])
  select.mockResolvedValue([])
  expect((await resolver.inspect(personal, location, null))?.remove).toEqual([notes])
})

test('a project inherits other user skills while its own pin wins, then removing the override restores the user pin', async t => {
  const { db, select, location, token, resolver, save, current, marker } = await fixture(t)
  select.mockRestore()
  await withAuditUser(owner.userId, () => seedAdminSkillInstallations(db, owner.userId))
  await withAuditUser(owner.userId, () => db.transaction(async tx => {
    await tx.run("INSERT INTO managed_packages (package_kind, id, package_code, name, summary) VALUES ('skill', 124,'notes','Notes','Example')")
    await tx.run(`INSERT INTO managed_package_versions
      (package_kind, package_id, version_number, draft_commit, name, summary, confirmed_by, confirmed_at)
      VALUES ('skill', 124, 2, $1, 'Notes', 'Example', $2, now())`, [notes.sourceCommit, owner.userId])
    await tx.run(`INSERT INTO managed_package_installations
      (package_kind, scope_type, user_id, package_id, package_code, version_number, source, source_commit, installed_at)
      VALUES ('skill', 'user', $1, 124, 'notes', 2, 'mine', $2, now())`, [owner.userId, notes.sourceCommit])
  }))
  const scope = { ...project, projectId: '9007199254740993' }
  const combined = await resolver.inspect(scope, location, token)
  expect(combined?.add).toEqual([
    { ...notes, skillId: '124' },
    expect.objectContaining({ skillCode: 'report-tools', source: 'repository', version: 3 }),
  ])
  await save(combined!.add)
  expect(await resolver.inspect(scope, location, token)).toBeUndefined()
  await db.transaction(tx => tx.run("DELETE FROM managed_package_installations WHERE package_kind='skill' AND scope_type='project'"))
  const next = await current()
  const fallback = await resolver.inspect(scope, location, next)
  expect(fallback?.replace).toEqual([{ current: combined!.add[1], target: {
    skillCode: 'report-tools', skillId: '123', source: 'mine', version: 2, sourceCommit: 'a'.repeat(40),
  } }])
  expect(await readFile(marker, 'utf8')).toBe(token)
})
