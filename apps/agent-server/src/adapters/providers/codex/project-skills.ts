import { lstat, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import type { ProjectSkillContext } from '../../../modules/managed-skills/skill-change-resolver.js'
import { compareSkills, hasChanges, type SkillInstallLocation, type SkillReference } from '../../../modules/managed-skills/skill-change-plan.js'
import { ServiceError } from '../../../service-error.js'
import { ProviderFailure, type ProviderInput } from '../../../modules/turns/ports/turn-provider.js'
import { RpcFailure, type CodexConnection } from './connection.js'
import { stageAvailableSkills, readSkillPins } from './skill-installer.js'
import { isSkillLoadCurrent, discoverAvailableSkills, mentionedSkillCodes, verifySkillEntry, type LoadedSkills } from './skill-loader.js'

import { dueForRetry, readFailures, recordFailures, samePin, saveFailures, type Failures } from '../../../modules/managed-skills/skill-failure-state.js'

type Selection = Awaited<ReturnType<ProjectSkillContext['resolve']>>
type SystemLease = Awaited<ReturnType<NonNullable<ProjectSkillContext['system']>['acquire']>>
type Snapshot = Pick<Selection, 'targets' | 'generation'> & {
  root: string
  token: string | null
  systemToken?: string | null
  loaded: LoadedSkills
  errors: Failures
  immutable?: boolean
  directoryStamp?: string
  revision: number
}
type Project = { preparing?: Promise<void>; readers: Set<Promise<void>>; snapshot?: Snapshot }
const projects = new Map<string, Project>()
const maxIdleProjects = 256

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(finish => { resolve = finish })
  return { promise, resolve }
}

async function waitFor(work: Promise<unknown>, signal: AbortSignal) {
  signal.throwIfAborted()
  let reject!: (error: unknown) => void
  const cancelled = new Promise<never>((_, fail) => { reject = fail })
  const stop = () => reject(signal.reason)
  signal.addEventListener('abort', stop, { once: true })
  try { await Promise.race([work, cancelled]) }
  finally { signal.removeEventListener('abort', stop) }
}

// The installation belongs to the physical project, even if Codex receives an alias as cwd.
async function lockProject(directory: string, signal: AbortSignal) {
  for (;;) {
    signal.throwIfAborted()
    const project: Project = projects.get(directory) ?? { readers: new Set() }
    if (project.preparing) {
      await waitFor(project.preparing, signal)
      continue
    }
    const ready = deferred()
    project.preparing = ready.promise
    projects.delete(directory)
    projects.set(directory, project)
    return { project, unlock() {
      project.preparing = undefined
      ready.resolve()
      if (projects.size > maxIdleProjects) {
        for (const [key, value] of projects) {
          if (!value.preparing && !value.readers.size) projects.delete(key)
          if (projects.size <= maxIdleProjects) break
        }
      }
    } }
  }
}

function retain(project: Project, snapshot: Snapshot, system?: SystemLease, release?: () => void) {
  const done = deferred()
  project.snapshot = snapshot
  project.readers.add(done.promise)
  return {
    loaded: snapshot.loaded, token: snapshot.token, systemToken: snapshot.systemToken,
    release() {
      if (!project.readers.delete(done.promise)) return
      done.resolve()
      try { release?.() } finally { system?.release() }
    },
  }
}

interface Request {
  connection: CodexConnection
  cwd: string
  location: SkillInstallLocation
  context: ProjectSkillContext
  system?: SystemLease
  signal: AbortSignal
  mentions: Set<string>
  notify: ProviderInput['skillNotice']
}

// A link replacement changes the directory even if the database token did not change.
async function directoryStamp(location: SkillInstallLocation) {
  if (!await location.ensureDirectory(false)) return
  const dir = await lstat(location.directory, { bigint: true })
  return [dir.dev, dir.ino, dir.ctimeNs].join('/')
}

async function currentSnapshot(project: Project, request: Request) {
  const { connection, cwd, context, location } = request
  const saved = project.snapshot
  if (!saved || saved.token !== context.claimedToken || saved.systemToken !== request.system?.token ||
      saved.root !== context.root ||
      !isSkillLoadCurrent(connection, cwd, saved.targets, request.system?.targets) || await context.check(location, saved.token) ||
      await directoryStamp(location) !== saved.directoryStamp) return
  // An explicit mention will be verified again immediately before dispatch.
  // If the cached entry drifted, attempt the normal source repair first.
  try {
    for (const code of request.mentions) {
      for (const target of [saved.targets.get(code), request.system?.targets.get(code)]) {
        if (target) await verifySkillEntry(saved.loaded, join(target, 'SKILL.md'))
      }
    }
  } catch { return }
  if (isSkillLoadCurrent(connection, cwd, saved.targets, request.system?.targets)) return saved
}

async function reuse(project: Project, request: Request, saved: Snapshot) {
  const { connection, cwd, context, signal } = request
  if (saved.immutable || !saved.targets.size) return retain(project, saved, request.system)
  const lease = await context.pin(signal).catch(error => {
    if (error.code !== 'ENOENT') throw error
    return undefined
  })
  if (!lease) return
  if (lease.generation === saved.generation && isSkillLoadCurrent(connection, cwd, saved.targets, request.system?.targets)) {
    return retain(project, saved, request.system, () => lease.release())
  }
  lease.release()
}

async function discover(request: Request, targets: Selection['targets'], root: string, excluded: Set<string>) {
  const { connection, cwd, signal } = request
  const refresh = () => discoverAvailableSkills(connection, cwd, targets, true, root, excluded, request.system?.targets)
  try {
    return await refresh()
  } catch (error) {
    // One retry covers a transient RPC failure or a skills/changed during publication.
    signal.throwIfAborted()
    if (connection.closed) throw error
    return refresh().catch(failure => {
      // No authoritative list was obtained. A plain turn can only proceed
      // after another scan proves that every affected link is out of scope.
      if (!targets.size || request.system?.targets.size || !(failure instanceof RpcFailure) || connection.closed ||
          !['oversized', 'timeout', 'rejected'].includes(failure.reason)) throw failure
      const failures = new Map([...targets.keys()].map(code => [code, 'SKILL_NOT_FOUND']))
      return { failures, loaded: new Map<string, string>(), nativeErrors: 0 }
    })
  }
}

async function expectedPins(request: Request, selection: Selection) {
  if (selection.expected) return selection.expected
  const { add, update, replace } = selection.plan
  const desired = new Map((await readSkillPins(request.location)).map(pin => [pin.skillCode, pin]))
  for (const pin of add) desired.set(pin.skillCode, pin)
  for (const { target } of [...update, ...replace]) desired.set(target.skillCode, target)
  return [...desired.values()].filter(pin => selection.targets.has(pin.skillCode))
}

async function install(request: Request, selection: Selection, pins: readonly SkillReference[], deferred: Set<string>) {
  const { location, context, signal } = request
  const targets = new Map(selection.targets)
  const failed = new Map(selection.failures)
  const root = await realpath(context.root).catch(error => {
    if (error.code === 'ENOENT' && !targets.size) return context.root
    throw error
  })
  let plan = selection.plan
  // The second pass physically removes rejected links before checking native discovery again.
  for (let pass = 0; pass < 2; pass++) {
    signal.throwIfAborted()
    const staged = hasChanges(plan) || targets.size ? await stageAvailableSkills(location, plan, targets) : undefined
    try {
      for (const [code, reason] of staged?.failures ?? []) {
        failed.set(code, reason)
        targets.delete(code)
      }
      const excluded = new Set([...failed.keys(), ...deferred].map(code => code.toLowerCase().normalize('NFC')))
      const found = await discover(request, targets, root, excluded)
      signal.throwIfAborted()
      if (!found.failures.size) {
        await staged?.commit()
        return { targets, failed, loaded: found.loaded, nativeErrors: found.nativeErrors }
      }
      for (const [code, reason] of found.failures) {
        failed.set(code, reason)
        targets.delete(code)
      }
    } catch (error) {
      await staged?.rollback()
      throw error
    }
    await staged?.rollback()
    const remaining = pins.filter(pin => targets.has(pin.skillCode))
    plan = compareSkills(plan.changeToken, remaining, await location.listInstalledSkills(remaining, { repair: true }))
  }
  throw new Error('Unable to verify isolated skills')
}

async function load(request: Request, selection: Selection, token: string | null, previous: Failures, deferred: Set<string>) {
  const { location, context, signal, connection, notify } = request
  const pins = await expectedPins(request, selection)
  const { targets, failed, loaded, nativeErrors } = await install(request, selection, pins, deferred)
  signal.throwIfAborted()
  if (await context.current() !== token) throw new ServiceError('SKILL_SELECTION_CHANGED', 409)
  const { errors, notices } = recordFailures(previous, pins, failed, deferred, Date.now())
  if (previous.size || errors.size) await saveFailures(location, errors, previous)
  if (await context.check(location, token) && !await context.confirm(location, token)) {
    throw new ServiceError('SKILL_SELECTION_CHANGED', 409)
  }
  if (nativeErrors) await notify?.({ skillCode: 'native', version: 0, errorCode: 'SKILL_INVALID',
    retryCount: 0, state: 'native', notify: false })
  for (const notice of notices) await notify?.(notice)
  return { root: context.root, targets, generation: selection.generation, immutable: selection.immutable,
    token, systemToken: request.system?.token, loaded, errors, directoryStamp: await directoryStamp(location), revision: connection.skillRevision }
}

// On a partial retry, preserve the original trust boundary. Discovery may only
// refresh fingerprints of unchanged files or of newly verified source targets.
async function unchangedTargets(snapshot: Snapshot, signal: AbortSignal) {
  const result = new Map(snapshot.targets)
  const entries = [...snapshot.targets]
  for (let start = 0; start < entries.length; start += 16) {
    signal.throwIfAborted()
    await Promise.all(entries.slice(start, start + 16).map(async ([code, path]) => {
      try { await verifySkillEntry(snapshot.loaded, join(path, 'SKILL.md')) }
      catch { result.delete(code) }
    }))
  }
  return result
}

async function prepare(project: Project, request: Request) {
  const { location, context, signal, mentions, connection } = request
  const saved = await currentSnapshot(project, request)
  const now = Date.now()
  if (saved && ![...saved.errors.values()].some(error => dueForRetry(error, mentions, now))) {
    const cached = await reuse(project, request, saved)
    if (cached) return cached
  }
  // Never change a project's links under its active turns.
  if (project.readers.size) await waitFor(Promise.all(project.readers), signal)
  const before = project.snapshot
  project.snapshot = undefined
  const token = await context.current()
  const previous = saved?.errors ?? await readFailures(location)
  const deferred = new Set<string>()
  const recheck = (before && before.revision !== connection.skillRevision) || await context.check(location, token)
  const selection = await context.resolve(location, token, signal, {
    reuse: saved?.immutable && saved.token === token && !recheck ? await unchangedTargets(saved, signal) : undefined,
    defer(pin) {
      const old = previous.get(pin.skillCode)
      if (recheck || !old || !samePin(old, pin) || dueForRetry(old, mentions, now)) return false
      deferred.add(pin.skillCode)
      return true
    },
  })
  try {
    signal.throwIfAborted()
    if (await context.current() !== token) throw new ServiceError('SKILL_SELECTION_CHANGED', 409)
    const snapshot = await load(request, selection, token, previous, deferred)
    project.snapshot = snapshot
    if ([...snapshot.errors.keys()].some(code => mentions.has(code.toLowerCase().normalize('NFC')))) {
      throw new ProviderFailure('SKILL_EXPLICIT_UNAVAILABLE')
    }
    return retain(project, snapshot, request.system, () => selection.release())
  } catch (error) {
    selection.release()
    throw error
  }
}

export async function prepareProjectSkills(connection: CodexConnection, cwd: string, location: SkillInstallLocation,
  context: ProjectSkillContext, signal: AbortSignal, input?: Pick<ProviderInput, 'userText' | 'skillNotice'>) {
  const { project, unlock } = await lockProject(location.directory, signal)
  let system: SystemLease | undefined
  try {
    system = await context.system?.acquire(signal)
    signal.throwIfAborted()
    const mentions = mentionedSkillCodes(input?.userText ?? '')
    return await prepare(project, { connection, cwd, location, context, system, signal, mentions, notify: input?.skillNotice })
  } catch (error) {
    system?.release()
    signal.throwIfAborted()
    if (error instanceof ProviderFailure || (error instanceof ServiceError && error.code === 'SKILL_SELECTION_CHANGED')) throw error
    throw new ProviderFailure('SKILL_PREPARATION_FAILED')
  } finally {
    unlock()
  }
}
