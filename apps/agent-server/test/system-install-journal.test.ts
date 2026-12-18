import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { isBuiltin } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type TestContext } from 'vitest'
import { systemSkillMetadataSchema } from '@agent-server/protocol'
import { openDatabase, type Transaction } from '../src/adapters/persistence/database.js'
import { getGitOperation, lockInstallCatalog } from '../src/adapters/persistence/skill-install-git-operations.js'
import { ManagedSkillGit } from '../src/modules/managed-skills/git-repository.js'
import { SkillInstallSync } from '../src/modules/managed-skills/install-sync.js'
import { beginSystemWrite, finishSystemWrite, markSystemPush } from '../src/modules/managed-skills/system-install-journal.js'

const code = 'report'
const path = '_system/team/report/v1'
const pin = systemSkillMetadataSchema.parse({
  itemId: '321', sourceType: 'repository', sourceName: 'Team', sourceCode: 'team', pathLayout: 'source',
  title: 'Report', summary: 'Team report', version: 1, commit: 'a'.repeat(40), revision: randomUUID(), contentHash: 'f'.repeat(64),
})
const files = (text: string) => ({ directories: [], files: [{ path: 'SKILL.md', content: Buffer.from(text).toString('base64') }] })

async function fixture(t: TestContext) {
  const db = await openDatabase(isBuiltin('node:sqlite') ? { databaseUrl: 'sqlite::memory:' } : {})
  const root = await mkdtemp(join(tmpdir(), 'journal-'))
  t.onTestFinished(async () => {
    await db.close()
    await rm(root, { recursive: true, force: true })
  })
  const remote = join(root, 'official.git')
  execFileSync('git', ['init', '--bare', '--quiet', '--template=', remote])
  const git = new ManagedSkillGit({ remote, workspaceRoot: join(root, 'work') })
  const locked = <T>(run: (tx: Transaction) => Promise<T>) => db.transaction(async tx => {
    await lockInstallCatalog(tx)
    return run(tx)
  })
  const start = () => locked(tx => beginSystemWrite(tx, 'manager', code, pin, git))
  const write = await start()
  const push = () => git.ensureInstalled(path, files('original'), 'skill',
    tree => locked(tx => markSystemPush(tx, write, tree)), 'reclaim-system')
  const expire = () => locked(async tx => {
    const op = (await getGitOperation(tx, write.id))!
    const payload = { ...op.payload, pathLease: { token: write.token, until: 0 } }
    await tx.run('UPDATE package_install_git_operations SET payload=$2::jsonb,next_attempt_at=$3 WHERE id=CAST($1 AS BIGINT)',
      [write.id, JSON.stringify(payload), new Date(0)])
  })
  const state = () => locked(tx => getGitOperation(tx, write.id))
  const show = () => execFileSync('git', ['--git-dir', remote, 'show', 'installed/shared:' + path + '/SKILL.md'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  return { db, root, git, locked, write, start, push, expire, state, show, sync: new SkillInstallSync(db, git) }
}

test('recovery fences a live request and retires an expired pre-push intent without deleting anything', async t => {
  const f = await fixture(t)
  await expect(f.start()).rejects.toMatchObject({ status: 409 })
  await expect(f.sync.run(f.write.id)).rejects.toMatchObject({ status: 409 })
  await expect(f.locked(tx => markSystemPush(tx, f.write, 'bad'))).rejects.toThrow()
  await f.expire()
  expect(await f.sync.recover()).toEqual({ processed: 1, failed: 0 })
  expect(await f.state()).toMatchObject({ status: 'superseded' })
  await expect(f.locked(tx => finishSystemWrite(tx, f.write))).rejects.toThrow()
  await expect(f.push()).rejects.toThrow()
})

test('after a crash the next worker cleans only the recorded tree, never activating it', async t => {
  const f = await fixture(t)
  await f.push()
  expect(f.show()).toBe('original')
  await f.expire()
  expect(await new SkillInstallSync(f.db, f.git).recover()).toEqual({ processed: 1, failed: 0 })
  expect(await f.state()).toMatchObject({ kind: 'cleanup', status: 'complete' })
  expect(f.show).toThrow()
  expect(await f.locked(tx => tx.rows('SELECT id FROM managed_package_installations'))).toEqual([])
  expect(await f.locked(tx => tx.rows('SELECT id FROM user_resource_changes'))).toEqual([])
})

test('a rebound remote cannot receive the deletion and a different tree is retained', async t => {
  const f = await fixture(t)
  await f.push()
  await f.expire()
  const other = new ManagedSkillGit({ remote: join(f.root, 'other.git'), workspaceRoot: join(f.root, 'other') })
  await expect(new SkillInstallSync(f.db, other).run(f.write.id)).rejects.toMatchObject({ status: 409 })
  expect(await f.state()).toMatchObject({ status: 'pending', kind: 'cleanup' })
  await f.git.ensureInstalled(path, files('later'), 'skill', async () => {}, 'reclaim-system')
  await f.sync.run(f.write.id)
  expect(f.show()).toBe('later')
})

test('display-only rows do not block compensation or retry, and one identity has only one writer', async t => {
  const f = await fixture(t)
  await f.locked(tx => tx.run(`INSERT INTO managed_package_installations
    (package_kind, scope_type, source, package_code, installed_at, installation_metadata)
    VALUES ('skill','system','system',$1,now(),$2::jsonb)`, [code, JSON.stringify({ title: 'Old', summary: 'Display only' })]))
  await f.push()
  await f.expire()
  expect(await f.sync.recover()).toEqual({ processed: 1, failed: 0 })
  expect(f.show).toThrow()
  await f.start()
  await expect(f.locked(tx => beginSystemWrite(tx, 'manager', 'other', pin, f.git))).rejects.toMatchObject({ status: 409 })
})
