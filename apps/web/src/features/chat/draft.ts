import type { FileRef, LibraryItem, Project, ProjectFilePreview } from '@agent-server/protocol'
import type { CreateInput, TurnInput } from '../../api/client'

export interface Draft {
  textUpdatedAt?: string
  text: string
  projectId?: string
  librarySpaceId?: string
  expertId?: string | null
  modelId?: string
  pluginIds: string[]
  fileRefs: (FileRef & { name: string })[]
}

export const emptyDraft: Draft = { text: '', pluginIds: [], fileRefs: [] }

export function draftFromLibraryItem(draft: Draft, item: Pick<LibraryItem, 'name' | 'versionId' | 'canUseInChat'>): Draft {
  const { versionId, canUseInChat, name } = item
  if (!canUseInChat || !versionId || draft.fileRefs.length >= 4 ||
      draft.fileRefs.some(({ kind, id }) => kind === 'library-version' && id === versionId)) return draft
  return { ...draft, fileRefs: [...draft.fileRefs, { kind: 'library-version', id: versionId, name }] }
}

export function draftFromProjectFile(draft: Draft, project: Project, file: ProjectFilePreview): Draft {
  if (file.kind === 'catalog') {
    return draftFromLibraryItem({ ...draft, projectId: project.id }, {
      name: file.name, versionId: file.versionId ?? null, canUseInChat: file.canUseInChat ?? !!file.versionId,
    })
  }
  const existing = draft.fileRefs.some(({ kind, id }) => kind === 'library' && id === file.id)
  const fileRefs = existing || draft.fileRefs.length >= 4
    ? draft.fileRefs
    : [...draft.fileRefs, { kind: 'library' as const, id: file.id, name: file.name }]
  const excerpt = file.text.trim()
  const clipped = excerpt.length > 1200 ? excerpt.slice(0, 1200).replace(/[\uD800-\uDBFF]$/, '') + '…' : excerpt
  const context = [
    `请根据项目「${project.name}」中的资料「${file.name}」回答我的问题。`,
    ...(clipped ? ['资料摘录\n' + clipped] : []),
  ].join('\n\n')
  const text = draft.text.trim() ? draft.text + '\n\n' + context : context
  return { ...draft, projectId: project.id, fileRefs, text: text.length <= 40_000 ? text : draft.text }
}

export type Submission = { scope: string; key: string; draft: Draft } & (
  { newConversation: true; body: CreateInput } |
  { newConversation: false; body: TurnInput }
)

export function createSubmission(scope: string, draft: Draft, key: string, modelSelectionEnabled = true): Submission {
  const fileRefs = draft.fileRefs.map(({ kind, id }) => ({ kind, id }))
  const payload = {
    text: draft.text.trim(),
    ...(fileRefs.length ? { fileRefs } : {}),
    ...(modelSelectionEnabled && draft.modelId ? { modelId: draft.modelId } : {}),
  }
  if (scope === 'new' || scope.startsWith('new:')) {
    return {
      scope, key, draft, newConversation: true,
      body: {
        ...payload, providerId: 'codex', ...(draft.projectId ? { projectId: draft.projectId } : {}),
        ...(draft.librarySpaceId ? { librarySpaceId: draft.librarySpaceId } : {}),
        ...(draft.expertId ? { defaultExpertId: draft.expertId } : {}),
        ...(draft.pluginIds.length ? { pluginIds: draft.pluginIds } : {}),
      },
    }
  }
  return {
    scope, key, draft, newConversation: false,
    body: { ...payload, ...(draft.expertId !== undefined ? { expertOverrideId: draft.expertId } : {}) },
  }
}

export function finalizeSubmission(submission: Submission, draft: Draft): Draft {
  return submission.draft === draft ? emptyDraft : draft
}
