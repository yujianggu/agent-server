import { execFile } from 'node:child_process'
import { lstat, mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import type { MarketKind } from '@agent-server/protocol'
import { overlaps, resolvedPath } from '../../adapters/providers/codex/named-root.js'
import { ServiceError } from '../../service-error.js'
import { gitEnvironment } from '../managed-skills/git-auth.js'
import { GitSkillUnavailable, ManagedSkillGit } from '../managed-skills/git-repository.js'

const execute = promisify(execFile)
const git = (...args: string[]) => execute('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
  env: gitEnvironment(), cwd: '/', timeout: 10_000, maxBuffer: 8192,
})

export async function validatePublicMarketRoot(root: string, protectedPaths: string[]) {
  const physical = await resolvedPath(root)
  const reserved = await Promise.all(protectedPaths.map(resolvedPath))
  if (reserved.some(path => overlaps(physical, path))) {
    throw new Error('Public market storage overlaps a reserved path')
  }
}

async function privateDirectory(path: string) {
  const stat = await lstat(path)
  if (!stat.isDirectory() || (stat.mode & 0o077) !== 0 || (process.getuid && stat.uid !== process.getuid())) {
    throw new GitSkillUnavailable()
  }
}

// Publish only complete bare repositories. Other workers may initialize the same path concurrently.
async function initialize(root: string, remote: string) {
  const stage = await mkdtemp(join(root, '.init-'))
  try {
    await git('init', '--bare', '--quiet', '--template=', '--object-format=sha1', stage)
    await rename(stage, remote).catch(error => {
      if (error.code !== 'ENOTEMPTY' && error.code !== 'EEXIST') throw error
    })
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}

async function open(root: string, remote: string) {
  if (!isAbsolute(root)) throw new GitSkillUnavailable()
  await mkdir(root, { recursive: true, mode: 0o700 })
  await privateDirectory(root)
  try { await privateDirectory(remote) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    await initialize(root, remote)
    await privateDirectory(remote)
  }
  const { stdout } = await git('--git-dir=' + remote, 'rev-parse', '--is-bare-repository')
  if (stdout.trim() !== 'true') throw new GitSkillUnavailable()
}

/** Paths are fixed by the server. No user-controlled source URL or Git credential enters this repository. */
export function publicGit(root: string, kind: MarketKind, workspaceRoot: string) {
  const remote = join(root, kind === 'plugin' ? 'plugins.git' : 'skills.git')
  const prepare = async () => {
    try { await open(root, remote) }
    catch { throw new ServiceError('MARKET_STORAGE_UNAVAILABLE', 503) }
  }
  const ready = async () => {
    await prepare()
    return new ManagedSkillGit({ remote, workspaceRoot })
  }
  // Installation work is planned under a DB lock. Even local Git init and
  // rev-parse must wait until the actual read/write runs outside SQL.
  return Object.assign(ready, { forInstall: async () => new ManagedSkillGit({ remote, workspaceRoot }, prepare) })
}
