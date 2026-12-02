import type { FileRef } from '@agent-server/protocol'
import type { CreateInput, TurnInput } from '../../api/client'

export interface Draft {
  text: string
  projectId?: string
  expertId?: string
  pluginIds: string[]
  fileRefs: (FileRef & { name: string })[]
}

export const emptyDraft: Draft = { text: '', pluginIds: [], fileRefs: [] }

export type Submission = { scope: string; key: string; draft: Draft } & (
  { newConversation: true; body: CreateInput } |
  { newConversation: false; body: TurnInput }
)

export function createSubmission(scope: string, draft: Draft, key: string): Submission {
  const fileRefs = draft.fileRefs.map(({ kind, id }) => ({ kind, id }))
  const payload = { text: draft.text.trim(), ...(fileRefs.length ? { fileRefs } : {}) }
  if (scope === 'new' || scope.startsWith('new:')) {
    return {
      scope, key, draft, newConversation: true,
      body: {
        ...payload, providerId: 'codex', ...(draft.projectId ? { projectId: draft.projectId } : {}),
        ...(draft.expertId ? { defaultExpertId: draft.expertId } : {}),
        ...(draft.pluginIds.length ? { pluginIds: draft.pluginIds } : {}),
      },
    }
  }
  return {
    scope, key, draft, newConversation: false,
    body: { ...payload, ...(draft.expertId ? { expertOverrideId: draft.expertId } : {}) },
  }
}

export function finalizeSubmission(submission: Submission, draft: Draft): Draft {
  return submission.draft === draft ? emptyDraft : draft
}
