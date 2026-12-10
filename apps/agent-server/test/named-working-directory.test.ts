import { chmod, lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative } from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { matchesWorkingDirectory, prepareConversationState, prepareExistingNamedWorkingDirectory, prepareNamedWorkingDirectory, prepareWorkingDirectory } from '../src/adapters/providers/codex/working-directory.js'

const scope = {
  workspaceId: 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',
  userId: 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb',
  username: 'qian.min',
  projectId: '10001',
  projectName: '报表开发',
  userDisplayName: '钱敏',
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

test('uses the username and project ID for files and conversation state', async () => {
  const base = await root()
  const canonical = await prepareWorkingDirectory(base, { ...scope, userDisplayName: undefined })
  expect(canonical).toBe(join(base, scope.workspaceId, scope.username, scope.projectId))
  await writeFile(join(canonical, 'saved.txt'), 'existing project file')
  const directory = await prepareNamedWorkingDirectory(base, scope)
  expect(directory.canonical).toBe(canonical)
  expect(relative(base, directory.cwd)).toBe('by-name/钱敏/钱敏/报表开发')
  expect(await realpath(directory.cwd)).toBe(canonical)
  expect((await lstat(directory.cwd)).isSymbolicLink()).toBe(true)
  expect(await readFile(join(directory.cwd, 'saved.txt'), 'utf8')).toBe('existing project file')
  expect(await prepareWorkingDirectory(base, scope)).toBe(canonical)
  expect(await prepareConversationState(base, scope, scope.userId)).toBe(join(canonical, 'conversations', scope.userId))
  const renamed = await prepareNamedWorkingDirectory(base, { ...scope, userDisplayName: '新名称' })
  expect(renamed.cwd).not.toBe(directory.cwd)
  expect(await matchesWorkingDirectory(base, scope, directory.cwd, renamed)).toBe(true)
  expect(await matchesWorkingDirectory(base, scope, canonical, renamed)).toBe(true)
  const reusedName = { ...scope, userId: 'bbbbbbbb-0000-4000-a000-000000000000', username: 'another.qian' }
  const newcomer = await prepareNamedWorkingDirectory(base, reusedName)
  expect(newcomer.cwd).toBe(newcomer.canonical)
  expect(await matchesWorkingDirectory(base, reusedName, directory.cwd, newcomer)).toBe(false)
  expect(await readFile(join(directory.cwd, 'saved.txt'), 'utf8')).toBe('existing project file')
})

test('recreating a project with the same name uses a new directory even if the old files remain', async () => {
  const base = await root()
  const first = await prepareNamedWorkingDirectory(base, scope)
  await writeFile(join(first.canonical, 'old.txt'), 'original project')
  const other = { ...scope, projectId: '10002' }
  const second = await prepareNamedWorkingDirectory(base, other)
  expect(second.canonical).toBe(join(base, scope.workspaceId, scope.username, other.projectId))
  expect(second.cwd).toBe(second.canonical)
  expect(await matchesWorkingDirectory(base, other, first.cwd, second)).toBe(false)
  expect(await prepareExistingNamedWorkingDirectory(base, other)).toEqual(second)
  await expect(lstat(join(second.canonical, 'old.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await readFile(join(first.canonical, 'old.txt'), 'utf8')).toBe('original project')
  expect(await prepareWorkingDirectory(base, other)).toBe(second.canonical)
})

test('backfills aliases only for previously created directories', async () => {
  const base = await root()
  expect(await prepareExistingNamedWorkingDirectory(base, scope)).toBeUndefined()
  await expect(lstat(join(base, scope.workspaceId))).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(lstat(join(base, 'by-name'))).rejects.toMatchObject({ code: 'ENOENT' })
  const canonical = await prepareWorkingDirectory(base, { ...scope, userDisplayName: undefined })
  const directory = await prepareExistingNamedWorkingDirectory(base, scope)
  expect(directory?.canonical).toBe(canonical)
  expect(await realpath(directory!.cwd)).toBe(canonical)
})

test('identical names never reuse another user or project and create no numbered aliases', async () => {
  const base = await root()
  const first = await prepareNamedWorkingDirectory(base, scope)
  const otherUser = { ...scope, userId: 'bbbbbbbb-0000-4000-a000-000000000000', username: 'another.qian' }
  const otherWorkspace = { ...scope, workspaceId: 'aaaaaaaa-0000-4000-a000-000000000000' }
  const otherProject = { ...scope, projectId: '10002' }
  for (const other of [otherUser, otherWorkspace, otherProject]) {
    const candidate = await prepareNamedWorkingDirectory(base, other)
    expect(candidate.cwd).toBe(candidate.canonical)
    expect(candidate.canonical).not.toBe(first.canonical)
    expect(await matchesWorkingDirectory(base, other, first.cwd, candidate)).toBe(false)
  }
  const separate = await prepareNamedWorkingDirectory(base, { ...otherWorkspace, projectName: '另一个项目' })
  expect(dirname(separate.cwd)).toBe(dirname(first.cwd))
  const again = await Promise.all([prepareNamedWorkingDirectory(base, scope), prepareNamedWorkingDirectory(base, scope)])
  expect(again).toEqual([first, first])
})

test('external name roots preserve legitimate punctuation and accept legacy indexed threads', async () => {
  const base = await root()
  const external = join(await root(), '自定义根')
  const namedScope = { ...scope, projectId: '100010001', userDisplayName: '测试 user.V2', projectName: '项目 V1.0 (A)' }
  const canonical = await prepareWorkingDirectory(base, { ...namedScope, userDisplayName: undefined })
  const oldGroup = join(base, 'by-name', '研发团队--aaaaaaaa')
  const oldUser = join(oldGroup, '钱敏--bbbbbbbb')
  const oldPath = join(oldUser, '报表开发--' + namedScope.projectId.slice(0, 8))
  await mkdir(join(oldGroup, '.id-' + scope.workspaceId), { recursive: true, mode: 0o700 })
  await mkdir(join(oldUser, '.id-' + scope.userId), { recursive: true, mode: 0o700 })
  await symlink(relative(oldUser, canonical), oldPath)
  const original = await prepareNamedWorkingDirectory(base, namedScope)
  const dir = await prepareNamedWorkingDirectory(base, namedScope, external)
  expect(dir.cwd).toBe(join(external, '测试 user.V2', '测试 user.V2', '项目 V1.0 (A)'))
  expect(await matchesWorkingDirectory(base, namedScope, dir.cwd, dir, external)).toBe(true)
  expect(await matchesWorkingDirectory(base, namedScope, oldPath, dir, external)).toBe(true)
  expect(await matchesWorkingDirectory(base, namedScope, original.cwd, dir, external)).toBe(true)
  expect(await matchesWorkingDirectory(base, namedScope, canonical, dir, external)).toBe(true)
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
  const dir = await prepareNamedWorkingDirectory(base, { ...scope, userDisplayName: '\u0000\\\u202e', projectName: '文'.repeat(200) })
  expect(relative(base, dir.cwd).split('/')).toHaveLength(4)
  expect(dir.cwd).not.toMatch(/[\\\u0000\u202e]/u)
  expect(Buffer.byteLength(basename(dir.cwd))).toBeLessThan(255)
  const reserved = '.USER-' + scope.userId
  const safe = await prepareNamedWorkingDirectory(base, { ...scope, projectName: reserved })
  expect(basename(safe.cwd)).toBe('_' + reserved)
  expect(safe.canonical).toBe(dir.canonical)
})

test('requires a project ID and uses the same private project path for the personal project', async () => {
  const base = await root()
  await expect(prepareNamedWorkingDirectory(base, { ...scope, projectId: null as unknown as string }))
    .rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' })
  await expect(lstat(join(base, scope.workspaceId, scope.username, 'personal'))).rejects.toMatchObject({ code: 'ENOENT' })

  const projectId = '10003'
  const personal = await prepareNamedWorkingDirectory(base, { ...scope, projectId, projectName: '个人聊天' })
  expect(basename(personal.cwd)).toBe('个人聊天')
  expect(personal.canonical).toBe(join(base, scope.workspaceId, scope.username, projectId))
  expect(await realpath(personal.cwd)).toBe(personal.canonical)
})

test('validates the username and requires the directory to belong to the authenticated owner', async () => {
  const base = await root()
  await expect(prepareWorkingDirectory(base, { ...scope, username: '../outside' })).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' })
  const unclaimed = { ...scope, username: 'unclaimed' }
  await mkdir(join(base, scope.workspaceId, unclaimed.username), { recursive: true, mode: 0o700 })
  await expect(prepareWorkingDirectory(base, unclaimed)).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' })
  await prepareWorkingDirectory(base, scope)
  const other = { ...scope, userId: 'bbbbbbbb-0000-4000-a000-000000000000' }
  await expect(prepareWorkingDirectory(base, other)).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' })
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
