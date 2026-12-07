import { chmod, lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative } from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { matchesWorkingDirectory, prepareConversationState, prepareExistingNamedWorkingDirectory, prepareNamedWorkingDirectory, prepareWorkingDirectory } from '../src/adapters/providers/codex/working-directory.js'

const scope = {
  workspaceId: 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',
  userId: 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb',
  projectId: 'cccccccc-cccc-4ccc-accc-cccccccccccc',
  names: { user: '钱敏', project: '报表开发' },
}
const roots: string[] = []
async function root() {
  const value = await realpath(await mkdtemp(join(tmpdir(), 'codex-named-')))
  roots.push(value)
  return value
}
afterEach(async () => {
  for (const path of roots.splice(0)) await rm(path, { recursive: true, force: true })
})

test('uses readable working paths without moving existing files or chat state', async () => {
  const base = await root()
  const legacy = await prepareWorkingDirectory(base, { ...scope, names: undefined })
  await writeFile(join(legacy, 'saved.txt'), 'existing project file')
  const directory = await prepareNamedWorkingDirectory(base, scope)
  expect(directory.canonical).toBe(legacy)
  expect(relative(base, directory.cwd)).toBe('by-name/钱敏/钱敏/报表开发')
  expect(await realpath(directory.cwd)).toBe(legacy)
  expect((await lstat(directory.cwd)).isSymbolicLink()).toBe(true)
  expect(await readFile(join(directory.cwd, 'saved.txt'), 'utf8')).toBe('existing project file')
  expect(await prepareWorkingDirectory(base, scope)).toBe(legacy)
  expect(await prepareConversationState(base, scope, scope.userId)).toBe(join(legacy, 'conversations', scope.userId))
  const renamed = await prepareNamedWorkingDirectory(base, { ...scope, names: { user: '新名称', project: '新项目' } })
  expect(renamed.cwd).not.toBe(directory.cwd)
  expect(await matchesWorkingDirectory(base, scope, directory.cwd, renamed)).toBe(true)
  expect(await matchesWorkingDirectory(base, scope, legacy, renamed)).toBe(true)
})

test('backfills aliases only for previously created directories', async () => {
  const base = await root()
  expect(await prepareExistingNamedWorkingDirectory(base, scope)).toBeUndefined()
  await expect(lstat(join(base, scope.workspaceId))).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(lstat(join(base, 'by-name'))).rejects.toMatchObject({ code: 'ENOENT' })
  const canonical = await prepareWorkingDirectory(base, { ...scope, names: undefined })
  const directory = await prepareExistingNamedWorkingDirectory(base, scope)
  expect(directory?.canonical).toBe(canonical)
  expect(await realpath(directory!.cwd)).toBe(canonical)
})

test('identical names never reuse another user or project and create no numbered aliases', async () => {
  const base = await root()
  const first = await prepareNamedWorkingDirectory(base, scope)
  const otherUser = { ...scope, userId: 'bbbbbbbb-0000-4000-a000-000000000000' }
  const otherWorkspace = { ...scope, workspaceId: 'aaaaaaaa-0000-4000-a000-000000000000' }
  const otherProject = { ...scope, projectId: 'cccccccc-0000-4000-a000-000000000000' }
  for (const other of [otherUser, otherWorkspace, otherProject]) {
    const candidate = await prepareNamedWorkingDirectory(base, other)
    expect(candidate.cwd).toBe(candidate.canonical)
    expect(candidate.canonical).not.toBe(first.canonical)
    expect(await matchesWorkingDirectory(base, other, first.cwd, candidate)).toBe(false)
  }
  const separate = await prepareNamedWorkingDirectory(base, { ...otherWorkspace, names: { ...scope.names, project: '另一个项目' } })
  expect(dirname(separate.cwd)).toBe(dirname(first.cwd))
  const again = await Promise.all([prepareNamedWorkingDirectory(base, scope), prepareNamedWorkingDirectory(base, scope)])
  expect(again).toEqual([first, first])
})

test('external name roots preserve legitimate punctuation and accept legacy indexed threads', async () => {
  const base = await root()
  const external = join(await root(), '自定义根')
  const namedScope = { ...scope, names: { user: '测试 user.V2', project: '项目 V1.0 (A)' } }
  const canonical = await prepareWorkingDirectory(base, { ...scope, names: undefined })
  const oldGroup = join(base, 'by-name', '研发团队--aaaaaaaa')
  const oldUser = join(oldGroup, '钱敏--bbbbbbbb')
  const oldPath = join(oldUser, '报表开发--cccccccc')
  await mkdir(join(oldGroup, '.id-' + scope.workspaceId), { recursive: true, mode: 0o700 })
  await mkdir(join(oldUser, '.id-' + scope.userId), { recursive: true, mode: 0o700 })
  await symlink(relative(oldUser, canonical), oldPath)
  const original = await prepareNamedWorkingDirectory(base, namedScope)
  const dir = await prepareNamedWorkingDirectory(base, namedScope, external)
  expect(dir.cwd).toBe(join(external, '测试 user.V2', '测试 user.V2', '项目 V1.0 (A)'))
  expect(await matchesWorkingDirectory(base, scope, dir.cwd, dir, external)).toBe(true)
  expect(await matchesWorkingDirectory(base, scope, oldPath, dir, external)).toBe(true)
  expect(await matchesWorkingDirectory(base, scope, original.cwd, dir, external)).toBe(true)
  expect(await matchesWorkingDirectory(base, scope, canonical, dir, external)).toBe(true)
  expect(await realpath(dir.cwd)).toBe(canonical)
  expect(await realpath(oldPath)).toBe(canonical)
})

test('recovers from a previously configured root only when registered by this service', async () => {
  const base = await root()
  const a = await root()
  const b = await root()
  const foreign = await root()
  const before = await prepareNamedWorkingDirectory(base, scope, a)
  const after = await prepareNamedWorkingDirectory(base, scope, b)
  const defaultDir = await prepareNamedWorkingDirectory(base, scope)
  expect(await matchesWorkingDirectory(base, scope, before.cwd, after, b)).toBe(true)
  expect(await matchesWorkingDirectory(base, scope, before.cwd, defaultDir)).toBe(true)
  const fake = join(foreign, '钱敏', '钱敏')
  await mkdir(join(dirname(fake), '.user-' + scope.userId), { recursive: true, mode: 0o700 })
  await mkdir(join(fake, '.user-' + scope.userId), { recursive: true, mode: 0o700 })
  const alias = join(fake, '报表开发')
  await symlink(relative(fake, before.canonical), alias)
  expect(await matchesWorkingDirectory(base, scope, alias, after, b)).toBe(false)
})

test('rejects overlapping data and state roots and symlink roots', async () => {
  const parent = await root()
  const base = join(parent, 'work')
  await mkdir(base, { mode: 0o700 })
  for (const bad of [base, join(base, scope.workspaceId, 'bad'), parent, base + '.codex-state', join(base + '.codex-state', 'new'), 'relative']) {
    await expect(prepareNamedWorkingDirectory(base, scope, bad)).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' })
  }
  const alias = join(parent, 'bad-link')
  await symlink(await root(), alias)
  await expect(prepareNamedWorkingDirectory(base, scope, alias)).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' })
})

test('sanitizes unsafe and oversized project names', async () => {
  const base = await root()
  const dir = await prepareNamedWorkingDirectory(base, { ...scope, names: { user: '\u0000\\\u202e', project: '文'.repeat(200) } })
  expect(relative(base, dir.cwd).split('/')).toHaveLength(4)
  expect(dir.cwd).not.toMatch(/[\\\u0000\u202e]/u)
  expect(Buffer.byteLength(basename(dir.cwd))).toBeLessThan(255)
  const reserved = '.USER-' + scope.userId
  const safe = await prepareNamedWorkingDirectory(base, { ...scope, names: { ...scope.names, project: reserved } })
  expect(basename(safe.cwd)).toBe('_' + reserved)
})

test('requires a project ID and uses the same private project path for the personal project', async () => {
  const base = await root()
  await expect(prepareNamedWorkingDirectory(base, { ...scope, projectId: null as unknown as string }))
    .rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' })
  await expect(lstat(join(base, scope.workspaceId, 'users', scope.userId, 'personal'))).rejects.toMatchObject({ code: 'ENOENT' })

  const projectId = 'dddddddd-dddd-4ddd-addd-dddddddddddd'
  const personal = await prepareNamedWorkingDirectory(base, { ...scope, projectId, names: { ...scope.names, project: '个人聊天' } })
  expect(basename(personal.cwd)).toBe('个人聊天')
  expect(personal.canonical).toBe(join(base, scope.workspaceId, 'users', scope.userId, 'projects', projectId))
  expect(await realpath(personal.cwd)).toBe(personal.canonical)
})

test('rejects untrusted parents, stale links and aliases outside the managed tree', async () => {
  const base = await root()
  const external = await root()
  await symlink(external, join(base, 'by-name'))
  await expect(prepareNamedWorkingDirectory(base, scope)).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' })
  await rm(join(base, 'by-name'))
  const dir = await prepareNamedWorkingDirectory(base, scope)
  const outsideAlias = join(external, 'lookalike')
  await symlink(dir.canonical, outsideAlias)
  expect(await matchesWorkingDirectory(base, scope, outsideAlias, dir)).toBe(false)
  await rm(dir.cwd)
  await symlink(external, dir.cwd)
  expect(await matchesWorkingDirectory(base, scope, dir.cwd, dir)).toBe(false)
  await rm(dir.cwd)
  await mkdir(dir.cwd)
  expect(await matchesWorkingDirectory(base, scope, dir.cwd, dir)).toBe(false)
  await chmod(dirname(dir.cwd), 0o777)
  await expect(prepareNamedWorkingDirectory(base, scope)).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' })
})
