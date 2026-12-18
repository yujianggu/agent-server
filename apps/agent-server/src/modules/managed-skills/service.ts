import type { ManagedSkillApprovalInput, ManagedSkillInstallInput, ManagedSkillSaveSourcesInput, ManagedSkillSourcesView, SystemSkillInstallation } from '@agent-server/protocol'
import type { Actor } from '../conversations/ports/conversation-repository.js'
import { ServiceError } from '../../service-error.js'
import type { SkillChanges } from './skill-change-resolver.js'
import { marketBranch } from './draft-branch.js'
import { GitSkillConflict, GitSkillCredentialRejected, GitSkillInvalid, GitSkillUnavailable, verifyPublishedTree,
  type GitSkillFiles, type ManagedSkillGit } from './git-repository.js'
import { managedSkillMarketPath, type ManagedSkillRepository, type MirrorVersion, type ReportPublicationFailure, type OwnedSkill, type PackagePublishInput } from './repository.js'
import { prepareManagedSkillImport, validateManagedSkillSource } from './validate-source.js'

export interface PackageDirectory {
  listSystemSkillInstallations(actor: Actor): Promise<SystemSkillInstallation[]>
  marketCategories: ManagedSkillRepository['marketCategories']
}

type SourceGit = Pick<ManagedSkillGit, 'read' | 'write' | 'publish' | 'archive' | 'removeDraft'> & { readonly remote?: string }

export type ManagedSkills = {
  skillChanges?: SkillChanges
  wakePublications?(): void
  repository: Pick<ManagedSkillRepository, 'owned' | 'create' | 'update' | 'remove' | 'mine' | 'market' | 'catalog' | 'versions' | 'version'
    | 'archive' | 'restore' | 'usage' | 'withDraftWrite' | 'needsDraftCleanup'
    | 'enqueuePublication' | 'publicationOperation' | 'cancelPublication' | 'recoverPublications'
    | 'marketCategories' | 'installedSource' | 'projectInstallations' | 'systemInstallations' | 'effectiveInstallations' | 'createVersion' | 'publication' | 'publish' | 'unlist' | 'installations' | 'installation' | 'ownedInstallation' | 'install' | 'uninstall'>
  git: SourceGit | (() => Promise<SourceGit>)
}

type SourcePolicy = {
  kind: 'skill' | 'plugin'
  marketPath(id: string): string
  checkFiles?(source: GitSkillFiles): void
  validate(id: string, source: GitSkillFiles, ready: boolean): { packageVersion: string; packageDigest: string } | void
}
const skillPolicy: SourcePolicy = {
  kind: 'skill', marketPath: managedSkillMarketPath,
  validate(id, source, ready) { validateManagedSkillSource(id, source, ready) },
}

export function createManagedSkillService({ repository, git, wakePublications }: ManagedSkills, policy = skillPolicy) {
  const bind = async () => typeof git === 'function'
    ? packageOperations(repository, await git(), policy, git)
    : packageOperations(repository, git, policy)
  // Resolve credentials only after the worker claims an operation, outside its transaction.
  const mirror: MirrorVersion = async (...args) => (await bind()).mirror(...args)
  type Operations = ReturnType<typeof packageOperations>
  return {
    async remove(actor: Actor, id: string, workId: string) {
      // An uninitialized skill can be deleted even before an official Git host has been configured.
      const cleanup = await repository.needsDraftCleanup(actor, id, workId) ? (await bind()).removeDraft : undefined
      return repository.remove(actor, id, workId, cleanup)
    },
    sources: async (...args: Parameters<Operations['sources']>) => (await bind()).sources(...args),
    saveSources: async (...args: Parameters<Operations['saveSources']>) => (await bind()).saveSources(...args),
    approve: async (...args: Parameters<Operations['approve']>) => (await bind()).approve(...args),
    install: async (...args: Parameters<Operations['install']>) => (await bind()).install(...args),
    publish: (actor: Actor, id: string, input: PackagePublishInput, workId?: string) =>
      repository.publish(actor, id, input, mirror, workId),
    async enqueuePublication(actor: Actor, id: string, input: PackagePublishInput, workId: string) {
      const operation = await repository.enqueuePublication(actor, id, input, workId)
      wakePublications?.()
      return operation
    },
    recoverPublications: (report?: ReportPublicationFailure) => repository.recoverPublications(mirror, undefined, report),
    trialPackage: async (...args: Parameters<Operations['trialPackage']>) => (await bind()).trialPackage(...args),
  }
}

function packageOperations(repository: ManagedSkills['repository'], git: SourceGit, policy: SourcePolicy,
  resolveGit?: () => Promise<SourceGit>) {
  const errorPrefix = policy.kind.toUpperCase()
  const conflict = () => new ServiceError(`${errorPrefix}_SOURCE_CONFLICT`, 409)
  const unavailable = () => new ServiceError(`${errorPrefix}_GIT_UNAVAILABLE`, 503)

  async function gitResult<T>(operation: () => Promise<T>, publication = false) {
    try { return await operation() } catch (error) {
      if (error instanceof GitSkillInvalid) throw new ServiceError(`${errorPrefix}_SOURCE_INVALID`, 422)
      if (error instanceof GitSkillConflict) throw conflict()
      if (publication && error instanceof GitSkillCredentialRejected) throw new ServiceError('MARKET_GIT_CREDENTIAL_INVALID', 409)
      if (error instanceof GitSkillUnavailable) throw unavailable()
      throw error
    }
  }

  const read = (branch: string, path: string, commit?: string) =>
    gitResult(() => git.read(branch, path, commit))

  async function recheckSource() {
    // The official source may have been disabled or rebound during a Git operation.
    if (resolveGit && (await resolveGit()).remote !== git.remote) throw new ServiceError('MARKET_ITEM_CHANGED', 409)
  }

  async function recheckOwner(actor: Actor, owned: OwnedSkill) {
    await recheckSource()
    const current = await repository.owned(actor, owned.id)
    if (current.workId !== owned.workId || current.draftBranch !== owned.draftBranch
      || current.draftPath !== owned.draftPath) throw conflict()
  }

  async function sources(actor: Actor, id: string, view: ManagedSkillSourcesView, expectedVersion?: number, projectId?: string) {
    if (projectId !== undefined && view !== 'installed') throw new ServiceError('INVALID_INPUT', 400)
    if (view === 'installed') {
      const pinned = await repository.installedSource(actor, id, projectId)
      if (expectedVersion !== undefined && expectedVersion !== pinned.version) throw new ServiceError('NOT_FOUND', 404)
      const snapshot = await read(pinned.branch, pinned.path, pinned.commit)
      // Recheck both access and the exact pin after the remote read, including archived authors.
      await recheckSource()
      const current = await repository.installedSource(actor, id, projectId)
      if (snapshot.commit !== pinned.commit || current.commit !== pinned.commit || current.version !== pinned.version
        || current.branch !== pinned.branch || current.path !== pinned.path) throw new ServiceError('MARKET_INSTALLATION_CHANGED', 409)
      return snapshot
    }
    if (view === 'market') {
      const { publication } = await repository.market(actor, id)
      const changed = () => new ServiceError(`${errorPrefix}_MARKET_VERSION_CHANGED`, 409)
      if (expectedVersion !== undefined && expectedVersion !== publication.version) throw changed()
      const snapshot = await read(marketBranch, policy.marketPath(id), publication.commit)
      await recheckSource()
      const { publication: current } = await repository.market(actor, id)
      if (snapshot.commit !== publication.commit || current.commit !== publication.commit
        || current.version !== publication.version || current.publishedAt !== publication.publishedAt) throw changed()
      return snapshot
    }
    const owned = await repository.owned(actor, id)
    let commit: string | undefined
    if (view === 'version') {
      if (!expectedVersion) throw new ServiceError('INVALID_INPUT', 400)
      commit = (await repository.version(actor, id, expectedVersion)).commit
    }
    const snapshot = await read(owned.draftBranch, owned.draftPath, commit)
    await recheckOwner(actor, owned)
    if (commit && snapshot.commit !== commit) throw conflict()
    return snapshot
  }

  async function removeDraft(owned: OwnedSkill, commit: string | null) {
    if (!commit) {
      const current = await read(owned.draftBranch, owned.draftPath)
      if (current.commit) throw conflict()
      return
    }
    return gitResult(() => policy.kind === 'plugin'
      ? git.removeDraft(owned.draftBranch, owned.draftPath, commit, 'plugin')
      : git.removeDraft(owned.draftBranch, owned.draftPath, commit))
  }

  async function saveSources(actor: Actor, id: string, input: ManagedSkillSaveSourcesInput, workId?: string) {
    if (input.files.length === 0) throw new ServiceError(`${errorPrefix}_SOURCE_INVALID`, 422)
    policy.checkFiles?.(input)
    if (input.renameFrom !== undefined && policy.kind !== 'skill') throw new ServiceError('INVALID_INPUT', 400)
    let source: GitSkillFiles = input
    if (policy.kind === 'skill' && input.operation === 'import') source = prepareManagedSkillImport(id, input, input.renameFrom)
    else if (input.operation) policy.validate(id, input, false)
    if (input.operation === 'initialize' && input.baseCommit !== null) throw conflict()
    async function write(owned: OwnedSkill) {
      const saved = await gitResult(() => git.write(owned.draftBranch, owned.draftPath, input.baseCommit, source, `Save ${policy.kind} ${id}`))
      if (!saved.commit) throw unavailable()
      return { ...saved, commit: saved.commit }
    }
    if (!workId) throw new ServiceError('INVALID_INPUT', 400)
    return repository.withDraftWrite(actor, id, workId, write)
  }

  async function validateDraft(owned: OwnedSkill, commit: string) {
    const draft = await read(owned.draftBranch, owned.draftPath)
    if (draft.commit !== commit) throw conflict()
    return policy.validate(owned.id, draft, true)
  }

  async function approve(actor: Actor, id: string, input: ManagedSkillApprovalInput, workId?: string) {
    const metadata = await validateDraft(await repository.owned(actor, id), input.commit)
    return repository.createVersion(actor, id, { ...input, ...metadata }, workId)
  }

  async function install(actor: Actor, id: string, input: ManagedSkillInstallInput, projectId?: string, workId?: string) {
    return repository.install(actor, id, input, validateDraft, projectId, workId)
  }

  const mirror: MirrorVersion = async (owned, version, beforePush, requestId, marketCommit, remote) => {
    if (remote !== undefined && git.remote?.startsWith('https://') && git.remote !== remote) {
      throw new ServiceError('MARKET_ITEM_CHANGED', 409)
    }
    const mirrored = await gitResult(async () => {
      if (marketCommit !== undefined) {
        return verifyPublishedTree(git, owned.draftBranch, owned.draftPath, version.commit, owned.marketPath, marketCommit)
      }
      const market = await git.read(marketBranch, owned.marketPath)
      return git.publish(owned.draftBranch, owned.draftPath, version.commit, owned.marketPath, market.commit,
        `Publish ${owned.id} v${version.version} (${requestId})`, beforePush)
    }, true)
    if (!mirrored.commit) throw unavailable()
    if (policy.kind === 'plugin') {
      const metadata = policy.validate(owned.id, mirrored, true)
      if (!metadata || metadata.packageDigest !== version.packageDigest || metadata.packageVersion !== version.packageVersion) throw conflict()
    }
    return mirrored.commit
  }

  async function trialPackage(actor: Actor, id: string, commit: string) {
    const owned = await repository.owned(actor, id)
    const candidate = await read(owned.draftBranch, owned.draftPath, commit)
    if (candidate.commit !== commit) throw conflict()
    policy.validate(id, candidate, true)
    const archive = await gitResult(() => git.archive(owned.draftBranch, owned.draftPath, commit))
    await recheckOwner(actor, owned)
    return archive
  }

  return { removeDraft, sources, saveSources, approve, install, mirror, trialPackage }
}
