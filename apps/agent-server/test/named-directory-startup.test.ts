import { randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readdir, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { indexExistingWorkingDirectories } from '../src/named-directory-startup.js'
import { validateNamedWorkspaceRoot } from '../src/adapters/providers/codex/named-root.js'

test('startup links only existing directories of active, authorized members', async t => {
  const db = await openDatabase({})
  const root = await realpath(await mkdtemp(join(tmpdir(), 'agent-workspaces-')))
  t.onTestFinished(async () => { await db.close(); await rm(root, { recursive: true, force: true }) })
  const store = new Store(db)
  const actor = { workspaceId: randomUUID(), userId: randomUUID() }
  const second = { ...actor, userId: randomUUID() }
  const project = { id: randomUUID(), name: '交付报告' }
  const unused = { id: randomUUID(), name: '未使用的项目' }
  const revoked = { id: randomUUID(), name: '已撤权项目' }
  const invalid = { id: randomUUID(), name: '非法工作目录' }
  await store.ensureLocalActor(actor, [project, unused, revoked, invalid])
  await store.ensureLocalActor(second)
  const personal = await store.personalProject(actor)
  const otherPersonal = await store.personalProject(second)
  await db.transaction(async tx => {
    await tx.run('UPDATE users SET display_name = $1 WHERE user_id = $2', ['赵敏', actor.userId])
    await tx.run('UPDATE project_memberships SET active = FALSE WHERE project_id = $1', [revoked.id])
    await tx.run(`INSERT INTO project_memberships (workspace_id, project_id, user_id, role)
      VALUES ($1, $2, $3, 'member')`, [actor.workspaceId, otherPersonal.id, actor.userId])
  })
  const userPath = join(root, actor.workspaceId, 'users', actor.userId)
  const projectPath = (id: string) => join(userPath, 'projects', id)
  const unscoped = join(userPath, 'personal')
  for (const path of [unscoped, projectPath(personal.id), projectPath(project.id), projectPath(revoked.id), projectPath(otherPersonal.id),
    join(dirname(userPath), second.userId, 'projects', otherPersonal.id)]) {
    await mkdir(path, { mode: 0o700, recursive: true })
  }
  await symlink(projectPath(personal.id), projectPath(invalid.id))
  const report = vi.fn()
  const namedRoot = await realpath(await mkdtemp(join(tmpdir(), 'agent-named-')))
  t.onTestFinished(() => rm(namedRoot, { recursive: true, force: true }))
  await indexExistingWorkingDirectories(db, root, actor.userId, new AbortController().signal, report, namedRoot)
  const links = (await readdir(namedRoot, { withFileTypes: true, recursive: true }))
    .filter(entry => entry.isSymbolicLink()).map(entry => join(entry.parentPath, entry.name))
  expect(links).toHaveLength(2)
  expect(links).toEqual(expect.arrayContaining([
    join(namedRoot, '赵敏', '赵敏', '个人聊天'), join(namedRoot, '赵敏', '赵敏', '交付报告'),
  ]))
  expect(new Set(await Promise.all(links.map(path => realpath(path))))).toEqual(new Set([projectPath(personal.id), projectPath(project.id)]))
  await expect(lstat(projectPath(unused.id))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(report).toHaveBeenCalledExactlyOnceWith({ ...actor, projectId: invalid.id })
})

test('directory configuration permits the default and separate paths, and rejects overlapping service storage', async t => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'agent-directory-config-')))
  t.onTestFinished(() => rm(base, { recursive: true, force: true }))
  const physical = join(base, 'work')
  const data = join(base, 'database')
  await mkdir(data)
  const readOnly = join(base, 'read-only')
  await mkdir(readOnly, { mode: 0o500 })
  await expect(validateNamedWorkspaceRoot(physical, readOnly)).rejects.toThrow('AGENT_NAMED_WORKSPACE_ROOT')
  await symlink(data, join(base, 'alias'))
  for (const named of [physical, join(physical, randomUUID()), base, data, join(data, 'names'),
    join(base, 'work.codex-state', 'user'), join(base, 'alias', 'nested', 'not-created')]) {
    await expect(validateNamedWorkspaceRoot(physical, named, [data])).rejects.toThrow('AGENT_NAMED_WORKSPACE_ROOT')
  }
  for (const named of [join(physical, 'by-name'), join(base, 'visible'), join(base, 'database-other')]) {
    await expect(validateNamedWorkspaceRoot(physical, named, [data])).resolves.toBeUndefined()
  }
})
