import type { ManagedSkillApprovalInput, ManagedSkillPublishInput, ManagedSkillSaveSourcesInput, ManagedSkillSourcesView } from '@agent-server/protocol'
import type { Actor } from '../conversations/ports/conversation-repository.js'
import { ServiceError } from '../../service-error.js'
import { GitSkillConflict, GitSkillInvalid, GitSkillUnavailable, type ManagedSkillGit } from './git-repository.js'
import { managedSkillMarketPath, type ManagedSkillRepository } from './repository.js'
import { validateManagedSkillSource } from './validate-source.js'

export type ManagedSkills = {
  repository: ManagedSkillRepository
  git: Pick<ManagedSkillGit, 'read' | 'write' | 'publish' | 'archive'>
  ensureDraftSpace?: (actor: Actor) => Promise<void>
}
const marketBranch = 'market'

async function gitResult<T>(operation: () => Promise<T>) {
  try { return await operation() } catch (error) {
    if (error instanceof GitSkillInvalid) throw new ServiceError('SKILL_SOURCE_INVALID', 422)
    if (error instanceof GitSkillConflict) throw new ServiceError('SKILL_SOURCE_CONFLICT', 409)
    if (error instanceof GitSkillUnavailable) throw new ServiceError('SKILL_GIT_UNAVAILABLE', 503)
    throw error
  }
}

export function createManagedSkillService({ repository, git, ensureDraftSpace }: ManagedSkills) {
  const read = (branch: string, path: string, commit?: string, legacyPath?: string) =>
    gitResult(() => git.read(branch, path, commit, legacyPath))

  async function prepareDraft(actor: Actor) {
    if (ensureDraftSpace) await gitResult(() => ensureDraftSpace(actor))
  }

  async function ownedDraft(actor: Actor, id: string) {
    await prepareDraft(actor)
    return repository.owned(actor, id)
  }

  async function sources(actor: Actor, id: string, view: ManagedSkillSourcesView, expectedVersion?: number) {
    if (view === 'market') {
      const { publication } = await repository.market(actor, id)
      if (expectedVersion !== undefined && expectedVersion !== publication.version) throw new ServiceError('SKILL_MARKET_VERSION_CHANGED', 409)
      return read(marketBranch, managedSkillMarketPath(actor.workspaceId, id), publication.commit)
    }
    if (view === 'installed') {
      const installation = await repository.installation(actor, id)
      if (!installation || (expectedVersion !== undefined && expectedVersion !== installation.version)) throw new ServiceError('NOT_FOUND', 404)
      if (installation.source === 'market') return read(marketBranch, managedSkillMarketPath(actor.workspaceId, id), installation.commit)
      const owned = await ownedDraft(actor, id)
      return read(owned.draftBranch, owned.draftPath, installation.commit, owned.legacyDraftPath)
    }
    const owned = await ownedDraft(actor, id)
    if (view === 'draft') return read(owned.draftBranch, owned.draftPath)
    if (!expectedVersion) throw new ServiceError('INVALID_INPUT', 400)
    const version = await repository.version(actor, id, expectedVersion)
    return read(owned.draftBranch, owned.draftPath, version.commit, owned.legacyDraftPath)
  }

  async function saveSources(actor: Actor, id: string, input: ManagedSkillSaveSourcesInput) {
    const owned = await ownedDraft(actor, id)
    if (input.files.length === 0) throw new ServiceError('SKILL_SOURCE_INVALID', 422)
    if (input.operation) validateManagedSkillSource(id, input)
    if (input.operation === 'initialize' && input.baseCommit !== null) throw new ServiceError('SKILL_SOURCE_CONFLICT', 409)
    return gitResult(() => git.write(owned.draftBranch, owned.draftPath, input.baseCommit, input, `Save skill ${id}`))
  }

  async function approve(actor: Actor, id: string, input: ManagedSkillApprovalInput) {
    const draft = await sources(actor, id, 'draft')
    if (draft.commit !== input.commit) throw new ServiceError('SKILL_SOURCE_CONFLICT', 409)
    validateManagedSkillSource(id, draft, true)
    return repository.createVersion(actor, id, input)
  }

  async function publish(actor: Actor, id: string, input: ManagedSkillPublishInput) {
    await prepareDraft(actor)
    return repository.publish(actor, id, input, async (owned, version) => {
      const market = await read(marketBranch, owned.marketPath)
      const mirrored = await gitResult(() => git.publish(owned.draftBranch, owned.draftPath, version.commit,
        owned.marketPath, market.commit, `Publish ${id} v${input.version} (${input.requestId})`, owned.legacyDraftPath))
      if (!mirrored.commit) throw new ServiceError('SKILL_GIT_UNAVAILABLE', 503)
      return mirrored.commit
    })
  }

  async function trialPackage(actor: Actor, id: string, commit: string) {
    const owned = await ownedDraft(actor, id)
    const candidate = await read(owned.draftBranch, owned.draftPath, commit, owned.legacyDraftPath)
    validateManagedSkillSource(id, candidate, true)
    return gitResult(() => git.archive(owned.draftBranch, owned.draftPath, commit, owned.legacyDraftPath))
  }

  return { sources, saveSources, approve, publish, trialPackage }
}
