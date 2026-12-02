import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createAttachmentService } from '../src/adapters/attachments/text-files.js'

const actor = { workspaceId: '20c356f1-1259-4c69-8f00-a73a35171fc4', userId: '07ffa99a-ee4a-4246-835c-60f14b152cca' }
const stranger = { ...actor, userId: 'e4ce6ca2-d67d-4e8f-869e-49313dfddbd2' }
let temp: string
beforeEach(async () => { temp = await mkdtemp(join(tmpdir(), 'agent-attachments-')) })
afterEach(async () => { await rm(temp, { recursive: true, force: true }) })

describe('turn attachments', () => {
  it('retrieves uploaded text after service restart within the same scope', async () => {
    const root = join(temp, 'blobs')
    const original = createAttachmentService({ root })
    const { id } = await original.upload(actor, { name: '会议.md', contentBase64: Buffer.from('# 会议').toString('base64') })
    const restarted = createAttachmentService({ root })
    await expect(restarted.resolve(actor, [{ id, kind: 'attachment' }])).resolves.toEqual([{ name: '会议.md', text: '# 会议' }])
    await expect(restarted.resolve(stranger, [{ id, kind: 'attachment' }])).rejects.toMatchObject({ code: 'ATTACHMENT_NOT_READY' })
  })

  it('rejects paths, invalid encodings and large files', async () => {
    const service = createAttachmentService({ root: temp })
    for (const input of [
      { name: '../notes.txt', contentBase64: 'eA==' },
      { name: 'notes.txt', contentBase64: 'not=base64' },
      { name: 'notes.txt', contentBase64: '/w==' },
      { name: 'notes.txt', contentBase64: Buffer.alloc(32_769, 'x').toString('base64') },
    ]) await expect(service.upload(actor, input)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('lists authorized library text only, pages it and rejects stale versions', async () => {
    await writeFile(join(temp, 'one.md'), 'first')
    await writeFile(join(temp, 'two.md'), 'second')
    await writeFile(join(temp, 'hidden.bin'), 'other')
    await symlink(join(temp, 'one.md'), join(temp, 'alias.md'))
    const service = createAttachmentService({ root: join(temp, 'blobs'), libraryRoot: temp, libraryWorkspaceId: actor.workspaceId })
    const otherWorkspace = { ...actor, workspaceId: '24f35035-db50-41f4-a154-9056b2128cc5' }
    expect(service.canBrowseLibrary(otherWorkspace)).toBe(false)
    await expect(service.list(otherWorkspace, '')).rejects.toMatchObject({ code: 'CAPABILITY_UNAVAILABLE' })
    const first = await service.list(actor, '', undefined, 1)
    const next = await service.list(actor, '', first.nextCursor ?? undefined, 1)
    expect(first.items.map((item) => item.name)).toEqual(['one.md'])
    expect(next.items.map((item) => item.name)).toEqual(['two.md'])
    expect(next.nextCursor).toBeNull()
    const id = first.items[0]!.id
    await expect(service.resolve(stranger, [{ kind: 'library', id }])).rejects.toMatchObject({ code: 'ATTACHMENT_NOT_READY' })
    await writeFile(join(temp, 'one.md'), 'new')
    await expect(service.resolve(actor, [{ kind: 'library', id }])).rejects.toMatchObject({ code: 'ATTACHMENT_NOT_READY' })
  })
})
