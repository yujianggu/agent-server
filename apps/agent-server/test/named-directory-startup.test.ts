import { randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readdir, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { prepareWorkingDirectory } from '../src/adapters/providers/codex/working-directory.js'
import { indexExistingWorkingDirectories } from '../src/named-directory-startup.js'
import { validateNamedWorkspaceRoot } from '../src/adapters/providers/codex/named-root.js'

test('startup links only existing directories of active project owners', async t => {
  const db = await openDatabase({})
  const root = await realpath(await mkdtemp(join(tmpdir(), 'agent-projects-')))
  t.onTestFinished(async () => { await db.close(); await rm(root, { recursive: true, force: true }) })
  const store = new Store(db)
  const actor = { userId: randomUUID() }
  const username = 'zhao.min'
  const second = { ...actor, userId: randomUUID() }
  const inactiveOwner = { userId: randomUUID() }
  const project = { id: '10001', name: '交付报告' }
  const unused = { id: '10002', name: '未使用的项目' }
  const revoked = { id: '10003', name: '已撤权项目' }
  const invalid = { id: '10004', name: '非法工作目录' }
  const privateProject = { id: '10005', name: '另一位所有者的项目' }
  await store.ensureLocalActor(actor, [project, unused, invalid])
  await store.ensureLocalActor(second, [privateProject])
  await store.ensureLocalActor(inactiveOwner, [revoked])
  const personal = await store.personalProject(actor)
  const otherPersonal = await store.personalProject(second)
  await db.transaction(async tx => {
    await tx.run('UPDATE users SET display_name = $1, username = $3 WHERE user_id = $2', ['赵敏', actor.userId, username])
    await tx.run('UPDATE users SET active = FALSE WHERE user_id = $1', [inactiveOwner.userId])
  })
  const userPath = join(root, 'users', username)
  const projectPath = (id: string) => join(userPath, id)
  const unscoped = join(userPath, 'personal')
  for (const entry of [personal, project]) {
    await prepareWorkingDirectory(root, { ...actor, username, projectId: entry.id, projectName: entry.name })
  }
  await prepareWorkingDirectory(root, { ...inactiveOwner, username: inactiveOwner.userId, projectId: revoked.id, projectName: revoked.name })
  await mkdir(unscoped, { mode: 0o700 })
  for (const entry of [otherPersonal, privateProject]) {
    await prepareWorkingDirectory(root, { ...second, username: second.userId, projectId: entry.id, projectName: entry.name })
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
  await indexExistingWorkingDirectories(db, root, inactiveOwner.userId, new AbortController().signal, report, namedRoot)
  await expect(lstat(join(namedRoot, inactiveOwner.userId))).rejects.toMatchObject({ code: 'ENOENT' })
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
