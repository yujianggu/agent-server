import { randomUUID } from 'node:crypto'
import { lstat, open, realpath, rename, symlink, unlink } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { safeSkillSegment } from '../../../modules/managed-skills/git-repository.js'
import type { SkillChangePlan, SkillInstallLocation, SkillReference } from '../../../modules/managed-skills/skill-change-plan.js'
import { inventoryName, linkHash, managedLink, maxReceiptBytes, observedLinkDrift, parsePins, pendingName, publicPin,
  readInventory, SkillLinkDrift, SkillNameConflict, type LocalPin } from './skill-location.js'

type ReceiptName = typeof inventoryName | typeof pendingName
type Edit = { path: string; before?: string; after?: string; pin: LocalPin }
type Failure = 'SKILL_INSTALL_FAILED' | 'SKILL_NAME_CONFLICT'
type Failures = Map<string, Failure>

// A pending-only entry proves that an installation was intended, not that the
// link existed. Only a committed slot found damaged during inspection can drift.
function repairPolicy(plan: SkillChangePlan, committed: LocalPin[], failures: Failures) {
  const existing = new Set(committed.filter(pin => pin.linkHash).map(pin => pin.skillCode))
  const affected = [...plan.remove, ...plan.update.map(item => item.current), ...plan.replace.map(item => item.current)]
  const damaged = new Map(affected.filter(pin => pin.damaged).map(pin => [pin.skillCode, observedLinkDrift(pin)]))
  return { existing, damaged, failures }
}

export async function hasPendingInstall(location: SkillInstallLocation) {
  return await location.ensureDirectory(false) && !!await readInventory(location.directory, pendingName)
}

export async function readSkillPins(location: SkillInstallLocation): Promise<SkillReference[]> {
  if (!await location.ensureDirectory(false)) return []
  const pins = await readInventory(location.directory, pendingName) ?? await readInventory(location.directory, inventoryName)
  return pins?.map(publicPin) ?? []
}

async function verifyReceipt(location: SkillInstallLocation, name: ReceiptName, expected?: LocalPin[]) {
  if (!await location.ensureDirectory(false) || !isDeepStrictEqual(await readInventory(location.directory, name), expected)) {
    throw new Error('Skill inventory changed during installation')
  }
}

async function publish(location: SkillInstallLocation, name: ReceiptName, previous?: LocalPin[], pins?: LocalPin[]) {
  const path = join(location.directory, name)
  await verifyReceipt(location, name, previous)
  if (isDeepStrictEqual(previous, pins)) return
  if (!pins) return unlink(path)
  const body = JSON.stringify(pins)
  if (Buffer.byteLength(body) > maxReceiptBytes) throw new Error('Skill inventory too large')
  const temporary = path + '.' + randomUUID()
  const file = await open(temporary, 'wx', 0o600)
  try {
    try { await file.writeFile(body) }
    finally { await file.close() }
    await verifyReceipt(location, name, previous)
    await rename(temporary, path)
  } finally {
    await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error })
  }
}

function desiredPins(previous: LocalPin[], plan: SkillChangePlan, targets: ReadonlyMap<string, string>) {
  const desired = new Map<string, SkillReference>(previous.map(pin => [pin.skillCode, publicPin(pin)]))
  const changes = [...plan.update, ...plan.replace]
  const expected = [...plan.remove, ...changes.map(change => change.current)]
  for (const { damaged: _damage, ...pin } of expected) {
    if (!isDeepStrictEqual(desired.get(pin.skillCode), pin)) throw new Error('Stale skill installation plan')
  }
  if (plan.add.some(pin => desired.has(pin.skillCode))) throw new Error('Stale skill installation plan')
  for (const pin of plan.remove) desired.delete(pin.skillCode)
  for (const { target } of changes) desired.set(target.skillCode, target)
  for (const pin of plan.add) desired.set(pin.skillCode, pin)
  if (targets.size !== desired.size || [...desired.keys()].some(code => !targets.has(code))) {
    throw new Error('Incomplete skill targets')
  }
  return parsePins([...desired.values()])
}

async function validatedTarget(target: string) {
  if (!isAbsolute(target) || await realpath(target) !== target) throw new Error('Invalid skill target')
  const entry = await lstat(join(target, 'SKILL.md'))
  if (!entry.isFile() || !entry.size || entry.nlink !== 1) throw new Error('Invalid skill entry')
  return target
}

async function selectedTarget(code: string, target: string | undefined, failures?: Failures) {
  if (target === undefined) return
  try { return await validatedTarget(target) }
  catch (error) {
    if (!failures) throw error
    failures.set(code, 'SKILL_INSTALL_FAILED')
    return undefined
  }
}

async function prepare(directory: string, previous: LocalPin[], desired: LocalPin[],
  targets: ReadonlyMap<string, string>, repair?: ReturnType<typeof repairPolicy>) {
  const old = new Map(previous.map(pin => [pin.skillCode, pin]))
  const all = new Map([...previous, ...desired].map(pin => [pin.skillCode, pin]))
  const edits: Edit[] = []
  const pending: LocalPin[] = []
  const final: LocalPin[] = []
  for (const [code, item] of all) {
    const path = join(directory, safeSkillSegment(code))
    let before: string | undefined
    const observed = repair?.existing.has(code) && repair.damaged.get(code)
    try { before = await managedLink(path, old.get(code), !!observed) }
    catch (error) {
      const pendingOnly = repair?.damaged.has(code) && !repair.existing.has(code)
      if (!repair || !(error instanceof SkillNameConflict || (pendingOnly && error instanceof SkillLinkDrift))) throw error
      if (targets.has(code)) repair.failures.set(code, 'SKILL_NAME_CONFLICT')
      // A user-owned path must never appear in the journal or rollback edits.
      continue
    }
    if (observed && (!before || linkHash(before) !== observed)) throw new Error('Skill link changed after inspection')
    const after = await selectedTarget(code, targets.get(code), repair?.failures)
    const pin = { ...publicPin(item), ...(after && { linkHash: linkHash(after) }) }
    if (after) final.push(pin)
    const journal = { ...pin, ...(before && before !== after && { previousLinkHash: linkHash(before) }) }
    pending.push(journal)
    if (before !== after) edits.push({ path, before, after, pin: journal })
  }
  return { edits, pending: parsePins(pending), final: parsePins(final) }
}

async function applyEdit(location: SkillInstallLocation, edit: Edit, failures?: Failures) {
  try { await apply(location, edit) }
  catch (error) {
    // Removing a revoked link is mandatory. A concurrent change is never a
    // recoverable failure, even if the new entry happens to be a symlink.
    if (!failures || !edit.after || !(error as NodeJS.ErrnoException).code) throw error
    try { await apply(location, edit) }
    catch (retryError) {
      if (!(retryError as NodeJS.ErrnoException).code || !await location.ensureDirectory(false) ||
          await managedLink(edit.path, edit.pin) !== edit.before) throw retryError
      failures.set(edit.pin.skillCode, 'SKILL_INSTALL_FAILED')
      if (!edit.before) return
      const removal = { ...edit, after: undefined }
      await apply(location, removal)
      return removal
    }
  }
  return edit
}

// Compare only the literal link text. Never traverse an existing project link or
// recursively remove anything. New links are created exclusively at their name.
async function apply(location: SkillInstallLocation, edit: Edit) {
  const { path, before, after, pin } = edit
  if (!await location.ensureDirectory(false) || await managedLink(path, pin) !== before) {
    throw new Error('Project skill link changed during installation')
  }
  if (!after) return unlink(path)
  if (!before) return symlink(after, path, 'dir')
  const temporary = join(dirname(location.directory), '.skill-' + randomUUID())
  await symlink(after, temporary, 'dir')
  try {
    if (await managedLink(path, pin) !== before) throw new Error('Project skill link changed during installation')
    await rename(temporary, path)
  } finally {
    await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error })
  }
}

async function verifyStagedLinks(directory: string, pending: LocalPin[], failures?: Failures) {
  for (const item of pending) {
    const path = join(directory, safeSkillSegment(item.skillCode))
    const target = await managedLink(path, item)
    const expected = failures?.has(item.skillCode) ? undefined : item.linkHash
    if ((target && linkHash(target)) !== expected) throw new Error('Unverified skill link')
    if (target) await validatedTarget(target)
  }
}

// The caller serializes one physical workspace through discovery and commit.
// A private write-ahead receipt identifies both generations by hash if interrupted.
// Only the caller's verified targets supply installation paths.
async function stage(location: SkillInstallLocation, plan: SkillChangePlan, targets: ReadonlyMap<string, string>,
  failures?: Failures) {
  if (!await location.ensureDirectory(true)) throw new Error('Missing project skill directory')
  const directory = location.directory
  const committed = await readInventory(directory, inventoryName)
  const interrupted = await readInventory(directory, pendingName)
  const previous = interrupted ?? committed ?? []
  const desired = desiredPins(previous, plan, targets)
  const repair = failures && repairPolicy(plan, committed ?? [], failures)
  const { edits, pending, final } = await prepare(directory, previous, desired, targets, repair)
  const applied: Edit[] = []
  const journal = edits.length ? pending : interrupted
  let finished = false

  async function rollback() {
    if (finished) return
    await verifyReceipt(location, pendingName, journal)
    for (const { path, before, after, pin } of applied.slice().reverse()) {
      await apply(location, { path, before: after, after: before, pin })
    }
    await publish(location, pendingName, journal, interrupted)
    finished = true
  }

  await verifyReceipt(location, inventoryName, committed)
  await publish(location, pendingName, interrupted, journal)
  try {
    for (const edit of edits) {
      const completed = await applyEdit(location, edit, failures)
      if (completed) applied.push(completed)
    }
  } catch (error) {
    await rollback()
    throw error
  }

  async function commit() {
    if (finished) return
    await verifyReceipt(location, pendingName, journal)
    await verifyStagedLinks(directory, pending, failures)
    const installed = final.filter(item => !failures?.has(item.skillCode))
    await publish(location, inventoryName, committed, installed.length ? installed : undefined)
    finished = true
    if (journal) await publish(location, pendingName, journal)
  }
  return { commit, rollback }
}

export function stageSkills(location: SkillInstallLocation, plan: SkillChangePlan, targets: ReadonlyMap<string, string>) {
  return stage(location, plan, targets)
}

export async function stageAvailableSkills(location: SkillInstallLocation, plan: SkillChangePlan,
  targets: ReadonlyMap<string, string>) {
  const failures: Failures = new Map()
  const transaction = await stage(location, plan, targets, failures)
  return { ...transaction, failures: new Map(failures) as ReadonlyMap<string, Failure> }
}
