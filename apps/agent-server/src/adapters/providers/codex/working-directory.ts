import { lstat, mkdir, mkdtemp, readlink, realpath, rename, rm, symlink } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { validateNamedWorkspaceRoot } from './named-root.js'
import { idSchema } from '@agent-server/protocol'
import { ProviderFailure, type ExecutionScope } from '../../../modules/turns/ports/turn-provider.js'

interface WorkingDirectory {
  cwd: string
  canonical: string
}

const unavailable = () => new ProviderFailure('PROVIDER_UNAVAILABLE')
const errorCode = (error: unknown) => (error as NodeJS.ErrnoException).code

async function checkDirectory(path: string, forbiddenMode: number) {
  const info = await lstat(path)
  if (!info.isDirectory() || (info.mode & forbiddenMode) !== 0 ||
      (process.getuid && info.uid !== process.getuid())) throw unavailable()
}

async function privateDirectory(path: string, existingOnly = false) {
  if (!existingOnly) {
    try {
      await mkdir(path, { mode: 0o700 })
    } catch (error) {
      if (errorCode(error) !== 'EEXIST') throw error
    }
  }
  await checkDirectory(path, 0o077)
}

function scopeSegments(scope: ExecutionScope) {
  const workspace = idSchema.parse(scope.workspaceId)
  const user = idSchema.parse(scope.userId)
  const project = scope.projectId === null ? ['personal'] : ['projects', idSchema.parse(scope.projectId)]
  return [workspace, 'users', user, ...project]
}

async function physicalDirectory(root: string, segments: string[], existingOnly = false) {
  await checkDirectory(root, 0o022)
  let directory = await realpath(root)
  for (const segment of segments) {
    directory = join(directory, segment)
    await privateDirectory(directory, existingOnly)
  }
  return directory
}

function label(name: string | null, fallback: string) {
  // Preserve display punctuation and internal spaces. Exclude separators, controls,
  // and names reserved by the private ownership markers and staging directories.
  const clean = (name ?? '').normalize('NFC').replace(/[\/\\:\p{Cc}\p{Cf}]/gu, '_').trim()
  if (!clean || clean === '.' || clean === '..') return fallback
  const visible = /^\.(?:id-|user-|new-)/iu.test(clean) ? '_' + clean : clean
  let bytes = 0
  let value = ''
  for (const char of visible) {
    bytes += Buffer.byteLength(char)
    if (bytes > 240) break
    value += char
  }
  return value
}

async function ownsNamedDirectory(path: string, marker: string) {
  await checkDirectory(path, 0o077)
  try {
    await checkDirectory(join(path, marker), 0o077)
    return true
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error
    return false
  }
}

// Publish an already-marked directory atomically. A user with the same display
// name keeps the UUID working path and cannot acquire the first user's entry.
async function claimParent(parent: string, name: string, userId: string) {
  const path = join(parent, name)
  const marker = '.user-' + userId
  try {
    return await ownsNamedDirectory(path, marker) ? path : undefined
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error
  }
  const staging = await mkdtemp(join(parent, '.new-'))
  try {
    await mkdir(join(staging, marker), { mode: 0o700 })
    try {
      await rename(staging, path)
      return path
    } catch (error) {
      if (!['EEXIST', 'ENOTEMPTY'].includes(errorCode(error) ?? '')) throw error
    }
    return await ownsNamedDirectory(path, marker) ? path : undefined
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}

async function linkTarget(path: string) {
  const info = await lstat(path)
  if (!info.isSymbolicLink() || (process.getuid && info.uid !== process.getuid())) throw unavailable()
  return readlink(path)
}

async function namedProject(parent: string, scope: ExecutionScope, canonical: string) {
  const name = scope.projectId === null ? '个人目录' : label(scope.names?.project ?? null, '项目')
  const path = join(parent, name)
  const target = relative(parent, canonical)
  try {
    await symlink(target, path, 'dir')
    return path
  } catch (error) {
    if (errorCode(error) !== 'EEXIST') throw error
  }
  // Leave another project's entry in place when names coincide.
  return await linkTarget(path) === target ? path : canonical
}

// Keep historical name roots outside all workspace mounts. The registry contains
// only hashes of previously configured absolute paths and is private to the service.
function registrationPath(root: string, namedRoot: string) {
  return join(root, '.named-roots', createHash('sha256').update(namedRoot).digest('hex'))
}

async function namesRoot(root: string, namedRoot?: string) {
  const physical = await realpath(root)
  const original = join(physical, 'by-name')
  if (!namedRoot) {
    await privateDirectory(original)
    return original
  }
  await validateNamedWorkspaceRoot(root, namedRoot)
  await mkdir(namedRoot, { recursive: true, mode: 0o700 })
  await checkDirectory(namedRoot, 0o077)
  const base = await realpath(namedRoot)
  if (base !== original) {
    const registration = registrationPath(physical, base)
    await privateDirectory(dirname(registration))
    await privateDirectory(registration)
  }
  return base
}

async function prepareNamed(root: string, scope: ExecutionScope, existingOnly: boolean, namedRoot?: string): Promise<WorkingDirectory> {
  const canonical = await physicalDirectory(root, scopeSegments(scope), existingOnly)
  if (!scope.names) return { cwd: canonical, canonical }
  const base = await namesRoot(root, namedRoot)
  const name = label(scope.names.user, '用户')
  const outer = await claimParent(base, name, scope.userId)
  const inner = outer && await claimParent(outer, name, scope.userId)
  return { cwd: inner ? await namedProject(inner, scope, canonical) : canonical, canonical }
}

export async function prepareNamedWorkingDirectory(root: string, scope: ExecutionScope, namedRoot?: string) {
  try { return await prepareNamed(root, scope, false, namedRoot) } catch { throw unavailable() }
}

export async function prepareExistingNamedWorkingDirectory(root: string, scope: ExecutionScope, namedRoot?: string) {
  try { return await prepareNamed(root, scope, true, namedRoot) } catch (error) {
    if (errorCode(error) === 'ENOENT') return undefined
    throw unavailable()
  }
}

export async function prepareWorkingDirectory(root: string, scope: ExecutionScope, namedRoot?: string) {
  return (await prepareNamedWorkingDirectory(root, scope, namedRoot)).canonical
}

export async function prepareConversationState(root: string, scope: ExecutionScope, conversationId: string) {
  try {
    return await physicalDirectory(root, [...scopeSegments(scope), 'conversations', idSchema.parse(conversationId)])
  } catch { throw unavailable() }
}

async function matchesAlias(base: string, scope: ExecutionScope, savedCwd: string, canonical: string) {
  const parts = relative(base, savedCwd).split(sep)
  if (parts.length !== 3 || parts.some(part => !part || part === '.' || part === '..') || join(base, ...parts) !== savedCwd) return false
  const [outerName, innerName, leaf] = parts as [string, string, string]
  const outer = join(base, outerName)
  const inner = join(outer, innerName)
  await checkDirectory(base, 0o077)
  const userMarker = '.user-' + scope.userId
  if (outerName === innerName && await ownsNamedDirectory(outer, userMarker) && await ownsNamedDirectory(inner, userMarker)) {
    return await linkTarget(savedCwd) === relative(inner, canonical)
  }
  // Earlier releases indexed aliases by workspace/user and a project ID suffix.
  if (scope.projectId === null ? leaf !== '个人目录' : ![scope.projectId.slice(0, 8), scope.projectId].some(id => leaf.endsWith('--' + id))) return false
  if (!await ownsNamedDirectory(outer, '.id-' + scope.workspaceId) || !await ownsNamedDirectory(inner, '.id-' + scope.userId)) return false
  return await linkTarget(savedCwd) === relative(inner, canonical)
}

export async function matchesWorkingDirectory(root: string, scope: ExecutionScope, savedCwd: string, directory: WorkingDirectory, namedRoot?: string) {
  if (savedCwd === directory.canonical) return true
  try {
    if (!isAbsolute(savedCwd)) return false
    const physical = await realpath(root)
    const base = dirname(dirname(dirname(savedCwd)))
    if (base !== join(physical, 'by-name') && (!namedRoot || base !== await realpath(namedRoot))) {
      const registration = registrationPath(physical, base)
      await checkDirectory(dirname(registration), 0o077)
      await checkDirectory(registration, 0o077)
      if (await realpath(base) !== base) return false
    }
    return await matchesAlias(base, scope, savedCwd, directory.canonical)
  } catch { return false }
}
