import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { access, lstat, open, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { overlaps, resolvedPath } from './adapters/providers/codex/named-root.js'
import { managedGitCacheDirectory, managedGitCacheName } from './modules/managed-skills/git-repository.js'
import { ServiceError } from './service-error.js'

const run = promisify(execFile)
const codes = ['skill_repo_dir', 'plugin_repo_dir'] as const
export const projectRootCode = 'project-root-dir'
type RepoCode = typeof codes[number]
type DirectoryCode = RepoCode | typeof projectRootCode
type Paths = Readonly<Record<string, string>>
type Options = {
  dataDir: string
  skillRemote?: string
  pluginRemote?: string
  allowLocalGit: boolean
  protectedPaths: string[]
}
type Reason = 'missing' | 'absolute' | 'unavailable' | 'overlap' | 'local_remote'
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

function localRemote(remote?: string) {
  if (remote && /^file:/i.test(remote)) return fileURLToPath(remote)
  if (remote && isAbsolute(remote)) return remote
}

async function bareRefs(storage: string, verifyObjects = false) {
  const gitDir = join(storage, 'remote.git')
  const args = ['--no-pager', '--no-replace-objects', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '--git-dir=' + gitDir]
  const options = { env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' }, timeout: 5000, maxBuffer: 4 * 1024 * 1024 }
  const bare = await run('git', [...args, 'rev-parse', '--is-bare-repository'], options)
  if (bare.stdout.trim() !== 'true') throw new Error('Expected a bare repository')
  if (verifyObjects) {
    await run('git', [...args, 'fsck', '--connectivity-only', '--no-reflogs', '--no-dangling'], { ...options, timeout: 20_000 })
  }
  return (await run('git', [...args, 'for-each-ref', '--sort=refname', '--format=%(refname) %(objectname)'], options)).stdout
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

async function checkProjectDirectory(path: string) {
  try {
    const entry = await lstat(path)
    if (!entry.isDirectory() || (entry.mode & 0o022) !== 0 ||
      (process.getuid && entry.uid !== process.getuid())) throw invalid(projectRootCode, 'unavailable')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  await writableDirectoryOrParent(path)
}

export async function validateProjectRoot(root: string, forbidden: readonly string[]) {
  try {
    const [storage, home] = await Promise.all([Promise.all(forbidden.map(resolvedPath)), resolvedPath(homedir())])
    for (const path of [root, root + '.codex-state']) {
      const physical = await resolvedPath(path)
      if (/["\x00-\x1f\x7f]/.test(physical)) throw invalid(projectRootCode, 'unavailable')
      if (physical === dirname(physical) || physical === home || storage.some(other => overlaps(other, physical))) {
        throw invalid(projectRootCode, 'overlap')
      }
      await checkProjectDirectory(path)
    }
  } catch (error) {
    if (error instanceof ServiceError) throw error
    throw invalid(projectRootCode, 'unavailable')
  }
}

async function validateStoragePath(code: RepoCode, path: string, forbidden: readonly string[], remote?: string) {
  try {
    const physical = await resolvedPath(path)
    const protectedPaths = await Promise.all(forbidden.map(resolvedPath))
    if (physical === dirname(physical) || physical === await resolvedPath(homedir())
      || protectedPaths.some(other => overlaps(other, physical))) throw invalid(code, 'overlap')
    // Git writes below cache; a link in a previously prepared directory must not redirect its root.
    const cache = await resolvedPath(join(path, managedGitCacheDirectory))
    const cacheName = managedGitCacheName(remote || join(path, 'remote.git'))
    if (cache !== join(physical, managedGitCacheDirectory) || await resolvedPath(join(cache, cacheName)) !== join(cache, cacheName)) {
      throw invalid(code, 'overlap')
    }
    const local = localRemote(remote)
    if (local) {
      const source = await resolvedPath(local)
      if (source === physical || overlaps(source, cache) || physical.startsWith(source + sep)) throw invalid(code, 'overlap')
    } else if (!remote && await resolvedPath(join(path, 'remote.git')) !== join(physical, 'remote.git')) {
      throw invalid(code, 'overlap')
    }
    await writableDirectoryOrParent(path)
    await writableDirectoryOrParent(join(cache, cacheName))
  } catch (error) {
    if (error instanceof ServiceError) throw error
    throw invalid(code, 'unavailable')
  }
}

// The previous live local remote must survive a restart independently of pending database edits.
async function previousLocalRoots(marker: string) {
  const result: Record<string, string> = {}
  try {
    const file = await open(marker, constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      const entry = await file.stat()
      if (!entry.isFile() || entry.size > 32 * 1024) throw new Error('Invalid work directory state')
      const parsed: unknown = JSON.parse(await file.readFile('utf8'))
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid work directory state')
      for (const [code, path] of Object.entries(parsed)) {
        if (!codes.some(item => item === code) || typeof path !== 'string' || !isAbsolute(path)) throw new Error('Invalid work directory state')
        result[code] = path
      }
    } finally { await file.close() }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  return result
}

async function saveLocalRoots(marker: string, roots: Paths) {
  const temporary = marker + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temporary, JSON.stringify(roots), { mode: 0o600, flag: 'wx' })
    await rename(temporary, marker)
  } finally { await rm(temporary, { force: true }) }
}

export async function createWorkDirectoryRuntime(options: Options, configured: Record<string, string>) {
  const defaults = { skill_repo_dir: options.dataDir + '.skills', plugin_repo_dir: options.dataDir + '.plugins' }
  const active = Object.freeze({
    skill_repo_dir: absoluteDirectory('skill_repo_dir', configured.skill_repo_dir ?? defaults.skill_repo_dir),
    plugin_repo_dir: absoluteDirectory('plugin_repo_dir', configured.plugin_repo_dir ?? defaults.plugin_repo_dir),
  })
  const remotes = { skill_repo_dir: options.skillRemote?.trim(), plugin_repo_dir: options.pluginRemote?.trim() }
  const marker = options.dataDir + '.work-directories.json'
  const implicit = codes.filter(code => options.allowLocalGit && !remotes[code])
  const previous = implicit.length ? await previousLocalRoots(marker).catch(() => { throw invalid(implicit[0]!, 'local_remote') }) : {}

  for (const code of codes) {
    const path = active[code]
    const local = implicit.includes(code)
    const source = previous[code] ?? defaults[code]
    const switching = local && source !== path
    // A fresh default location can bootstrap its implicit remote on first use.
    if (!Object.hasOwn(configured, code) && !(local && previous[code])) continue
    const other = code === 'skill_repo_dir' ? 'plugin_repo_dir' : 'skill_repo_dir'
    const forbidden = [marker, ...options.protectedPaths, active[other]]
    if (previous[other]) forbidden.push(previous[other])
    const otherRemote = localRemote(remotes[other])
    if (otherRemote) forbidden.push(otherRemote)
    await validateStoragePath(code, path, forbidden, remotes[code])
    if (!local) continue
    try {
      if (switching) {
        const [targetRefs, sourceRefs] = await Promise.all([bareRefs(path, true), bareRefs(source)])
        if (sourceRefs !== targetRefs) throw new Error('Repository references differ')
      } else if (previous[code]) await bareRefs(path)
    } catch { throw invalid(code, 'local_remote') }
  }

  return { effectivePaths: active,
    async markStarted() {
      if (implicit.some(code => active[code] !== previous[code])) {
        const roots = { ...previous, ...Object.fromEntries(implicit.map(code => [code, active[code]])) }
        await saveLocalRoots(marker, roots).catch(() => { throw invalid(implicit[0]!, 'unavailable') })
      }
    },
  }
}
