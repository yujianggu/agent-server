import { describe, expect, it } from 'vitest'
import { createSubmission, emptyDraft, finalizeSubmission } from '../src/features/chat/draft'

describe('chat submission snapshots', () => {
  it('keeps the original request and key when a failed submission is recovered', () => {
    const original = { ...emptyDraft, text: '第一次', projectId: 'project', expertId: 'expert' }
    const pending = createSubmission('new', original, 'key')
    const edited = { ...original, text: '另一个草稿' }
    expect(pending.body).toEqual({
      text: '第一次',
      providerId: 'codex',
      projectId: 'project',
      defaultExpertId: 'expert',
    })
    expect(pending.key).toBe('key')
    expect(finalizeSubmission(pending, edited)).toEqual(edited)
  })

  it('clears the sent contents only when they still match the draft', () => {
    const original = { ...emptyDraft, text: '继续工作', expertId: 'override' }
    const pending = createSubmission('conversation', original, 'key')
    expect(pending.body).toEqual({ text: '继续工作', expertOverrideId: 'override' })
    expect(finalizeSubmission(pending, original)).toEqual(emptyDraft)
  })
})
