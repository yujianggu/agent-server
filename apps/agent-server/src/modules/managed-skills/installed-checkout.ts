import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { managedSkillSourceBytes, type MarketKind } from '@agent-server/protocol'
import { installedBranch, installedPluginBranch } from './draft-branch.js'
import { gitEnvironment, type GitAuthentication } from './git-auth.js'

const pending = new Map<string, Promise<void>>()

const gitFlags = [
  '-c', 'core.hooksPath=/dev/null', '-c', 'credential.helper=', '-c', 'http.followRedirects=false',
  '-c', 'protocol.allow=never', '-c', 'protocol.file.allow=never', '-c', 'protocol.https.allow=always',
  '-c', 'gc.auto=0', '-c', 'maintenance.auto=false',
]

// Do not let a damaged nested checkout discover its parent's .git directory.
const checkoutArgs = (root: string) => ['-C', root, '--git-dir=.git', '--work-tree=.']

async function git(args: string[], auth?: GitAuthentication, signal?: AbortSignal) {
  const { stdout } = await promisify(execFile)('git', [...gitFlags, ...args],
    { cwd: '/', env: gitEnvironment(auth), signal, timeout: 120_000, maxBuffer: 1024 * 1024 })
  return stdout.trim()
}

export async function requireDirectory(path: string, privateRoot = false) {
  const info = await lstat(path)
  if (!info.isDirectory() || (info.mode & (privateRoot ? 0o077 : 0o022)) || (process.getuid && info.uid !== process.getuid())) {
    throw new Error('Unsafe checkout directory')
  }
}

const marker = '.git/agent-server-checkout'

async function configDigest(root: string) {
  const path = join(root, '.git/config')
  if (!(await lstat(path)).isFile()) throw new Error('Invalid checkout configuration')
  return createHash('sha256').update(await readFile(path)).digest('hex')
}

// A managed checkout is a standalone clone. Worktree redirects, shared
// object stores and symlinked refs can make Git read or update another repo
// even when the stamped .git/config itself has not changed.
const gitDirectories = new Set(['objects', 'objects/info', 'objects/pack', 'refs', 'refs/heads',
  'refs/heads/installed', 'refs/remotes', 'refs/remotes/origin', 'refs/remotes/origin/installed'])
const redirects = new Set(['commondir', 'gitdir', 'objects/info/alternates', 'objects/info/http-alternates'])
async function checkGitLayout(git: string, prefix = '') {
  const directory = join(git, prefix)
  await requireDirectory(directory)
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = prefix + entry.name
    if (entry.isSymbolicLink() || redirects.has(path)) throw new Error('Redirected checkout')
    if (gitDirectories.has(path)) await checkGitLayout(git, path + '/')
  }
}

export async function requireManagedCheckout(root: string) {
  await checkGitLayout(join(root, '.git'))
  const stamp = join(root, marker)
  if (!(await lstat(stamp)).isFile() || await readFile(stamp, 'utf8') !== await configDigest(root)) {
    throw new Error('Unmanaged checkout or changed configuration')
  }
}

// An existing empty directory or dangling link still belongs to its creator.
async function checkoutExists(root: string) {
  try {
    await lstat(root)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

// Publish only a complete clone. Never recursively remove the configured destination.
async function clone(root: string, branch: string, auth: GitAuthentication, signal?: AbortSignal) {
  await mkdir(dirname(root), { recursive: true, mode: 0o700 })
  const stage = await mkdtemp(join(dirname(root), '.installed-'))
  try {
    await git(['clone', '--quiet', '--template=', '--single-branch', '--branch', branch,
      '--no-tags', '--no-local', '--no-recurse-submodules', '--', auth.remote, stage], auth, signal)
    if (await git([...checkoutArgs(stage), 'symbolic-ref', 'HEAD']) !== 'refs/heads/' + branch) throw new Error('Unexpected branch')
    await writeFile(join(stage, marker), await configDigest(stage), { mode: 0o600, flag: 'wx' })
    await requireDirectory(stage, true)
    if (await checkoutExists(root)) throw new Error('Checkout destination appeared during clone')
    signal?.throwIfAborted()
    await rename(stage, root)
  } catch (error) {
    await rm(stage, { recursive: true, force: true })
    throw error
  }
}

async function refresh(root: string, branch: string, auth: GitAuthentication, signal?: AbortSignal) {
  signal?.throwIfAborted()
  if (!await checkoutExists(root)) return clone(root, branch, auth, signal)
  await requireDirectory(root, true)
  await requireManagedCheckout(root)
  const local = (...args: string[]) => git([...checkoutArgs(root), ...args])
  if (await local('config', '--local', '--get', 'remote.origin.url') !== auth.remote ||
      await local('symbolic-ref', 'HEAD') !== 'refs/heads/' + branch ||
      await local('status', '--porcelain', '--ignored', '--untracked-files=normal')) {
    throw new Error('Checkout changed locally')
  }
  const ref = 'refs/remotes/origin/' + branch
  await git([...checkoutArgs(root), 'fetch', '--quiet', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head',
    auth.remote, 'refs/heads/' + branch + ':' + ref], auth, signal)
  const target = await local('rev-parse', '--verify', ref + '^{commit}')
  if (target === await local('rev-parse', 'HEAD')) return
  await local('merge-base', '--is-ancestor', 'HEAD', target)
  await local('merge', '--quiet', '--ff-only', '--no-edit', target)
}

type ReaderGroup = { count: number; done: Promise<void>; finish: () => void }
const readers = new Map<string, ReaderGroup>()

function newReaders(): ReaderGroup {
  let finish!: () => void
  const done = new Promise<void>(resolve => { finish = resolve })
  return { count: 0, done, finish }
}

async function waitForCheckout(work: Promise<void>, signal?: AbortSignal) {
  if (!signal) return work
  signal.throwIfAborted()
  let cancelled!: () => void
  const stopped = new Promise<never>((_, reject) => { cancelled = () => reject(signal.reason) })
  signal.addEventListener('abort', cancelled, { once: true })
  try { await Promise.race([work, stopped]) }
  finally { signal.removeEventListener('abort', cancelled) }
}

// A queued refresh waits for current checkout reads. Chat preparation releases
// its lease after publishing immutable files, before the model begins its turn.
export async function checkoutReadLease(root: string, signal?: AbortSignal) {
  const key = resolve(root)
  while (pending.has(key)) await waitForCheckout(pending.get(key)!, signal)
  signal?.throwIfAborted()
  const group = readers.get(key) ?? newReaders()
  readers.set(key, group)
  group.count++
  let released = false
  return () => {
    if (released) return
    released = true
    if (--group.count === 0) {
      readers.delete(key)
      group.finish()
    }
  }
}

export function readCheckoutGit(root: string, args: string[], signal?: AbortSignal) {
  return git([...checkoutArgs(root), '--literal-pathspecs', ...args], undefined, signal)
}

// Recovery reads raw objects from the same checkout. No filters, worktree writes or path arguments.
export async function readCheckoutBlobs(root: string, oids: readonly string[], signal?: AbortSignal) {
  if (!oids.length || oids.some(oid => !/^[a-f0-9]{40}$/.test(oid))) throw new Error('Invalid checkout blob')
  const result = promisify(execFile)('git', [...gitFlags, ...checkoutArgs(root), 'cat-file', '--batch'], {
    cwd: '/', env: gitEnvironment(), signal, encoding: 'buffer', timeout: 120_000,
    maxBuffer: managedSkillSourceBytes + oids.length * 80,
  })
  // A failure before Git consumes stdin is reported by the process as well.
  result.child.stdin?.on('error', () => result.child.kill()).end(oids.join('\n') + '\n')
  return (await result).stdout
}

export async function refreshInstalledCheckout(root: string, kind: MarketKind, auth: GitAuthentication, signal?: AbortSignal) {
  const branch = kind === 'skill' ? installedBranch : installedPluginBranch
  const key = resolve(root)
  const previous = pending.get(key) ?? readers.get(key)?.done ?? Promise.resolve()
  const work = previous.then(() => refresh(root, branch, auth, signal))
  // An aborted caller can return immediately while the queue preserves order
  // until the preceding readers and any in-progress Git command have settled.
  const cleanup = () => { if (pending.get(key) === tail) pending.delete(key) }
  const tail = work.then(cleanup, cleanup)
  pending.set(key, tail)
  await waitForCheckout(work, signal)
}
