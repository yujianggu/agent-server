import { chmod, mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { CodexConnection } from '../src/adapters/providers/codex/connection.js'
import { discoverAvailableSkills, explicitSkillInputs, invalidateSkillLoad, isSkillLoadCurrent, mentionedSkillCodes, prepareSkillLoad,
  verifyExplicitSkills } from '../src/adapters/providers/codex/skill-loader.js'

const roots: string[] = []
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }) })

async function setup() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'skill-loader-')))
  roots.push(root)
  const cwd = join(root, 'project')
  const managed = join(root, 'managed')
  const directory = join(managed, 'code', 'v1')
  const file = join(directory, 'SKILL.md')
  const parent = join(cwd, '.agents', 'skills')
  await mkdir(directory, { recursive: true })
  await mkdir(parent, { recursive: true })
  await writeFile(file, '---\nname: Example\ndescription: hello\n---\nbody')
  await symlink(directory, join(parent, 'code'), 'dir')
  const targets = new Map([['code', directory]])
  const skill = { name: 'Example', scope: 'repo', enabled: true, path: file }
  const result = (skills: object[] = [skill], errors: object[] = []) => ({ data: [{ cwd, skills, errors }] })
  const request = vi.fn(async () => result())
  const stub = { request, skillRevision: 0 }
  const connection = stub as unknown as CodexConnection
  const load = (force = false) => prepareSkillLoad(connection, cwd, targets, force, managed)
  const discover = (force = false) => discoverAvailableSkills(connection, cwd, targets, force, managed)
  return { connection, cwd, file, parent, managed, result, request, load, discover, skill, stub, targets }
}

it('verifies canonical and linked paths and refreshes for forced, changed or invalidated discovery', async () => {
  const { connection, cwd, file, parent, result, request, load, skill, stub, targets } = await setup()
  request.mockResolvedValueOnce(result([{ ...skill, path: join(parent, 'code/SKILL.md') }]))
  expect(await load()).toEqual(new Map([['Example', file]]))
  expect(request).toHaveBeenCalledWith('skills/list', { cwds: [cwd], forceReload: true })
  expect(isSkillLoadCurrent(connection, cwd, targets)).toBe(true)
  expect(isSkillLoadCurrent(connection, cwd, new Map())).toBe(false)
  expect(isSkillLoadCurrent(connection, cwd + '2', targets)).toBe(false)
  await load()
  expect(request).toHaveBeenCalledTimes(1)
  await load(true)
  stub.skillRevision++
  expect(isSkillLoadCurrent(connection, cwd, targets)).toBe(false)
  await load()
  expect(request).toHaveBeenCalledTimes(3)
})

it('rejects incomplete, disabled, ambiguous, wrong-scope and stale results without caching failures', async () => {
  const { connection, cwd, file, result, request, load, skill, targets } = await setup()
  const native = join(cwd, 'native.md')
  await writeFile(native, 'native')
  const incorrect = [
    result([]), result([skill], [{ path: file }]), result([{ ...skill, enabled: false }]),
    result([{ ...skill, name: '' }]), result([{ ...skill, scope: 'user' }]),
    result([{ ...skill, path: native }]), result([skill, { ...skill, name: 'example', path: native }]),
    result([skill, { ...skill, name: 'second' }]), { data: [] },
  ]
  for (const response of incorrect) {
    request.mockResolvedValueOnce(response)
    await expect(load()).rejects.toThrow()
    expect(isSkillLoadCurrent(connection, cwd, targets)).toBe(false)
  }
  request.mockResolvedValueOnce(result([skill, { ...skill, name: 'other', path: native }]))
  expect((await load()).size).toBe(1)
  request.mockResolvedValueOnce(result([]))
  await expect(load(true)).rejects.toThrow()
  expect(isSkillLoadCurrent(connection, cwd, targets)).toBe(false)
})

it('checks removed installs even on a new connection and keeps empty unconfigured projects unchanged', async () => {
  const { connection, cwd, managed, result, request, load } = await setup()
  const empty = new Map<string, string>()
  await prepareSkillLoad(connection, cwd, empty, false)
  expect(request).not.toHaveBeenCalled()
  await expect(prepareSkillLoad(connection, cwd, empty, false, managed)).rejects.toThrow()
  await load()
  await expect(prepareSkillLoad(connection, cwd, empty, false)).rejects.toThrow()
  request.mockResolvedValueOnce(result([]))
  expect(await prepareSkillLoad(connection, cwd, empty, true, managed)).toEqual(empty)
})

it('does not traverse the same immutable selection or impose market name limits on native skills', async () => {
  const { connection, cwd, targets, result, request, load, skill } = await setup()
  const native = join(cwd, 'native.md')
  await writeFile(native, 'native')
  request.mockResolvedValueOnce(result([skill, {
    ...skill, name: 'global:' + 'n'.repeat(256), path: native, scope: 'user',
  }]))
  await load()
  const iterator = vi.spyOn(targets, Symbol.iterator)
  expect(isSkillLoadCurrent(connection, cwd, targets)).toBe(true)
  await load()
  expect(iterator).not.toHaveBeenCalled()
  expect(isSkillLoadCurrent(connection, cwd, new Map(targets))).toBe(true)
})

it('bounds cached workspaces per connection and invalidates discovery that changes in flight', async () => {
  const { connection, cwd, load, request, result, stub, targets } = await setup()
  request.mockImplementationOnce(async () => {
    stub.skillRevision++
    return result()
  })
  await expect(load()).rejects.toThrow()
  expect(isSkillLoadCurrent(connection, cwd, targets)).toBe(false)
  await load()
  for (let i = 0; i < 256; i++) await prepareSkillLoad(connection, cwd + i, new Map(), false)
  expect(isSkillLoadCurrent(connection, cwd, targets)).toBe(false)
  expect(isSkillLoadCurrent(connection, cwd + '255', new Map())).toBe(true)
})

it('verifies only explicitly selected entries against the cold discovery identity', async () => {
  const { connection, cwd, targets, file, load } = await setup()
  const loaded = await load()
  const inputs = explicitSkillInputs('$Example', loaded)
  await verifyExplicitSkills(inputs, loaded)
  await expect(verifyExplicitSkills(inputs, new Map(loaded))).rejects.toThrow()
  await expect(verifyExplicitSkills([{ ...inputs[0], name: 'other' }], loaded)).rejects.toThrow()
  await expect(verifyExplicitSkills([{ ...inputs[0], path: cwd }], loaded)).rejects.toThrow()
  await writeFile(file + '.replacement', '---\nname: Example\ndescription: hello\n---\nbody')
  await rename(file + '.replacement', file)
  await verifyExplicitSkills([{ type: 'text', text: 'No skills' }], loaded)
  await expect(verifyExplicitSkills(inputs, loaded)).rejects.toThrow()
  invalidateSkillLoad(connection)
  expect(isSkillLoadCurrent(connection, cwd, targets)).toBe(false)
})

it('resolves explicit, distinct user mentions to the authorized declaration and canonical file only', () => {
  const loaded = new Map([['report', '/a'], ['report-2', '/b'], ['表格', '/c']])
  expect(explicitSkillInputs('Use $report.', loaded)).toEqual([{ type: 'skill', name: 'report', path: '/a' }])
  const inputs = explicitSkillInputs('$report-2，$report $report $unknown $表格。x$report $report-other', loaded)
  expect(inputs).toEqual([
    { type: 'skill', name: 'report-2', path: '/b' }, { type: 'skill', name: 'report', path: '/a' },
    { type: 'skill', name: '表格', path: '/c' },
  ])
  expect(explicitSkillInputs('x$report $report-other $report.tar $report/secret \\$report', loaded)).toEqual([])
})

it('caches unrelated diagnostics only for tolerant callers and rejects stale or malformed diagnostics', async () => {
  const { connection, cwd, file, managed, result, request, load, discover, skill } = await setup()
  const native = join(cwd, 'native.md')
  await writeFile(native, 'bad metadata')
  request.mockResolvedValue(result([skill], [{ path: native, message: 'bad metadata' }]))
  const found = await discover()
  expect(found).toEqual({ loaded: new Map([['Example', file]]), failures: new Map(), nativeErrors: 1 })
  expect(await discover()).toEqual(found)
  expect(request).toHaveBeenCalledTimes(1)
  await expect(load()).rejects.toThrow()
  const retired = join(managed, 'retired.md')
  await writeFile(retired, 'stale')
  for (const error of [{ path: file }, {}, { path: 'relative' }, { path: retired, message: 'bad' },
    { path: join(managed, 'unresolved.md'), message: 'bad' }, { path: native, message: 1 }]) {
    request.mockResolvedValueOnce(result([], [error]))
    await expect(discoverAvailableSkills(connection, cwd, new Map(), true, managed)).rejects.toThrow()
  }
})

it('tolerates vanished or inaccessible native diagnostics only outside managed paths and project links', async () => {
  const { cwd, file, parent, managed, result, request, discover, skill } = await setup()
  const denied = join(cwd, 'native-private')
  await mkdir(denied)
  await writeFile(join(denied, 'SKILL.md'), 'bad')
  await chmod(denied, 0)
  try {
    request.mockResolvedValueOnce(result([skill], [
      { path: join(cwd, 'native-gone/SKILL.md'), message: 'not found' },
      { path: join(denied, 'SKILL.md'), message: 'unreadable' },
    ]))
    expect(await discover()).toEqual({ loaded: new Map([['Example', file]]), failures: new Map(), nativeErrors: 2 })
  } finally { await chmod(denied, 0o700) }
  const alias = join(cwd, 'unexpected-alias')
  await symlink(managed, alias, 'dir')
  for (const path of [join(alias, 'old/SKILL.md'), join(parent, 'retired/SKILL.md')]) {
    request.mockResolvedValueOnce(result([skill], [{ path, message: 'not found' }]))
    await expect(discover(true)).rejects.toThrow()
  }
})

it('isolates an invalid declaration without caching a failed selection or throwing on mentions', async () => {
  const { connection, cwd, targets, parent, file, request, discover, result } = await setup()
  request.mockResolvedValueOnce(result([], [{ path: join(parent, 'code/SKILL.md'), message: 'invalid name' }]))
  const found = await discover()
  expect(found).toEqual({ loaded: new Map(), failures: new Map([['code', 'SKILL_INVALID']]), nativeErrors: 0 })
  expect(explicitSkillInputs('use $code', found.loaded)).toEqual([])
  expect(mentionedSkillCodes('use $Code. $code $A\u0301 \\$ignore x$ignore $ignore/path')).toEqual(new Set(['code', 'á']))
  expect(isSkillLoadCurrent(connection, cwd, targets)).toBe(false)
  expect((await discover()).loaded).toEqual(new Map([['Example', file]]))
  expect(request).toHaveBeenCalledTimes(2)
})

it('force reloads a missing skill once before excluding it and never reuses an earlier success', async () => {
  const { connection, cwd, targets, request, discover, result, file } = await setup()
  request.mockResolvedValueOnce(result([]))
  expect((await discover()).loaded).toEqual(new Map([['Example', file]]))
  expect(request).toHaveBeenCalledTimes(2)
  request.mockResolvedValue(result([]))
  const found = await discover(true)
  expect(found.failures).toEqual(new Map([['code', 'SKILL_NOT_FOUND']]))
  expect(request).toHaveBeenCalledTimes(4)
  expect(request).toHaveBeenLastCalledWith('skills/list', { cwds: [cwd], forceReload: true })
  expect(isSkillLoadCurrent(connection, cwd, targets)).toBe(false)
})

it('preserves verified healthy skills while isolating disabled, malformed and conflicting entries', async () => {
  const { cwd, file, managed, result, request, discover, skill, targets } = await setup()
  const entries = [skill]
  for (const code of ['disabled', 'invalid', 'empty', 'one', 'two', 'conflict']) {
    const dir = join(managed, code)
    await mkdir(dir)
    const path = join(dir, 'SKILL.md')
    await writeFile(path, code === 'empty' ? '' : 'body')
    targets.set(code, dir)
    const name = ({ one: 'CAFÉ', two: 'Cafe\u0301', invalid: '' } as Record<string, string>)[code] ?? code
    entries.push({ ...skill, name, path, enabled: code !== 'disabled' })
  }
  const native = join(cwd, 'native.md')
  await writeFile(native, 'native')
  entries.push({ ...skill, name: 'Conflict', path: native, scope: 'system' })
  request.mockResolvedValueOnce(result(entries))
  const found = await discover()
  expect(found.loaded).toEqual(new Map([['Example', file]]))
  expect(found.failures).toEqual(new Map([
    ['disabled', 'SKILL_INVALID'], ['invalid', 'SKILL_INVALID'], ['empty', 'SKILL_INVALID'],
    ['one', 'SKILL_NAME_CONFLICT'], ['two', 'SKILL_NAME_CONFLICT'], ['conflict', 'SKILL_NAME_CONFLICT'],
  ]))
  await verifyExplicitSkills(explicitSkillInputs('$Example', found.loaded), found.loaded)
  expect(request).toHaveBeenCalledTimes(1)
})

it('fails closed on ambiguous identity, stale managed entries or an invalid protocol', async () => {
  const { file, managed, result, request, discover, skill } = await setup()
  const stale = join(managed, 'retired.md')
  await writeFile(stale, 'stale')
  for (const response of [result([skill, skill]), result([{ ...skill, scope: 'user' }]),
    result([skill, { ...skill, path: stale }]), result([skill], [{ path: file, message: 'invalid' }]),
    result([{ ...skill, enabled: undefined }]), { data: [] }]) {
    request.mockResolvedValueOnce(response)
    await expect(discover()).rejects.toThrow()
  }
})

it('rejects native fallback to a quarantined name on forced confirmation only', async () => {
  const { cwd, managed, result, request, connection, skill } = await setup()
  const native = join(cwd, 'native.md')
  await writeFile(native, 'native')
  const fallback = { ...skill, name: 'CODE', path: native, scope: 'user' }
  const excluded = new Set(['code'])
  const targets = new Map<string, string>()
  const confirm = (force: boolean) => discoverAvailableSkills(connection, cwd, targets, force, managed, excluded)
  request.mockResolvedValue(result([fallback]))
  await confirm(false)
  await expect(confirm(true)).rejects.toThrow()
  expect(isSkillLoadCurrent(connection, cwd, targets)).toBe(false)
  request.mockResolvedValue(result([{ ...fallback, enabled: false }]))
  expect((await confirm(true)).failures.size).toBe(0)
})

it('rejects ambiguous or out-of-root targets before treating them as missing', async () => {
  const { cwd, file, managed, discover, request, result, targets } = await setup()
  const alias = join(managed, 'retired.md')
  await symlink(file, alias)
  request.mockResolvedValue(result([], [{ path: alias, message: 'unexpected managed alias' }]))
  await expect(discover()).rejects.toThrow()
  request.mockResolvedValue(result([]))
  targets.set('other', cwd)
  await expect(discover()).rejects.toThrow()
})

it('verifies shared paths and scope, rechecks missing entries and never authorizes stale paths', async () => {
  const { connection, cwd, skill, file, managed, result, request, targets } = await setup()
  const shared = new Map([['example', targets.get('code')!]])
  const load = () => discoverAvailableSkills(connection, cwd, new Map(), true, managed, new Set(), shared)
  const entry = { ...skill, scope: 'user' }
  request.mockResolvedValueOnce(result([])).mockResolvedValueOnce(result([entry]))
  const found = await load()
  expect(found.loaded.get('Example')).toBe(file)
  await verifyExplicitSkills(explicitSkillInputs('$Example', found.loaded), found.loaded)
  expect(isSkillLoadCurrent(connection, cwd, new Map(), shared)).toBe(true)
  expect(isSkillLoadCurrent(connection, cwd, new Map())).toBe(false)
  for (const response of [result([skill]), result([{ ...entry, name: 'other' }]), result([]),
    result([{ ...entry, pluginId: 'plugin' }]), result([entry, entry]), result([], [{ path: file, message: 'invalid' }])]) {
    request.mockResolvedValue(response)
    await expect(load()).rejects.toThrow()
  }
})

it('leaves enabled namesakes to Codex and honors a single native selection regardless of scope', async () => {
  const { connection, cwd, skill, file, managed, result, request, targets } = await setup()
  const sharedDir = join(managed, 'shared')
  await mkdir(sharedDir)
  const sharedFile = join(sharedDir, 'SKILL.md')
  await writeFile(sharedFile, 'shared version')
  const shared = new Map([['example', sharedDir]])
  const project = new Map([['example', targets.get('code')!]])
  const system = { ...skill, path: sharedFile, scope: 'user' }
  const load = () => discoverAvailableSkills(connection, cwd, project, true, managed, new Set(), shared)
  for (const entries of [[skill, system], [system, skill]]) {
    request.mockResolvedValueOnce(result(entries))
    const selection = await load()
    expect(selection.failures.size).toBe(0)
    expect(explicitSkillInputs('$Example', selection.loaded)).toEqual([])
    for (const path of [file, sharedFile]) {
      await expect(verifyExplicitSkills([{ type: 'skill', name: 'Example', path }], selection.loaded)).rejects.toThrow()
    }
  }
  for (const preferred of [skill, system]) {
    request.mockResolvedValueOnce(result([preferred]))
    const selection = await load()
    expect(selection.failures.size).toBe(0)
    expect(selection.loaded.get('Example')).toBe(preferred.path)
  }
})
