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
  shared?: Targets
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

function sameTargets(current?: Targets, previous?: Targets) {
  if (current === previous) return true
  if (!current || !previous || current.size !== previous.size) return false
  for (const [code, path] of current) if (previous.get(code) !== path) return false
  return true
}

export function isSkillLoadCurrent(connection: CodexConnection, cwd: string, targets: Targets, shared?: Targets) {
  const entry = cache.get(connection)?.get(cwd)
  return !!entry && !connection.closed && entry.revision === connection.skillRevision &&
    sameTargets(targets, entry.targets) && sameTargets(shared, entry.shared)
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

type Target = { code: string; scope: 'repo' | 'user' }

function identifyTargets(targets: Targets, shared?: Targets, previous?: Discovery, managedRoot?: string) {
  // The same code can exist in both scopes. Only its verified path identifies a version.
  const expected = new Map<string, Target>()
  function register(entries: Targets, scope: Target['scope']) {
    for (const [code, dir] of entries) {
      const path = join(dir, 'SKILL.md')
      if (!isAbsolute(path) || expected.has(path) || (managedRoot && !inRoot(managedRoot, path))) throw invalid()
      expected.set(path, { code, scope })
    }
  }
  register(targets, 'repo')
  if (shared) register(shared, 'user')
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
    const target = expected.get(path)
    if (target) {
      if (seen.has(path)) throw invalid()
      seen.add(path)
    } else if (previousFiles.has(path) || (managedRoot && (inRoot(managedRoot, raw) || inRoot(managedRoot, path)))) {
      throw invalid()
    }
    return { path, target }
  }
  return { identify, missing: () => [...expected].filter(([path]) => !seen.has(path)) }
}

type Candidate = Target & { name: string; path: string }

async function verifiedSkills(candidates: Candidate[], names: Map<string, number>, failures: Map<string, FailureCode>) {
  const loaded = new Map<string, string>()
  const identities = new Map<string, string>()
  const sharedNames = new Set(candidates.filter(c => c.scope === 'user').map(c => normalized(c.name)))
  for (const { code, scope, name, path } of candidates) {
    const stat = await lstat(path, { bigint: true })
    if (!stat.isFile() || stat.nlink !== 1n) throw invalid()
    if (!stat.size || stat.size > managedSkillFileBytes) {
      if (scope === 'user') throw invalid()
      failures.set(code, 'SKILL_INVALID')
      continue
    }
    identities.set(path, fingerprint(stat))
    const key = normalized(name)
    if (names.get(key) === 1) loaded.set(name, path)
    // Codex may report both shared and project versions. Leave the original
    // mention in the prompt without adding either path as an explicit input.
    else if (!sharedNames.has(key)) failures.set(code, 'SKILL_NAME_CONFLICT')
  }
  fingerprints.set(loaded, identities)
  return loaded
}

async function verify(group: ReturnType<typeof groupFor>, targets: Targets, previous?: Discovery,
  managedRoot?: string, excluded?: ReadonlySet<string>, shared?: Targets) {
  const { identify, missing } = identifyTargets(targets, shared, previous, managedRoot)
  const failures = new Map<string, FailureCode>()
  let nativeErrors = 0
  for (const error of group.errors) {
    if (typeof error.message !== 'string') throw invalid()
    const { target } = await identify(error.path, group.cwd)
    if (!target) nativeErrors++
    else if (target.scope === 'user') throw invalid()
    else failures.set(target.code, 'SKILL_INVALID')
  }
  const names = new Map<string, number>()
  const candidates: Candidate[] = []
  for (const skill of group.skills) {
    if (typeof skill.enabled !== 'boolean' || typeof skill.name !== 'string') throw invalid()
    const { target, path } = await identify(skill.path)
    const key = normalized(skill.name)
    if (skill.enabled) names.set(key, (names.get(key) ?? 0) + 1)
    if (!target) {
      if (skill.enabled && excluded?.has(key)) throw invalid()
      continue
    }
    const { code, scope } = target
    if (skill.scope !== scope || skill.pluginId != null) throw invalid()
    const name = marketSkillCodeSchema.safeParse(skill.name)
    if ((excluded || scope === 'user') && name.success && normalized(name.data.trim()) !== normalized(code)) throw invalid()
    if (scope === 'user' && !name.success) throw invalid()
    if (!skill.enabled && (scope === 'user' || shared?.has(code))) continue
    if (!skill.enabled || !name.success) failures.set(code, 'SKILL_INVALID')
    else candidates.push({ ...target, name: name.data, path })
  }
  let missingShared = false
  for (const [, { code, scope }] of missing()) {
    // Some Codex versions may return only the selected namesake.
    if (shared?.has(code) && names.has(normalized(code))) continue
    if (scope === 'user') missingShared = true
    else failures.set(code, 'SKILL_NOT_FOUND')
  }
  return { loaded: await verifiedSkills(candidates, names, failures), failures, nativeErrors, missingShared }
}

async function discover(
  connection: CodexConnection, cwd: string, targets: Targets, force: boolean, managedRoot: string | undefined, strict: boolean,
  excluded?: ReadonlySet<string>, shared?: Targets,
): Promise<AvailableSkills> {
  const entries = cache.get(connection) ?? new Map<string, Discovery>()
  cache.set(connection, entries)
  const previous = entries.get(cwd)
  if (!force && previous && previous.managedRoot === managedRoot && isSkillLoadCurrent(connection, cwd, targets, shared)) {
    entries.delete(cwd)
    entries.set(cwd, { ...previous, targets, shared })
    if (strict && previous.nativeErrors) throw invalid()
    return { loaded: previous.loaded, failures: new Map(), nativeErrors: previous.nativeErrors }
  }
  // A failed reload must not leave a previously accepted manifest available for reuse.
  if (previous) entries.set(cwd, { ...previous, revision: -1 })
  const revision = connection.skillRevision
  let found: AvailableSkills = { loaded: new Map(), failures: new Map(), nativeErrors: 0 }
  if (force || managedRoot || targets.size || shared?.size || previous) {
    const refresh = async () => {
      const { data } = await connection.request('skills/list', { cwds: [cwd], forceReload: true })
      const result = await verify(groupFor(data, cwd), targets, previous, managedRoot, force ? excluded : undefined, shared)
      if (revision !== connection.skillRevision || connection.closed) throw invalid()
      return result
    }
    let result = await refresh()
    if (!strict && (result.missingShared || [...result.failures.values()].includes('SKILL_NOT_FOUND'))) result = await refresh()
    if (result.missingShared) throw invalid()
    found = { loaded: result.loaded, failures: result.failures, nativeErrors: result.nativeErrors }
    if (strict && (found.failures.size || found.nativeErrors)) throw invalid()
    if (found.failures.size) return found
  }
  if (revision !== connection.skillRevision || connection.closed) throw invalid()
  entries.delete(cwd)
  entries.set(cwd, { revision, targets, shared, managedRoot, loaded: found.loaded, nativeErrors: found.nativeErrors })
  if (entries.size > maxCachedProjects) entries.delete(entries.keys().next().value!)
  return found
}

export async function prepareSkillLoad(
  connection: CodexConnection, cwd: string, targets: Targets, force: boolean, managedRoot?: string,
): Promise<LoadedSkills> {
  return (await discover(connection, cwd, targets, force, managedRoot, true)).loaded
}

export function discoverAvailableSkills(
  connection: CodexConnection, cwd: string, targets: Targets, force: boolean, managedRoot: string, excluded?: ReadonlySet<string>, shared?: Targets,
): Promise<AvailableSkills> {
  return discover(connection, cwd, targets, force, managedRoot, false, excluded, shared)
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
