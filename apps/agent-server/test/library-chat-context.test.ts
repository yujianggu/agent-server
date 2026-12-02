import { describe, expect, it, vi } from 'vitest'
import type { AttachmentService } from '../src/modules/attachments/ports/attachment-service.js'
import { executionContext } from '../src/modules/turns/application/context.js'
import type { Execution } from '../src/modules/turns/ports/turn-repository.js'

const spaceId = '46d0667e-8257-43b8-8299-b2b94917a309'
const versionId = 'e7ac4ebe-2bfa-42e2-8812-26ee99a21a8e'
const attachmentId = 'd410ebb7-dbaa-4dbf-b23b-d34829391e18'
const job = {
  workspaceId: 'workspace', userId: 'owner', librarySpaceId: spaceId, text: '汇总资料', expertId: null,
  fileRefs: [{ kind: 'library-version', id: versionId }, { kind: 'attachment', id: attachmentId }],
} as Execution

describe('scoped library execution context', () => {
  it('resolves pinned versions for the actor and maintains mixed reference order', async () => {
    const resolveVersions = vi.fn(async () => [{ name: 'source.md', text: '固定版本' }])
    const resolve = vi.fn(async () => [{ name: 'notes.txt', text: '补充资料' }])
    const attachments = { resolve } as unknown as AttachmentService
    const result = await executionContext(job, attachments, { resolveVersions })
    expect(resolveVersions).toHaveBeenCalledWith(job, [versionId], spaceId)
    expect(resolve).toHaveBeenCalledWith(job, [{ kind: 'attachment', id: attachmentId }])
    expect(result.text.indexOf('固定版本')).toBeGreaterThan(0)
    expect(result.text.indexOf('固定版本')).toBeLessThan(result.text.indexOf('补充资料'))
  })

  it('limits the provider excerpt and rejects a retry that no longer matches its recorded digest', async () => {
    const scoped = { ...job, fileRefs: [{ kind: 'library-version' as const, id: versionId }] }
    const resolveVersions = vi.fn(async () => [{ name: 'source.md', text: '定'.repeat(30_000) }])
    const first = await executionContext(scoped, undefined, { resolveVersions })
    expect(first.libraryInputs).toMatchObject([{ versionId, characters: 8_000 }])
    expect(first.text).not.toContain('定'.repeat(8_001))
    resolveVersions.mockResolvedValue([{ name: 'source.md', text: '动'.repeat(30_000) }])
    await expect(executionContext({ ...scoped, previousLibraryInputs: first.libraryInputs }, undefined, { resolveVersions }))
      .rejects.toMatchObject({ code: 'LIBRARY_VERSION_CHANGED' })
  })
})
