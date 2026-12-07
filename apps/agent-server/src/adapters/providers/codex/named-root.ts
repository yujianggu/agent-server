import { lstat, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'

async function resolvedPath(path: string): Promise<string> {
  try {
    return await realpath(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || dirname(path) === path) throw error
    return join(await resolvedPath(dirname(path)), basename(path))
  }
}

function overlaps(a: string, b: string) {
  return a === b || a.startsWith(join(b, sep)) || b.startsWith(join(a, sep))
}

export async function validateExecutionStoragePaths(root: string, storagePaths: readonly string[]) {
  const [physical, storage] = await Promise.all([resolvedPath(root), Promise.all(storagePaths.map(resolvedPath))])
  if (storage.some(path => overlaps(path, physical))) {
    throw new Error('AGENT_EXECUTION_ROOT overlaps service storage')
  }
}

export async function validateNamedWorkspaceRoot(root: string, namedRoot: string, storagePaths: string[] = []) {
  if (!isAbsolute(namedRoot)) throw new Error('AGENT_NAMED_WORKSPACE_ROOT must be absolute')
  const requested = resolve(namedRoot)
  try {
    const entry = await lstat(requested)
    if (!entry.isDirectory() || (entry.mode & 0o777) !== 0o700 || (process.getuid && entry.uid !== process.getuid())) {
      throw new Error('AGENT_NAMED_WORKSPACE_ROOT must be a private, writable directory owned by the service')
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  const [physical, named, home, protectedPaths] = await Promise.all([
    resolvedPath(root), resolvedPath(requested), resolvedPath(homedir()),
    Promise.all([root + '.codex-state', ...storagePaths].map(resolvedPath)),
  ])
  if (named === dirname(named) || named === home ||
      (overlaps(physical, named) && named !== join(physical, 'by-name')) ||
      protectedPaths.some(path => overlaps(path, named))) {
    throw new Error('AGENT_NAMED_WORKSPACE_ROOT overlaps service storage or a reserved path')
  }
}
