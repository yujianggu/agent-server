import type { ManagedSkillApprovalInput, ManagedSkillInstallInput, ManagedSkillInstallation, ManagedSkillSaveSourcesInput, ManagedSkillSourcesView, SystemSkillInstallation } from '@agent-server/protocol'
import type { Actor } from '../conversations/ports/conversation-repository.js'
import { ServiceError } from '../../service-error.js'
import { GitSkillConflict, GitSkillInvalid, GitSkillUnavailable, type GitSkillFiles, type ManagedSkillGit } from './git-repository.js'
import { managedSkillMarketPath, type ManagedSkillRepository, type OwnedSkill, type PackagePublishInput } from './repository.js'
import { prepareManagedSkillImport, validateManagedSkillSource } from './validate-source.js'

export type ListSystemSkillInstallations = (actor: Actor) => Promise<SystemSkillInstallation[]>

export type ManagedSkills = {
  repository: Pick<ManagedSkillRepository, 'owned' | 'create' | 'update' | 'remove' | 'mine' | 'market' | 'catalog' | 'versions' | 'version'
    | 'marketCategories' | 'projectInstallationSource' | 'projectInstallations' | 'createVersion' | 'publication' | 'publish' | 'unlist' | 'installations' | 'installation' | 'install' | 'uninstall'>
  git: Pick<ManagedSkillGit, 'read' | 'write' | 'publish' | 'archive'>
  ensureDraftSpace?: (actor: Actor) => Promise<void>
}
const marketBranch = 'market'

type SourcePolicy = {
  kind: 'skill' | 'plugin'
  marketPath(workspaceId: string, id: string): string
  checkFiles?(source: GitSkillFiles): void
  validate(id: string, source: GitSkillFiles, ready: boolean): { packageVersion: string; packageDigest: string } | void
}
const skillPolicy: SourcePolicy = {
  kind: 'skill', marketPath: managedSkillMarketPath,
  validate(id, source, ready) { validateManagedSkillSource(id, source, ready) },
}

export function createManagedSkillService({ repository, git, ensureDraftSpace }: ManagedSkills, policy = skillPolicy) {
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

  const read = (branch: string, path: string, commit?: string, legacyPath?: string) =>
    gitResult(() => git.read(branch, path, commit, legacyPath))

  async function prepareDraft(actor: Actor) {
    if (ensureDraftSpace) await gitResult(() => ensureDraftSpace(actor))
  }

  async function ownedDraft(actor: Actor, id: string) {
    await prepareDraft(actor)
    return repository.owned(actor, id)
  }

  async function installedSources(actor: Actor, id: string, installation: ManagedSkillInstallation) {
    if (installation.source === 'market') return read(marketBranch, policy.marketPath(actor.workspaceId, id), installation.commit)
    const owned = await ownedDraft(actor, id)
    return read(owned.draftBranch, owned.draftPath, installation.commit, owned.legacyDraftPath)
  }

  async function sources(actor: Actor, id: string, view: ManagedSkillSourcesView, expectedVersion?: number, projectId?: string) {
    if (projectId !== undefined) {
      if (view !== 'installed' || policy.kind !== 'skill') throw new ServiceError('INVALID_INPUT', 400)
      const pinned = await repository.projectInstallationSource(actor, id, projectId)
      if (expectedVersion !== undefined && expectedVersion !== pinned.version) throw new ServiceError('NOT_FOUND', 404)
      const snapshot = await read(pinned.branch, pinned.path, pinned.commit, pinned.legacyPath)
      // Owner access or the installed version may change while fetching Git.
      const current = await repository.installation(actor, id, projectId)
      if (current?.commit !== pinned.commit || current.version !== pinned.version) throw new ServiceError('NOT_FOUND', 404)
      return snapshot
    }
    if (view === 'market') {
      const { publication } = await repository.market(actor, id)
      if (expectedVersion !== undefined && expectedVersion !== publication.version) throw new ServiceError(`${errorPrefix}_MARKET_VERSION_CHANGED`, 409)
      return read(marketBranch, policy.marketPath(actor.workspaceId, id), publication.commit)
    }
    if (view === 'installed') {
      const installation = await repository.installation(actor, id)
      if (!installation || (expectedVersion !== undefined && expectedVersion !== installation.version)) throw new ServiceError('NOT_FOUND', 404)
      return installedSources(actor, id, installation)
    }
    const owned = await ownedDraft(actor, id)
    if (view === 'draft') return read(owned.draftBranch, owned.draftPath)
    if (!expectedVersion) throw new ServiceError('INVALID_INPUT', 400)
    const version = await repository.version(actor, id, expectedVersion)
    return read(owned.draftBranch, owned.draftPath, version.commit, owned.legacyDraftPath)
  }

  async function saveSources(actor: Actor, id: string, input: ManagedSkillSaveSourcesInput) {
    const owned = await ownedDraft(actor, id)
    if (input.files.length === 0) throw new ServiceError(`${errorPrefix}_SOURCE_INVALID`, 422)
    policy.checkFiles?.(input)
    if (input.renameFrom !== undefined && policy.kind !== 'skill') throw new ServiceError('INVALID_INPUT', 400)
    let source: GitSkillFiles = input
    if (policy.kind === 'skill' && input.operation === 'import') source = prepareManagedSkillImport(id, input, input.renameFrom)
    else if (input.operation) policy.validate(id, input, policy.kind === 'plugin' && input.operation === 'import')
    if (input.operation === 'initialize' && input.baseCommit !== null) throw conflict()
    return gitResult(() => git.write(owned.draftBranch, owned.draftPath, input.baseCommit, source, `Save ${policy.kind} ${id}`))
  }

  async function validateDraft(owned: OwnedSkill, commit: string) {
    const draft = await read(owned.draftBranch, owned.draftPath)
    if (draft.commit !== commit) throw conflict()
    return policy.validate(owned.id, draft, true)
  }

  async function approve(actor: Actor, id: string, input: ManagedSkillApprovalInput) {
    const metadata = await validateDraft(await ownedDraft(actor, id), input.commit)
    return repository.createVersion(actor, id, { ...input, ...metadata })
  }

  async function install(actor: Actor, id: string, input: ManagedSkillInstallInput, projectId?: string) {
    if ('approval' in input) {
      if (policy.kind !== 'skill') throw new ServiceError('INVALID_INPUT', 400)
      await prepareDraft(actor)
    }
    return repository.install(actor, id, input, validateDraft, projectId)
  }

  async function publish(actor: Actor, id: string, input: PackagePublishInput) {
    await prepareDraft(actor)
    return repository.publish(actor, id, input, async (owned, version) => {
      const market = await read(marketBranch, owned.marketPath)
      const mirrored = await gitResult(() => git.publish(owned.draftBranch, owned.draftPath, version.commit,
        owned.marketPath, market.commit, `Publish ${id} v${version.version} (${input.requestId})`, owned.legacyDraftPath))
      if (!mirrored.commit) throw unavailable()
      if (policy.kind === 'plugin') {
        const metadata = policy.validate(id, mirrored, true)
        if (!metadata || metadata.packageDigest !== version.packageDigest || metadata.packageVersion !== version.packageVersion) throw unavailable()
      }
      return mirrored.commit
    })
  }

  async function trialPackage(actor: Actor, id: string, commit: string) {
    const owned = await ownedDraft(actor, id)
    const candidate = await read(owned.draftBranch, owned.draftPath, commit, owned.legacyDraftPath)
    policy.validate(id, candidate, true)
    return gitResult(() => git.archive(owned.draftBranch, owned.draftPath, commit, owned.legacyDraftPath))
  }

  return { sources, saveSources, approve, install, publish, trialPackage, installedSources }
}
