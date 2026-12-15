import { constants } from 'node:fs'
import { access, lstat, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, resolve, sep } from 'node:path'
import { overlaps, resolvedPath } from './adapters/providers/codex/named-root.js'
import { ServiceError } from './service-error.js'

const codes = ['skill_repo_dir', 'plugin_repo_dir'] as const
export const projectRootCode = 'project-root-dir'
type RepoCode = typeof codes[number]
type DirectoryCode = RepoCode | typeof projectRootCode
type Options = { dataDir: string; protectedPaths: readonly string[] }
type Reason = 'missing' | 'absolute' | 'unavailable' | 'overlap'
function invalid(code: DirectoryCode, reason: Reason) {
  return new ServiceError('WORK_DIRECTORY_INVALID', 400, undefined, { workDirectory: { code, reason } })
}

async function writableDirectoryOrParent(path: string): Promise<void> {
  try {
    await lstat(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || path === dirname(path)) throw error
    return writableDirectoryOrParent(dirname(path))
  }
  const entry = await stat(path)
  if (!entry.isDirectory() || (entry.mode & 0o222) === 0) throw new Error('Unwritable directory')
  await access(path, constants.R_OK | constants.W_OK | constants.X_OK)
}

function absoluteDirectory(code: DirectoryCode, path: string) {
  const components = path.split(sep === '\\' ? /[\\/]/ : '/')
  if (!isAbsolute(path) || /[\x00-\x1f\x7f]/.test(path) || components.includes('..')) throw invalid(code, 'absolute')
  return resolve(path)
}

export function projectRootPath(path?: string) {
  if (!path) throw invalid(projectRootCode, 'missing')
  if (path.includes('"')) throw invalid(projectRootCode, 'absolute')
  return absoluteDirectory(projectRootCode, path)
}

async function checkServiceDirectory(code: DirectoryCode, path: string) {
  try {
    const entry = await lstat(path)
    if (!entry.isDirectory() || (entry.mode & 0o022) !== 0 ||
      (process.getuid && entry.uid !== process.getuid())) throw invalid(code, 'unavailable')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  await writableDirectoryOrParent(path)
}

async function validateDirectory(code: DirectoryCode, path: string, forbidden: readonly string[]) {
  try {
    const [physical, home, storage] = await Promise.all([
      resolvedPath(path), resolvedPath(homedir()), Promise.all(forbidden.map(resolvedPath)),
    ])
    if (/["\x00-\x1f\x7f]/.test(physical)) throw invalid(code, 'unavailable')
    if (physical === dirname(physical) || physical === home || storage.some(other => overlaps(other, physical))) {
      throw invalid(code, 'overlap')
    }
    await checkServiceDirectory(code, path)
  } catch (error) {
    if (error instanceof ServiceError) throw error
    throw invalid(code, 'unavailable')
  }
}

export async function validateProjectRoot(root: string, forbidden: readonly string[]) {
  for (const path of [root, root + '.codex-state']) {
    await validateDirectory(projectRootCode, path, forbidden)
  }
}

export async function createWorkDirectoryRuntime(options: Options, configured: Record<string, string>) {
  const effectivePaths = Object.freeze({
    skill_repo_dir: absoluteDirectory('skill_repo_dir', configured.skill_repo_dir ?? options.dataDir + '.skills'),
    plugin_repo_dir: absoluteDirectory('plugin_repo_dir', configured.plugin_repo_dir ?? options.dataDir + '.plugins'),
  })
  for (const code of codes) {
    const other = code === 'skill_repo_dir' ? 'plugin_repo_dir' : 'skill_repo_dir'
    await validateDirectory(code, effectivePaths[code], [...options.protectedPaths, effectivePaths[other]])
  }
  return { effectivePaths }
}
