import { execFile } from 'node:child_process'
import { access, mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import type { Database } from '../../adapters/persistence/database.js'
import type { Actor } from '../conversations/ports/conversation-repository.js'
import { ManagedSkillGit, managedGitCacheDirectory } from './git-repository.js'
import { SkillInstallSync } from './install-sync.js'
import { ManagedSkillRepository } from './repository.js'

const runCommand = promisify(execFile)

export function managedPackageStorage(dataDir: string, kind: 'skills' | 'plugins', configuredRemote: string | undefined, allowLocal: boolean,
  storageDirectory = dataDir + '.' + kind) {
  const remote = configuredRemote?.trim() || (allowLocal ? join(storageDirectory, 'remote.git') : undefined)
  if (!remote) return undefined
  const localRemote = isAbsolute(remote) ? remote : /^file:/i.test(remote) ? fileURLToPath(remote) : undefined
  return {
    storageDirectory, remote, initializeRemote: !configuredRemote?.trim() && storageDirectory === dataDir + '.' + kind,
    protectedPaths: localRemote ? [storageDirectory, localRemote] : [storageDirectory],
  }
}

async function initializeLocalRemote(storageDirectory: string, remote: string) {
  try {
    await access(join(remote, 'HEAD'))
    return
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  const temporary = await mkdtemp(join(storageDirectory, 'init-'))
  try {
    await runCommand('git', ['init', '--bare', '--template=', '--object-format=sha1', '--quiet', temporary], {
      env: { PATH: process.env.PATH, LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' }, timeout: 20_000,
    })
    try {
      await rename(temporary, remote)
    } catch (error) {
      if (!['ENOTEMPTY', 'EEXIST'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
      await access(join(remote, 'HEAD'))
    }
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
}

export async function openManagedGit(storage: ReturnType<typeof managedPackageStorage>) {
  if (!storage) return undefined
  await mkdir(storage.storageDirectory, { recursive: true, mode: 0o700 })
  if (storage.initializeRemote) await initializeLocalRemote(storage.storageDirectory, storage.remote)
  const git = new ManagedSkillGit({ remote: storage.remote,
    cacheDirectory: join(storage.storageDirectory, managedGitCacheDirectory), consolidateDrafts: true })
  void git.prepareSharedDraft().catch(() => {
    console.error('Shared draft branch migration is incomplete. Accessing a draft will retry the migration.')
  })
  return git
}

export async function createManagedSkills(database: Database, storage: ReturnType<typeof managedPackageStorage>) {
  const git = await openManagedGit(storage)
  if (!git) return undefined
  const installedSync = new SkillInstallSync(database, git)
  const repository = new ManagedSkillRepository(database, installedSync)
  const move = git.moveDraftSpace.bind(git)
  // Serve other modules while existing skill spaces are being renamed.
  let migrationComplete = false
  void repository.migrateDraftSpaces(move).then(() => {
    migrationComplete = true
  }).catch(() => {
    console.error('Skill draft directory migration is incomplete. Opening a draft will retry its migration.')
  })
  return {
    repository, git, installedSync,
    async ensureDraftSpace(actor: Actor) {
      if (!migrationComplete) await repository.migrateDraftSpaces(move, actor)
    },
  }
}
