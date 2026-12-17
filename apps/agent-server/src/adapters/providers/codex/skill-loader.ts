import type { BigIntStats } from 'node:fs'
import { lstat, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, normalize, relative, sep } from 'node:path'
import { managedSkillFileBytes, marketSkillCodeSchema } from '@agent-server/protocol'
import { object, type CodexConnection, type RpcObject } from './connection.js'

export type LoadedSkills = ReadonlyMap<string, string>
type Targets = ReadonlyMap<string, string>
type FailureCode = 'SKILL_INVALID' | 'SKILL_NOT_FOUND' | 'SKILL_NAME_CONFLICT'
interface AvailableSkills {
  loaded: LoadedSkills
  failures: ReadonlyMap<string, FailureCode>
  nativeErrors: number
}
interface Discovery {
  revision: number
  targets: Targets
  managedRoot?: string
  loaded: LoadedSkills
  nativeErrors: number
}

const cache = new WeakMap<CodexConnection, Map<string, Discovery>>()
const fingerprints = new WeakMap<LoadedSkills, ReadonlyMap<string, string>>()
const maxCachedProjects = 256
const invalid = () => new Error('Project skill discovery failed')

export function invalidateSkillLoad(connection: CodexConnection) {
  cache.delete(connection)
}

// File identity supplements checkout validation. An unchanged turn does not read skill bodies.
function fingerprint(stat: BigIntStats) {
  if (!stat.isFile() || stat.nlink !== 1n || !stat.size || stat.size > managedSkillFileBytes) throw invalid()
  return [stat.dev, stat.ino, stat.ctimeNs, stat.mtimeNs, stat.size].join(':')
}

export async function verifySkillEntry(loaded: LoadedSkills, path: string, opened?: BigIntStats) {
  const expected = fingerprints.get(loaded)?.get(path)
  if (!expected || (opened && fingerprint(opened) !== expected)) throw invalid()
  if (await realpath(path) !== path || fingerprint(await lstat(path, { bigint: true })) !== expected) throw invalid()
}

export async function verifyExplicitSkills(inputs: RpcObject[], loaded: LoadedSkills) {
  for (const input of inputs) {
    if (input.type !== 'skill') continue
    if (typeof input.name !== 'string' || typeof input.path !== 'string' || loaded.get(input.name) !== input.path) {
      throw invalid()
    }
    await verifySkillEntry(loaded, input.path)
  }
}

export function isSkillLoadCurrent(connection: CodexConnection, cwd: string, targets: Targets) {
  const entry = cache.get(connection)?.get(cwd)
  if (!entry || connection.closed || entry.revision !== connection.skillRevision || targets.size !== entry.targets.size) {
    return false
  }
  // The caller holds one immutable target map for each project generation.
  if (targets === entry.targets) return true
  for (const [code, path] of targets) if (entry.targets.get(code) !== path) return false
  return true
}

function inRoot(root: string, file: string) {
  const path = relative(root, file)
  return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep)
}

function groupFor(data: unknown, cwd: string) {
  if (!Array.isArray(data)) throw invalid()
  const groups = data.map(object).filter(group => group.cwd === cwd)
  const group = groups[0]
  if (groups.length !== 1 || !group || !Array.isArray(group.errors) || !Array.isArray(group.skills)) throw invalid()
  return { cwd, skills: group.skills.map(object), errors: group.errors.map(object) }
}

function normalized(name: string) {
  return name.toLowerCase().normalize('NFC')
}

// A diagnostic can outlive the native file it refers to. Resolve its nearest
// existing parent and reject dangling links, stale managed paths and project
// aliases before classifying it as unrelated.
async function missingNative(raw: string, cwd: string, root: string) {
  if (raw !== normalize(raw) || inRoot(root, raw) || inRoot(join(cwd, '.agents', 'skills'), raw)) return false
  const project = join(await realpath(cwd), '.agents', 'skills')
  let path = raw
  while (path !== dirname(path)) {
    const missing = await lstat(path).then(() => false, error =>
      error.code === 'ENOENT' || (path === raw && ['EACCES', 'EPERM'].includes(error.code)))
    if (!missing) return false
    path = dirname(path)
    try {
      const canonical = join(await realpath(path), relative(path, raw))
      return !inRoot(root, canonical) && !inRoot(project, canonical)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false
    }
  }
  return false
}

function identifyTargets(targets: Targets, previous?: Discovery, managedRoot?: string) {
  const expected = new Map<string, string>()
  for (const [code, dir] of targets) {
    const path = join(dir, 'SKILL.md')
    if (!isAbsolute(path) || expected.has(path) || (managedRoot && !inRoot(managedRoot, path))) throw invalid()
    expected.set(path, code)
  }
  const previousFiles = new Set(previous?.loaded.values())
  const seen = new Set<string>()
  async function identify(raw: unknown, diagnosticCwd?: string) {
    if (typeof raw !== 'string' || !isAbsolute(raw)) throw invalid()
    const path = await realpath(raw).catch(async error => {
      if (!diagnosticCwd || !managedRoot || previousFiles.has(raw) ||
          !['ENOENT', 'EACCES', 'EPERM'].includes(error.code) ||
          !await missingNative(raw, diagnosticCwd, managedRoot)) throw invalid()
      return raw
    })
    if (raw !== path && (previousFiles.has(raw) || (managedRoot && inRoot(managedRoot, raw)))) throw invalid()
    const code = expected.get(path)
    if (code !== undefined) {
      if (seen.has(code)) throw invalid()
      seen.add(code)
    } else if (previousFiles.has(path) || (managedRoot && (inRoot(managedRoot, raw) || inRoot(managedRoot, path)))) {
      throw invalid()
    }
    return { path, code }
  }
  return { identify, seen }
}

async function verify(group: ReturnType<typeof groupFor>, targets: Targets, previous?: Discovery,
  managedRoot?: string, excluded?: ReadonlySet<string>): Promise<AvailableSkills> {
  const { identify, seen } = identifyTargets(targets, previous, managedRoot)
  const failures = new Map<string, FailureCode>()
  let nativeErrors = 0
  for (const error of group.errors) {
    if (typeof error.message !== 'string') throw invalid()
    const { code } = await identify(error.path, group.cwd)
    if (code === undefined) nativeErrors++
    else failures.set(code, 'SKILL_INVALID')
  }
  const names = new Map<string, number>()
  const candidates = new Map<string, { name: string; path: string }>()
  for (const skill of group.skills) {
    if (typeof skill.enabled !== 'boolean' || typeof skill.name !== 'string') throw invalid()
    const { code, path } = await identify(skill.path)
    const key = normalized(skill.name)
    if (skill.enabled) names.set(key, (names.get(key) ?? 0) + 1)
    if (code === undefined) {
      // An enabled native namesake would receive the mention after quarantine.
      if (skill.enabled && excluded?.has(key)) throw invalid()
      continue
    }
    if (skill.scope !== 'repo' || skill.pluginId != null) throw invalid()
    const name = marketSkillCodeSchema.safeParse(skill.name)
    // A project confirming quarantine must be able to exclude the exact
    // declared name, including when a native skill has the same name.
    if (excluded && name.success && normalized(name.data.trim()) !== normalized(code)) throw invalid()
    if (!skill.enabled || !name.success) failures.set(code, 'SKILL_INVALID')
    else candidates.set(code, { name: name.data, path })
  }
  for (const code of targets.keys()) if (!seen.has(code)) failures.set(code, 'SKILL_NOT_FOUND')
  const loaded = new Map<string, string>()
  const identities = new Map<string, string>()
  for (const [code, { name, path }] of candidates) {
    if (names.get(normalized(name)) !== 1) {
      failures.set(code, 'SKILL_NAME_CONFLICT')
      continue
    }
    const stat = await lstat(path, { bigint: true })
    if (!stat.isFile() || stat.nlink !== 1n) throw invalid()
    if (!stat.size || stat.size > managedSkillFileBytes) {
      failures.set(code, 'SKILL_INVALID')
      continue
    }
    loaded.set(name, path)
    identities.set(path, fingerprint(stat))
  }
  fingerprints.set(loaded, identities)
  return { loaded, failures, nativeErrors }
}

async function discover(
  connection: CodexConnection, cwd: string, targets: Targets, force: boolean, managedRoot: string | undefined, strict: boolean,
  excluded?: ReadonlySet<string>,
): Promise<AvailableSkills> {
  const entries = cache.get(connection) ?? new Map<string, Discovery>()
  cache.set(connection, entries)
  const previous = entries.get(cwd)
  if (!force && previous && previous.managedRoot === managedRoot && isSkillLoadCurrent(connection, cwd, targets)) {
    entries.delete(cwd)
    entries.set(cwd, { ...previous, targets })
    if (strict && previous.nativeErrors) throw invalid()
    return { loaded: previous.loaded, failures: new Map(), nativeErrors: previous.nativeErrors }
  }
  // A failed reload must not leave a previously accepted manifest available for reuse.
  if (previous) entries.set(cwd, { ...previous, revision: -1 })
  const revision = connection.skillRevision
  let found: AvailableSkills = { loaded: new Map(), failures: new Map(), nativeErrors: 0 }
  if (force || managedRoot || targets.size || previous) {
    const refresh = async () => {
      const { data } = await connection.request('skills/list', { cwds: [cwd], forceReload: true })
      const result = await verify(groupFor(data, cwd), targets, previous, managedRoot, force ? excluded : undefined)
      if (revision !== connection.skillRevision || connection.closed) throw invalid()
      return result
    }
    found = await refresh()
    if (!strict && [...found.failures.values()].includes('SKILL_NOT_FOUND')) found = await refresh()
    if (strict && (found.failures.size || found.nativeErrors)) throw invalid()
    if (found.failures.size) return found
  }
  if (revision !== connection.skillRevision || connection.closed) throw invalid()
  entries.delete(cwd)
  entries.set(cwd, { revision, targets, managedRoot, loaded: found.loaded, nativeErrors: found.nativeErrors })
  if (entries.size > maxCachedProjects) entries.delete(entries.keys().next().value!)
  return found
}

export async function prepareSkillLoad(
  connection: CodexConnection, cwd: string, targets: Targets, force: boolean, managedRoot?: string,
): Promise<LoadedSkills> {
  return (await discover(connection, cwd, targets, force, managedRoot, true)).loaded
}

export function discoverAvailableSkills(
  connection: CodexConnection, cwd: string, targets: Targets, force: boolean, managedRoot: string, excluded?: ReadonlySet<string>,
): Promise<AvailableSkills> {
  return discover(connection, cwd, targets, force, managedRoot, false, excluded)
}

function* mentions(text: string) {
  for (const match of text.matchAll(/(?<![\\\w$])\$([\p{L}\p{M}\p{N}_.-]+)(?![\p{L}\p{M}\p{N}_./\\-])/gu)) {
    yield match[1]!
  }
}

export function mentionedSkillCodes(text: string): Set<string> {
  const codes = new Set<string>()
  for (const token of mentions(text)) codes.add(normalized(token.replace(/\.$/, '')))
  return codes
}

export function explicitSkillInputs(text: string, loaded: LoadedSkills): RpcObject[] {
  const names = new Set<string>()
  for (const token of mentions(text)) {
    const name = loaded.has(token) ? token : token.replace(/\.$/, '')
    if (loaded.has(name)) names.add(name)
  }
  return [...names].map(name => ({ type: 'skill', name, path: loaded.get(name) }))
}
