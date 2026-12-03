import { describe, expect, it } from 'vitest'
import { createSubmission, draftFromLibraryItem, draftFromProjectFile, emptyDraft, finalizeSubmission, type Draft } from '../src/features/chat/draft'

describe('chat submission snapshots', () => {
  it('includes a selected model for both a new conversation and a continuation', () => {
    const draft = { ...emptyDraft, text: '执行任务', modelId: 'mock-fast' }

    expect(createSubmission('new', draft, 'new-key').body).toEqual({
      providerId: 'codex', text: '执行任务', modelId: 'mock-fast',
    })
    expect(createSubmission('conversation', draft, 'turn-key').body).toEqual({
      text: '执行任务', modelId: 'mock-fast',
    })
  })

  it('omits model overrides when sending on a surface that does not expose model selection', () => {
    const draft = { ...emptyDraft, text: '手动继续定时任务', modelId: 'mock-fast' }

    const submission = createSubmission('task-conversation', draft, 'key', false)
    expect(submission.body).toEqual({ text: '手动继续定时任务' })
    expect(finalizeSubmission(submission, draft)).toBe(emptyDraft)
  })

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

describe('project file drafts', () => {
  const project = { id: 'project', name: '质量管理' }
  const file = { id: 'file', name: '巡检.md', text: '本周完成日常巡检。' }

  it('retains existing text and carries the current source reference into a new project conversation', () => {
    const draft = draftFromProjectFile({ ...emptyDraft, text: '请列出风险' }, project, file)
    expect(draft.text).toContain('请列出风险')
    expect(draft.text).toContain('质量管理')
    expect(draft.text).toContain(file.name)
    expect(draft.text).toContain(file.text)
    expect(createSubmission('new:project', draft, 'key').body).toMatchObject({
      projectId: project.id, fileRefs: [{ id: file.id, kind: 'library' }],
    })
    expect(draftFromProjectFile(draft, project, file).fileRefs).toHaveLength(1)
  })

  it('keeps all four existing attachments and provides a bounded excerpt', () => {
    const fileRefs = Array.from({ length: 4 }, (_, id) =>
      ({ kind: 'attachment' as const, id: String(id), name: String(id) }))
    const draft: Draft = { ...emptyDraft, fileRefs }
    const update = draftFromProjectFile(draft, project, { ...file, text: '巡检'.repeat(600) + '未引用内容' })
    expect(update.fileRefs).toEqual(fileRefs)
    expect(update.text).toMatch(/巡检…$/)
    expect(draftFromProjectFile({ ...draft, text: '长'.repeat(40_000) }, project, file).text).toHaveLength(40_000)
  })

  it('keeps catalog excerpts out of the editable project draft', () => {
    const draft = draftFromProjectFile({ ...emptyDraft, text: '查看巡检报告' }, project, {
      ...file, kind: 'catalog', versionId: 'version', canUseInChat: true,
    })
    expect(draft.text).toBe('查看巡检报告')
    expect(draft.fileRefs).toEqual([{ kind: 'library-version', id: 'version', name: file.name }])
  })
})

describe('library space drafts', () => {
  const item = { name: '巡检.md', versionId: 'version', canUseInChat: true }

  it('sends a space-scoped first message with stable versions and no copied excerpt', () => {
    const draft = draftFromLibraryItem({ ...emptyDraft, text: '汇总一下', librarySpaceId: 'space' }, item)
    expect(createSubmission('new:library:space', draft, 'key').body).toEqual({
      text: '汇总一下', providerId: 'codex', librarySpaceId: 'space',
      fileRefs: [{ kind: 'library-version', id: 'version' }],
    })
    expect(createSubmission('conversation', draft, 'key').body).toEqual({
      text: '汇总一下', fileRefs: [{ kind: 'library-version', id: 'version' }],
    })
  })

  it('retains a selected version once and ignores display-only items', () => {
    const draft = draftFromLibraryItem(emptyDraft, item)
    expect(draftFromLibraryItem(draft, item)).toBe(draft)
    expect(draftFromLibraryItem(draft, { ...item, canUseInChat: false })).toBe(draft)
    expect(draftFromLibraryItem(draft, { ...item, versionId: null })).toBe(draft)
  })
})
