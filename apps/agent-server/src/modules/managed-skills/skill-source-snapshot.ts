import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { chmod, copyFile, lstat, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { managedSkillFileBytes, managedSkillSourceBytes, repositorySkillMaxEntries } from '@agent-server/protocol'
import { readCheckoutBlobs, requireDirectory } from './installed-checkout.js'

const invalid = () => new Error('Invalid installed skill snapshot')
type Entry = { path: string; oid: string; mode: number }

function inventory(tree: ReadonlyMap<string, string>) {
  if (tree.size > 2 * repositorySkillMaxEntries) throw invalid()
  const directories: string[] = []
  const files: Entry[] = []
  for (const [path, value] of tree) {
    const name = value === 'tree' ? path.slice(0, -1) : path
    if (name.split('/').some(part => !part || part === '.' || part === '..' || part.toLowerCase() === '.git'
      || /[\\:\p{Cc}]/u.test(part))) throw invalid()
    if (value === 'tree') directories.push(name)
    else {
      const blob = /^(100644|100755) blob ([0-9a-f]{40})$/.exec(value)
      if (!blob) throw invalid()
      files.push({ path, oid: blob[2]!, mode: blob[1] === '100755' ? 0o500 : 0o400 })
    }
  }
  if (!files.length) throw invalid()
  return { directories, files }
}

async function fromObjects(root: string, directory: string, files: readonly Entry[], signal?: AbortSignal) {
  const batch = await readCheckoutBlobs(root, files.map(file => file.oid), signal)
  let offset = 0
  let remaining = managedSkillSourceBytes
  for (const { oid, path, mode } of files) {
    signal?.throwIfAborted()
    const start = batch.indexOf(10, offset) + 1
    const header = batch.toString('ascii', offset, start)
    const size = Number(header.split(' ')[2])
    const end = start + size
    if (!Number.isSafeInteger(size) || size < 0 || size > Math.min(remaining, managedSkillFileBytes)
      || header !== oid + ' blob ' + size + '\n' || batch[end] !== 10) throw invalid()
    await writeFile(join(directory, path), batch.subarray(start, end), { flag: 'wx', mode })
    offset = end + 1
    remaining -= size
  }
  if (offset !== batch.length) throw invalid()
}

async function exists(path: string) {
  try { await lstat(path); return true }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return false
  }
}

// Never write to an existing snapshot. The key binds the user/source/version path
// and every committed filename, mode and blob ID. Unrelated branch changes reuse it.
export async function skillSnapshot(root: string, path: string, tree: ReadonlyMap<string, string>,
  verify: (directory: string) => Promise<void>, signal?: AbortSignal) {
  const { directories, files } = inventory(tree)
  const cache = join(root, '.git', 'agent-server-skills')
  await mkdir(cache, { recursive: true, mode: 0o700 })
  await requireDirectory(cache, true)
  const key = createHash('sha256').update(JSON.stringify([path, [...tree]])).digest('hex')
  let target = join(cache, key)
  if (await exists(target)) {
    try {
      await verify(target)
      return target
    } catch {
      signal?.throwIfAborted()
      // Leave a damaged entry untouched. A single deterministic spare prevents
      // unbounded retries or copies while another project can still hold the old path.
      target = join(cache, createHash('sha256').update('repair:' + key).digest('hex'))
      if (await exists(target)) {
        await verify(target)
        return target
      }
    }
  }
  const stage = await mkdtemp(join(cache, '.stage-'))
  try {
    for (const name of directories) await mkdir(join(stage, name), { mode: 0o700 })
    const source = join(root, path)
    let clean = false
    try {
      let parent = root
      for (const segment of path.split('/')) {
        parent = join(parent, segment)
        await requireDirectory(parent)
      }
      await verify(source)
      clean = true
    } catch {
      // A missing, unsafe or dirty worktree is never repaired in place.
      signal?.throwIfAborted()
    }
    if (clean) {
      for (const file of files) {
        signal?.throwIfAborted()
        const output = join(stage, file.path)
        await copyFile(join(source, file.path), output, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL)
        await chmod(output, file.mode)
      }
    } else await fromObjects(root, stage, files, signal)
    await verify(stage)
    signal?.throwIfAborted()
    try { await rename(stage, target) }
    catch (error) {
      if (!['EEXIST', 'ENOTEMPTY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
      // A concurrent reader won publication. Independently verify its complete result.
      await verify(target)
    }
    return target
  } finally { await rm(stage, { recursive: true, force: true }) }
}
