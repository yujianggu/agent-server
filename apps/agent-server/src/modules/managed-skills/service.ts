import type { ManagedSkillApprovalInput, ManagedSkillInstallInput, ManagedSkillInstallation, ManagedSkillSaveSourcesInput, ManagedSkillSourcesView, SystemSkillInstallation } from '@agent-server/protocol'
import type { Actor } from '../conversations/ports/conversation-repository.js'
import { ServiceError } from '../../service-error.js'
import { marketBranch } from './draft-branch.js'
import { GitSkillConflict, GitSkillInvalid, GitSkillUnavailable, type GitSkillFiles, type ManagedSkillGit } from './git-repository.js'
import { managedSkillMarketPath, type ManagedSkillRepository, type OwnedSkill, type PackagePublishInput } from './repository.js'
import { prepareManagedSkillImport, validateManagedSkillSource } from './validate-source.js'

export type ListSystemSkillInstallations = (actor: Actor) => Promise<SystemSkillInstallation[]>

type SourceGit = Pick<ManagedSkillGit, 'read' | 'write' | 'publish' | 'archive' | 'removeDraft'>

export type ManagedSkills = {
  repository: Pick<ManagedSkillRepository, 'owned' | 'create' | 'update' | 'remove' | 'mine' | 'market' | 'catalog' | 'versions' | 'version'
    | 'archive' | 'restore' | 'usage' | 'withDraftWrite' | 'needsDraftCleanup'
    | 'marketCategories' | 'installedSource' | 'projectInstallations' | 'effectiveInstallations' | 'createVersion' | 'publication' | 'publish' | 'unlist' | 'installations' | 'installation' | 'ownedInstallation' | 'install' | 'uninstall'>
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

export function createManagedSkillService({ repository, git }: ManagedSkills, policy = skillPolicy) {
  // Bind one remote before entering repository transactions, including publish and install callbacks.
  const bind = async () => packageOperations(repository, typeof git === 'function' ? await git() : git, policy)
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
    publish: async (...args: Parameters<Operations['publish']>) => (await bind()).publish(...args),
    trialPackage: async (...args: Parameters<Operations['trialPackage']>) => (await bind()).trialPackage(...args),
    installedSources: async (...args: Parameters<Operations['installedSources']>) => (await bind()).installedSources(...args),
  }
}

function packageOperations(repository: ManagedSkills['repository'], git: SourceGit, policy: SourcePolicy) {
  const errorPrefix = policy.kind.toUpperCase()
  const conflict = () => new ServiceError(`${errorPrefix}_SOURCE_CONFLICT`, 409)
  const unavailable = () => new ServiceError(`${errorPrefix}_GIT_UNAVAILABLE`, 503)

  async function gitResult<T>(operation: () => Promise<T>) {
    try { return await operation() } catch (error) {
      if (error instanceof GitSkillInvalid) throw new ServiceError(`${errorPrefix}_SOURCE_INVALID`, 422)
      if (error instanceof GitSkillConflict) throw conflict()
      if (error instanceof GitSkillUnavailable) throw unavailable()
      throw error
    }
  }

  const read = (branch: string, path: string, commit?: string) =>
    gitResult(() => git.read(branch, path, commit))

  async function installedSources(actor: Actor, id: string, installation: ManagedSkillInstallation) {
    if (installation.source === 'market') return read(marketBranch, policy.marketPath(id), installation.commit)
    const owned = await repository.owned(actor, id)
    return read(owned.draftBranch, owned.draftPath, installation.commit)
  }

  async function sources(actor: Actor, id: string, view: ManagedSkillSourcesView, expectedVersion?: number, projectId?: string) {
    if (projectId !== undefined && (view !== 'installed' || policy.kind !== 'skill')) throw new ServiceError('INVALID_INPUT', 400)
    if (view === 'installed' && policy.kind === 'skill') {
      const pinned = await repository.installedSource(actor, id, projectId)
      if (expectedVersion !== undefined && expectedVersion !== pinned.version) throw new ServiceError('NOT_FOUND', 404)
      const snapshot = await read(pinned.branch, pinned.path, pinned.commit)
      // Recheck both access and the exact pin after the remote read, including archived authors.
      const current = await repository.installedSource(actor, id, projectId)
      if (current.commit !== pinned.commit || current.version !== pinned.version || current.branch !== pinned.branch
        || current.path !== pinned.path) throw new ServiceError('MARKET_INSTALLATION_CHANGED', 409)
      return snapshot
    }
    if (view === 'market') {
      const { publication } = await repository.market(actor, id)
      if (expectedVersion !== undefined && expectedVersion !== publication.version) throw new ServiceError(`${errorPrefix}_MARKET_VERSION_CHANGED`, 409)
      return read(marketBranch, policy.marketPath(id), publication.commit)
    }
    if (view === 'installed') {
      const installation = await repository.installation(actor, id)
      if (!installation || (expectedVersion !== undefined && expectedVersion !== installation.version)) throw new ServiceError('NOT_FOUND', 404)
      return installedSources(actor, id, installation)
    }
    const owned = await repository.owned(actor, id)
    if (view === 'draft') return read(owned.draftBranch, owned.draftPath)
    if (!expectedVersion) throw new ServiceError('INVALID_INPUT', 400)
    const version = await repository.version(actor, id, expectedVersion)
    return read(owned.draftBranch, owned.draftPath, version.commit)
  }

  async function removeDraft(owned: OwnedSkill, commit: string | null) {
    if (!commit) {
      const current = await read(owned.draftBranch, owned.draftPath)
      if (current.commit) throw conflict()
      return
    }
    return gitResult(() => git.removeDraft(owned.draftBranch, owned.draftPath, commit))
  }

  async function saveSources(actor: Actor, id: string, input: ManagedSkillSaveSourcesInput, workId?: string) {
    if (input.files.length === 0) throw new ServiceError(`${errorPrefix}_SOURCE_INVALID`, 422)
    policy.checkFiles?.(input)
    if (input.renameFrom !== undefined && policy.kind !== 'skill') throw new ServiceError('INVALID_INPUT', 400)
    let source: GitSkillFiles = input
    if (policy.kind === 'skill' && input.operation === 'import') source = prepareManagedSkillImport(id, input, input.renameFrom)
    else if (input.operation) policy.validate(id, input, policy.kind === 'plugin' && input.operation === 'import')
    if (input.operation === 'initialize' && input.baseCommit !== null) throw conflict()
    async function write(owned: OwnedSkill) {
      const saved = await gitResult(() => git.write(owned.draftBranch, owned.draftPath, input.baseCommit, source, `Save ${policy.kind} ${id}`))
      if (!saved.commit) throw unavailable()
      return { ...saved, commit: saved.commit }
    }
    if (policy.kind === 'plugin') return write(await repository.owned(actor, id))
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
    if ('approval' in input && policy.kind !== 'skill') throw new ServiceError('INVALID_INPUT', 400)
    return repository.install(actor, id, input, validateDraft, projectId, workId)
  }

  async function publish(actor: Actor, id: string, input: PackagePublishInput, workId?: string) {
    return repository.publish(actor, id, input, async (owned, version) => {
      const market = await read(marketBranch, owned.marketPath)
      const mirrored = await gitResult(() => git.publish(owned.draftBranch, owned.draftPath, version.commit,
        owned.marketPath, market.commit, `Publish ${id} v${version.version} (${input.requestId})`))
      if (!mirrored.commit) throw unavailable()
      if (policy.kind === 'plugin') {
        const metadata = policy.validate(id, mirrored, true)
        if (!metadata || metadata.packageDigest !== version.packageDigest || metadata.packageVersion !== version.packageVersion) throw unavailable()
      }
      return mirrored.commit
    }, workId)
  }

  async function trialPackage(actor: Actor, id: string, commit: string) {
    const owned = await repository.owned(actor, id)
    const candidate = await read(owned.draftBranch, owned.draftPath, commit)
    policy.validate(id, candidate, true)
    return gitResult(() => git.archive(owned.draftBranch, owned.draftPath, commit))
  }

  return { removeDraft, sources, saveSources, approve, install, publish, trialPackage, installedSources }
}
