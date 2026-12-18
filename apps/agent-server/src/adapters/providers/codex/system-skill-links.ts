import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, readdir, readlink, realpath, rename, symlink, unlink } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { marketSkillCodeSchema } from '@agent-server/protocol'
import { z } from 'zod'
import { safeSkillSegment } from '../../../modules/managed-skills/git-repository.js'
import { requireDirectory } from '../../../modules/managed-skills/installed-checkout.js'
import { maxReceiptBytes } from './skill-location.js'

const digest = z.string().regex(/^[a-f0-9]{64}$/)
const entry = z.strictObject({ code: marketSkillCodeSchema, snapshot: digest.optional(), previous: digest.optional() })
const receipt = z.strictObject({ directory: z.string(), pending: z.boolean(), links: z.array(entry) })
type Receipt = z.infer<typeof receipt>
type Link = Receipt['links'][number]
type Targets = ReadonlyMap<string, string>
type Paths = { directory: string; cache: string; state: string; inventory: string }
type Edit = { path: string; before?: string; after?: string }

const invalid = () => new Error('Unsafe shared skill installation')
const slot = (code: string) => 'agent-server-' + safeSkillSegment(code)
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'

async function ensure(path: string, create: boolean, privateRoot = false) {
  if (create) {
    try { await mkdir(path, { mode: 0o700 }) }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
  }
  await requireDirectory(path, privateRoot)
}

// Identity includes the directory inode. Reusing a CODEX_HOME path must never
// give an old receipt permission to remove entries in a replacement folder.
async function identity(directory: string, create = false) {
  await ensure(dirname(directory), create)
  await ensure(directory, create)
  const stat = await lstat(directory, { bigint: true })
  return JSON.stringify([await realpath(directory), String(stat.dev), String(stat.ino)])
}

async function readReceipt({ state, inventory }: Paths) {
  await requireDirectory(state, true)
  const file = await open(inventory, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    .catch(error => { if (!missing(error)) throw error })
  if (!file) return
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > maxReceiptBytes || stat.mode & 0o077 ||
        (process.getuid && stat.uid !== process.getuid())) throw invalid()
    const data = receipt.parse(JSON.parse(await file.readFile('utf8')))
    if (new Set(data.links.map(link => slot(link.code))).size !== data.links.length ||
        data.links.some(link => !link.snapshot && !link.previous || !data.pending && link.previous)) throw invalid()
    return data
  } finally { await file.close() }
}

async function publish(paths: Paths, before: Receipt | undefined, after: Receipt) {
  const body = JSON.stringify(after)
  if (Buffer.byteLength(body) > maxReceiptBytes) throw invalid()
  const temp = paths.inventory + '.' + randomUUID()
  const file = await open(temp, 'wx', 0o600)
  try {
    try { await file.writeFile(body) }
    finally { await file.close() }
    if (!isDeepStrictEqual(await readReceipt(paths), before)) throw invalid()
    await rename(temp, paths.inventory)
  } finally {
    await unlink(temp).catch(error => { if (!missing(error)) throw error })
  }
}

// Only compare literal link text. Never follow a pre-existing host skill.
async function observed(path: string, cache: string, link?: Link) {
  const stat = await lstat(path).catch(error => { if (!missing(error)) throw error })
  if (!stat) return
  if (!link || !stat.isSymbolicLink() || stat.nlink !== 1 || (process.getuid && stat.uid !== process.getuid())) throw invalid()
  const value = await readlink(path)
  if (![link.snapshot, link.previous].some(key => key && value === join(cache, key))) throw invalid()
  return value
}

// The same Codex home can outlive the checkout and its receipt. Never let a
// link from another checkout silently become a native skill, even if dangling.
async function rejectOrphans(directory: string, previous?: Receipt) {
  try {
    await requireDirectory(dirname(directory))
    await requireDirectory(directory)
  } catch (error) {
    if (missing(error)) return
    throw error
  }
  const claimed = new Set(previous?.links.map(link => slot(link.code)))
  for (const file of await readdir(directory, { withFileTypes: true })) {
    if (!file.isSymbolicLink() || !file.name.startsWith('agent-server-') || claimed.has(file.name)) continue
    const target = resolve(directory, await readlink(join(directory, file.name)))
    const cache = dirname(target)
    if (basename(cache) === 'agent-server-skills' && basename(dirname(cache)) === '.git' &&
        digest.safeParse(basename(target)).success) throw invalid()
  }
}

async function validateTargets(cache: string, targets: Targets) {
  if (targets.size) await requireDirectory(cache, true)
  const names = new Set<string>()
  for (const [code, target] of targets) {
    const name = slot(marketSkillCodeSchema.parse(code))
    if (names.has(name) || target !== join(cache, digest.parse(basename(target)))) throw invalid()
    names.add(name)
    await requireDirectory(target)
    const stat = await lstat(join(target, 'SKILL.md'))
    if (!stat.isFile() || !stat.size || stat.nlink !== 1 || stat.mode & 0o222 ||
        (process.getuid && stat.uid !== process.getuid())) throw invalid()
  }
}

async function plan(paths: Paths, previous: Receipt | undefined, targets: Targets) {
  const known = new Map(previous?.links.map(link => [link.code, link]))
  const edits: Edit[] = []
  const links: Link[] = []
  const journal: Link[] = []
  for (const code of new Set([...known.keys(), ...targets.keys()])) {
    const path = join(paths.directory, slot(code))
    const before = await observed(path, paths.cache, known.get(code))
    const after = targets.get(code)
    if (before !== after) edits.push({ path, before, after })
    const link = { code, ...(after && { snapshot: basename(after) }) }
    if (after) links.push(link)
    if (before || after) journal.push(before && before !== after ? { ...link, previous: basename(before) } : link)
  }
  return { edits, links, journal }
}

async function inspect(root: string, directory: string, targets: Targets, create: boolean) {
  if (!isAbsolute(root) || !isAbsolute(directory)) throw invalid()
  const git = join(root, '.git')
  const state = join(git, 'agent-server-system')
  try {
    await requireDirectory(root)
    await requireDirectory(git)
    await ensure(state, create && targets.size > 0, true)
  } catch (error) {
    if (missing(error) && !targets.size) return rejectOrphans(directory)
    throw error
  }
  const cache = join(await realpath(git), 'agent-server-skills')
  const paths = { directory, cache, state, inventory: join(state, 'installed.json') }
  const previous = await readReceipt(paths)
  await rejectOrphans(directory, previous)
  if (!previous && !targets.size) return
  await validateTargets(cache, targets)
  const id = await identity(directory, create && !previous)
  if (previous && previous.directory !== id) throw invalid()
  const { links, edits, journal } = await plan(paths, previous, targets)
  const desired = { directory: id, pending: false, links }
  if (!edits.length && isDeepStrictEqual(previous, desired)) return
  return { paths, previous, desired, edits, journal: { directory: id, pending: true, links: journal } }
}

export async function systemLinksCurrent(root: string, directory: string, targets: Targets): Promise<boolean> {
  try { return !await inspect(root, directory, targets, false) }
  catch { return false }
}

// The caller serializes shared installations across projects. Publish both
// allowed generations first so a restart can reconcile every partial edit.
export async function syncSystemLinks(root: string, directory: string, targets: Targets, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  const work = await inspect(root, directory, targets, true)
  if (!work) return
  const { paths, previous, desired, journal, edits } = work
  const known = new Map(journal.links.map(link => [join(directory, slot(link.code)), link]))
  await publish(paths, previous, journal)
  for (const { path, before, after } of edits) {
    signal.throwIfAborted()
    if (await identity(directory) !== desired.directory || await observed(path, paths.cache, known.get(path)) !== before) {
      throw invalid()
    }
    if (before) await unlink(path)
    // Exclusive creation cannot overwrite a native entry even if the slot was just vacated.
    if (after) await symlink(after, path, 'dir')
  }
  signal.throwIfAborted()
  if (await identity(directory) !== desired.directory || (await plan(paths, journal, targets)).edits.length) throw invalid()
  await rejectOrphans(directory, desired)
  await publish(paths, journal, desired)
}
