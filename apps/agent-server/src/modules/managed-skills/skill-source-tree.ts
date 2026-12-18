import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { managedSkillFileBytes, managedSkillSourceBytes, repositorySkillMaxEntries } from '@agent-server/protocol'
import type { GitSkillFiles } from './git-repository.js'
import { readCheckoutGit, requireDirectory } from './installed-checkout.js'
import { skillSnapshot } from './skill-source-snapshot.js'
import { sourceHash } from './skill-source-digest.js'
import type { SkillReference } from './skill-change-plan.js'
import { validateManagedSkillSource, validateRepositorySkillEntry } from './validate-source.js'

const invalid = () => new Error('Invalid installed skill tree')

// Only a committed, unmodified tree may simply be behind the effective DB pin.
export class StaleSkillTree extends Error {
  constructor() { super('Installed skill tree differs from its pinned digest') }
}

async function readBlob(path: string, remaining: number, immutable: boolean) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await file.stat()
    if (!info.isFile() || info.nlink !== 1 || info.mode & (immutable ? 0o222 : 0o022) || info.size > Math.min(remaining, managedSkillFileBytes)
      || (process.getuid && info.uid !== process.getuid())) throw invalid()
    const bytes = await file.readFile()
    if (bytes.length !== info.size) throw invalid()
    return { bytes, executable: Boolean(info.mode & 0o100) }
  } finally { await file.close() }
}

// Compare actual bytes and mode, not Git's stat cache. Include hidden and
// untracked entries so nothing outside the committed version enters a turn.
export async function readTree(target: string, known: Map<string, string>, signal?: AbortSignal, immutable = false) {
  const files: GitSkillFiles['files'] = []
  const directories: string[] = []
  let remaining = managedSkillSourceBytes
  async function walk(prefix: string) {
    const directory = join(target, prefix)
    await requireDirectory(directory)
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      signal?.throwIfAborted()
      const path = prefix + entry.name
      if (files.length + directories.length >= 2 * repositorySkillMaxEntries) throw invalid()
      if (entry.isDirectory()) {
        if (!known.delete(path + '/')) throw invalid()
        directories.push(path)
        await walk(path + '/')
        continue
      }
      if (!entry.isFile() || !known.has(path)) throw invalid()
      const { bytes, executable } = await readBlob(join(target, path), remaining, immutable)
      remaining -= bytes.length
      const oid = createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex')
      if (known.get(path) !== (executable ? '100755' : '100644') + ' blob ' + oid) throw invalid()
      known.delete(path)
      files.push({ path, content: bytes.toString('base64'), executable })
    }
  }
  await walk('')
  if (known.size || !files.length) throw invalid()
  return { directories, files }
}

function validateSnapshot(source: GitSkillFiles, pin: SkillReference) {
  if (pin.source === 'repository') {
    if (validateRepositorySkillEntry(source) !== pin.skillCode || !pin.contentHash) throw invalid()
    if (sourceHash(source) === pin.contentHash) return
    // The installation projection can materialize empty upstream directories with a placeholder.
    const files = source.files.filter(file => file.content || !file.path.endsWith('/.gitkeep') || file.executable)
    if (sourceHash({ ...source, files }) !== pin.contentHash) throw new StaleSkillTree()
  } else {
    validateManagedSkillSource(pin.skillCode, source)
    // Older installations lack a source pin and retain the committed-tree check.
    if (pin.contentHash !== undefined && sourceHash(source) !== pin.contentHash) throw new StaleSkillTree()
  }
}

type Selected = { path: string; reference: SkillReference }

export function parseTrees(list: string, entries: readonly Pick<Selected, 'path'>[]) {
  const known = new Map(entries.map(({ path }) => [path, new Map<string, string>()]))
  for (const line of list.split('\0')) {
    if (!line) continue
    const tab = line.indexOf('\t')
    const name = line.slice(tab + 1)
    // Both user and system installs have four path segments, including legacy system paths.
    const target = name.split('/', 4).join('/')
    const tree = known.get(target)
    if (!tree || tab < 0 || name.length <= target.length + 1) throw invalid()
    const path = name.slice(target.length + 1)
    tree.set(path, line.slice(0, tab))
    for (let i = path.indexOf('/'); i >= 0; i = path.indexOf('/', i + 1)) tree.set(path.slice(0, i + 1), 'tree')
  }
  return known
}

export type SkillSourceFailure = 'SKILL_SOURCE_INVALID' | 'SKILL_SOURCE_UNAVAILABLE'
type Available = { targets: Map<string, string>; failures: Map<string, SkillSourceFailure> }

async function verifyBatch(root: string, commit: string, entries: readonly Selected[],
  signal?: AbortSignal, available?: Available): Promise<void> {
  signal?.throwIfAborted()
  let known: ReturnType<typeof parseTrees>
  try {
    const list = await readCheckoutGit(root, ['ls-tree', '-r', '-z', commit, '--', ...entries.map(entry => entry.path)], signal)
    known = parseTrees(list, entries)
  } catch (error) {
    signal?.throwIfAborted()
    const oversized = (error as NodeJS.ErrnoException).code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
    if (entries.length > 1 && (oversized || (available && !(error as NodeJS.ErrnoException).code))) {
      const middle = Math.floor(entries.length / 2)
      await verifyBatch(root, commit, entries.slice(0, middle), signal, available)
      return verifyBatch(root, commit, entries.slice(middle), signal, available)
    }
    if (!available) throw error
    for (const { reference } of entries) available.failures.set(reference.skillCode, 'SKILL_SOURCE_UNAVAILABLE')
    return
  }
  for (const { path, reference } of entries) {
    signal?.throwIfAborted()
    const tree = known.get(path)!
    const verify = async (directory: string) => {
      const snapshot = await readTree(directory, new Map(tree), signal, directory !== join(root, path))
      validateSnapshot(snapshot, reference)
    }
    if (!available) await verify(join(root, path))
    else if (!tree.size) available.failures.set(reference.skillCode, 'SKILL_SOURCE_UNAVAILABLE')
    else {
      try {
        const target = await skillSnapshot(root, path, tree, verify, signal)
        available.targets.set(reference.skillCode, target)
      } catch (error) {
        signal?.throwIfAborted()
        const code = (error as NodeJS.ErrnoException).code
        const unavailable = typeof code === 'number' || code === 'ENOSPC' || code === 'EROFS'
        available.failures.set(reference.skillCode, unavailable ? 'SKILL_SOURCE_UNAVAILABLE' : 'SKILL_SOURCE_INVALID')
      }
    }
  }
}

// Bound argv by the number of validated installation paths. Each ls-tree result
// is capped at 1 MiB. Recovery reads at most one skill's blobs per batch.
export async function verifySkillTrees(root: string, commit: string, entries: readonly Selected[], signal?: AbortSignal,
  available?: Available) {
  for (let i = 0; i < entries.length; i += 64) await verifyBatch(root, commit, entries.slice(i, i + 64), signal, available)
}
