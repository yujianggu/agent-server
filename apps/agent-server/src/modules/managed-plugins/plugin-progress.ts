import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { mkdir, open, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import { pathPart } from '../managed-skills/git-path-part.js'
import { requireDirectory, requireManagedCheckout } from '../managed-skills/installed-checkout.js'
import type { PluginReference, PluginScope } from './plugin-checkout.js'

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'
const invalid = () => new Error('Unsafe plugin progress')
const maxBytes = 8 * 1024 * 1024
const retrySchema = z.strictObject({
  key: z.string().regex(/^[a-f0-9]{64}$/), attempts: z.int().positive().max(5), retryAt: z.int().positive(),
})
type Retry = z.infer<typeof retrySchema>
type Files = { token?: string; inventory?: string; errors?: string }
const noFiles: Files = {}
const tokenPattern = /^(?:[a-f0-9]{64}|[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/

const pending = new Map<string, Promise<void>>()
type Location = PluginScope | Pick<PluginScope, 'userId'> | 'checkout' | undefined
function parts(scope: Location) {
  if (scope === 'checkout') return []
  if (!scope) return ['system']
  const owner = ['users', pathPart(scope.userId)]
  return 'projectId' in scope ? [...owner, pathPart(scope.projectId)] : owner
}

// Different projects share the system receipt. Serialize each receipt's reads
// and multi-file publication, including the case without an existing token row.
async function serialized<T>(root: string, scope: Location, action: () => Promise<T>) {
  const key = resolve(root, '.git', 'agent-server-plugins', ...parts(scope))
  const work = (pending.get(key) ?? Promise.resolve()).then(action)
  const done = work.then(() => {}, () => {})
  pending.set(key, done)
  try { return await work }
  finally { if (pending.get(key) === done) pending.delete(key) }
}

// Progress is private to the managed clone. Never create a checkout or traverse
// an unverified parent just to publish an acknowledgement.
async function directory(root: string, scope: Location, create: boolean) {
  try {
    await requireDirectory(root, true)
    await requireManagedCheckout(root)
    let current = join(root, '.git')
    for (const part of ['agent-server-plugins', ...parts(scope)]) {
      current = join(current, part)
      if (create) await mkdir(current, { mode: 0o700 }).catch(error => {
        if (error.code !== 'EEXIST') throw error
      })
      await requireDirectory(current, true)
    }
    return current
  } catch (error) {
    if (missing(error)) return
    throw error
  }
}

async function read(file: string, limit = maxBytes) {
  try {
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const info = await handle.stat()
      if (!info.isFile() || info.nlink !== 1 || (info.mode & 0o077)
        || (process.getuid && info.uid !== process.getuid())) throw invalid()
      // An oversized private receipt is stale, not absent. Never read its
      // contents, but let publication replace it after all safety checks.
      return info.size > limit ? '' : await handle.readFile('utf8')
    } finally { await handle.close() }
  } catch (error) {
    if (!missing(error)) throw error
  }
}

async function existing(path?: string): Promise<Files> {
  if (!path) return noFiles
  // Never trust a receipt as evidence of a successful verification.
  // Invalid contents are stale. Unsafe paths, ownership and permissions still fail.
  const token = await read(join(path, '.change-token'), 512)
  const inventory = await read(join(path, 'installed.json'))
  const errors = await read(join(path, 'errors.json'))
  return { inventory, token, errors }
}

async function publish(file: string, content?: string) {
  if (content === undefined) return rm(file, { force: true })
  if (Buffer.byteLength(content) > maxBytes) throw invalid()
  const staged = file + '.' + randomUUID()
  await writeFile(staged, content, { flag: 'wx', mode: 0o600 })
  try { await rename(staged, file) }
  finally { await rm(staged, { force: true }) }
}

export function referenceKey(pin: PluginReference) {
  return createHash('sha256').update(JSON.stringify(pin)).digest('hex')
}

function lostReference({ inventory, token }: Files, pins: readonly PluginReference[]) {
  if (!pins.length) return true
  // If the previous token is trustworthy but the previous inventory is not,
  // we cannot rule out a removal. This does not apply to a fresh checkout.
  const confirmed = !!token && tokenPattern.test(token)
  if (!inventory) return confirmed
  let previous: unknown
  try { previous = JSON.parse(inventory) }
  catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    return confirmed
  }
  // Compare opaque identifiers only. Filesystem access always uses objects
  // re-selected from the database, never locations from a receipt.
  const active = new Set(pins.map(pin => pin.path))
  if (!Array.isArray(previous)) return confirmed
  return previous.some(pin => typeof pin?.path === 'string' ? !active.has(pin.path) : confirmed)
}

export async function progressState(root: string, scope: PluginScope | undefined, token: string | null,
  pins: readonly PluginReference[]) {
  if (token !== null && !tokenPattern.test(token)) throw invalid()
  const files = await serialized(root, scope, async () => existing(await directory(root, scope, false)))
  const absent = files.inventory === undefined && files.errors === undefined && files.token === undefined
  const sameInventory = files.inventory === JSON.stringify(pins)
  const current = (!token && !pins.length && absent)
    || (files.errors === undefined && files.token === (token ?? undefined) && sameInventory)
  // A removed reference cannot fail the per-pin check. Pure additions and
  // fresh, fully verified non-empty inventories do not require a fetch.
  const removed = !!token && token !== files.token && lostReference(files, pins)
  return { current, removed }
}

// An owner's token covers all projects. A successful fetch of the complete
// branch for that token also covers a different project's next verification.
export async function ownerRefreshed(root: string, userId: string, token: string, save = false) {
  if (!tokenPattern.test(token)) throw invalid()
  const owner = { userId }
  return serialized(root, owner, async () => {
    const path = await directory(root, owner, save)
    if (!path) return false
    const file = join(path, '.refresh-token')
    if (await read(file, 512) === token) return true
    if (save) await publish(file, token)
    return false
  })
}

export async function readRetries(root: string, scope?: PluginScope) {
  const files = await serialized(root, scope, async () => existing(await directory(root, scope, false)))
  if (!files.errors) return new Map<string, Retry>()
  let records: unknown
  try { records = JSON.parse(files.errors) }
  catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    return new Map<string, Retry>()
  }
  const errors = retrySchema.array().safeParse(records)
  return new Map((errors.data ?? []).map(error => [error.key, error]))
}

const retryLimit = 300_000

export function waitingForRetry(prior: Retry) {
  const delay = prior.retryAt - Date.now()
  return delay > 0 && delay <= retryLimit
}

export function nextRetry(key: string, prior?: Retry): Retry {
  const attempts = Math.min(5, (prior?.attempts ?? 0) + 1)
  const delay = Math.min(retryLimit, 30_000 * 2 ** (attempts - 1))
  return { key, attempts, retryAt: Date.now() + delay }
}

// Checkout refresh may fail after the removal was already acknowledged,
// when the remote cleanup finishes. Its retry belongs to the whole clone.
async function refreshRecord(path?: string) {
  if (!path) return
  const text = await read(join(path, 'refresh.json'), 512)
  if (text === undefined) return
  try {
    const retry = retrySchema.safeParse(JSON.parse(text))
    if (retry.success) return retry.data
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
  }
  // A damaged pending flag needs a fresh checkout before we discard it.
  return { key: '', attempts: 0, retryAt: 0 }
}

export function pendingRefresh(root: string) {
  return serialized(root, 'checkout', async () => refreshRecord(await directory(root, 'checkout', false)))
}

export function recordRefresh(root: string, success: boolean, expected?: Retry | null) {
  return serialized(root, 'checkout', async () => {
    const path = await directory(root, 'checkout', !success)
    if (!path) return
    const prior = await refreshRecord(path)
    // A later background refresh must not be undone by a delayed caller.
    if (expected !== undefined && expected?.key !== prior?.key) return
    const file = join(path, 'refresh.json')
    if (success) {
      if (prior) await publish(file)
      return
    }
    const key = createHash('sha256').update(randomUUID()).digest('hex')
    await publish(file, JSON.stringify(nextRetry(key, prior)))
  })
}

// A failed branch refresh cannot approve an inventory change. Remove only
// the affected scope's old confirmation, retaining the last inventory.
export function revokeProgress(root: string, scope?: PluginScope) {
  return serialized(root, scope, async () => {
    const path = await directory(root, scope, false)
    if (!path) return
    const file = join(path, '.change-token')
    if (await read(file, 512) !== undefined) await rm(file)
  })
}

// Publish the token last. Partial failure removes an old success marker even
// when the selected revision did not change (for example, after local damage).
export function saveProgress(root: string, scope: PluginScope | undefined, token: string | null,
  pins: readonly PluginReference[], retries: readonly Retry[]) {
  return serialized(root, scope, () => publishProgress(root, scope, token, pins, retries))
}

async function publishProgress(root: string, scope: PluginScope | undefined, token: string | null,
  pins: readonly PluginReference[], retries: readonly Retry[]) {
  if (token !== null && !tokenPattern.test(token)) throw invalid()
  const path = await directory(root, scope, !!token || !!pins.length || !!retries.length)
  if (!path) {
    if (pins.length) throw new Error('Plugin checkout not available')
    return
  }
  const current = await existing(path)
  const inventory = JSON.stringify(pins)
  const errors = retries.length ? JSON.stringify(retries) : undefined
  const marker = retries.length ? undefined : token ?? undefined
  if (current.token === marker && current.inventory === inventory && current.errors === errors) return
  const file = join(path, '.change-token')
  if (current.token !== undefined) await rm(file)
  if (current.inventory !== inventory) await publish(join(path, 'installed.json'), inventory)
  if (current.errors !== errors) await publish(join(path, 'errors.json'), errors)
  if (marker) await publish(file, marker)
}
