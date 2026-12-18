import { homedir } from 'node:os'
import { resolve } from 'node:path'
import type { MarketGitCredential, MarketKind, RepositoryMarketSource } from '@agent-server/protocol'
import type { Database, Transaction } from '../../adapters/persistence/database.js'
import { managedMarketSource, managedMarketSourceInTransaction } from '../../adapters/persistence/managed-market-source.js'
import { ServiceError } from '../../service-error.js'
import { canonicalRepositoryUrl, officialRepositoryUrl, requireTrustedRepositoryHost } from '../marketplace/links.js'
import { GitSkillUnavailable, ManagedSkillGit, probeManagedRemote } from './git-repository.js'
import { SkillChangeResolver } from './skill-change-resolver.js'
import { createSkillSource } from './skill-source.js'
import { SkillInstallSync } from './install-sync.js'
import { ManagedSkillRepository } from './repository.js'

type Binding = Pick<RepositoryMarketSource, 'gitProvider' | 'repoUrl'>

export function managedRemoteUrl({ gitProvider, repoUrl }: Binding) {
  const url = new URL(officialRepositoryUrl(gitProvider, repoUrl))
  requireTrustedRepositoryHost(gitProvider, url.host)
  return url.href + '.git'
}

type Connection = Binding & {
  sourceType: 'official' | 'repository'
  credential?: MarketGitCredential
  defaultBranch?: string
  check: 'read' | 'write'
}

function probeUrl(source: Connection) {
  if (source.sourceType === 'official') {
    if (!source.credential) throw new ServiceError('MARKET_GIT_CREDENTIAL_REQUIRED', 409)
    return managedRemoteUrl(source)
  }
  if (source.credential || source.check !== 'read') throw new ServiceError('INVALID_INPUT', 400)
  const { gitProvider, repoUrl, defaultBranch } = source
  if (gitProvider !== 'github') return managedRemoteUrl(source)
  const url = new URL(canonicalRepositoryUrl(gitProvider, repoUrl, defaultBranch ?? 'main'))
  url.pathname = url.pathname.split('/').slice(0, 3).join('/')
  return managedRemoteUrl({ gitProvider, repoUrl: url.href })
}

export async function testMarketConnection(source: Connection) {
  try {
    await probeManagedRemote(probeUrl(source), source.credential, source.check)
    return source.check === 'write' ? { reachable: true, writable: true } : { reachable: true }
  } catch (error) {
    if (!(error instanceof GitSkillUnavailable)) throw error
    throw new ServiceError(source.check === 'write' ? 'MARKET_GIT_WRITE_UNAVAILABLE' : 'MARKET_GIT_UNAVAILABLE', 503)
  }
}

export function createManagedGit(database: Database, kind: MarketKind, directory: string) {
  return async (tx?: Transaction) => {
    const source = tx ? await managedMarketSourceInTransaction(tx, kind) : await managedMarketSource(database, kind)
    return new ManagedSkillGit({ remote: managedRemoteUrl(source), workspaceRoot: directory, credential: source.credential })
  }
}

export function createManagedSkills(database: Database, directory: string, external?: () => Promise<ManagedSkillGit>,
  refreshCheckout?: () => Promise<void>) {
  const git = createManagedGit(database, 'skill', directory)
  const installedSync = new SkillInstallSync(database, git, 'skill', external, refreshCheckout)
  const repository = new ManagedSkillRepository(database, installedSync)
  const source = createSkillSource(database, directory, async signal => {
    await (await git()).refreshInstalledCheckout('skill', signal)
  })
  const systemDirectory = resolve(process.env.CODEX_HOME || resolve(homedir(), '.codex'), 'skills')
  const skillChanges = new SkillChangeResolver(database, repository, { root: directory, source, systemDirectory })
  return { repository, git, installedSync, skillChanges }
}
