import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { libraryUploadSizeLimit } from '@agent-server/protocol'
import { describe, expect, it } from 'vitest'
import { createFilesystemLibraryBlobStore } from '../src/adapters/library-blobs.js'

async function withStore(use: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'library-blobs-'))
  try { await use(root) }
  finally { await rm(root, { recursive: true, force: true }) }
}

describe('private library blob storage', () => {
  it('publishes a new version once and never overwrites its bytes', async () => {
    await withStore(async (root) => {
      const store = createFilesystemLibraryBlobStore(root)
      const id = randomUUID()
      const initial = new Uint8Array(libraryUploadSizeLimit + 1).fill(3)
      expect(await store.get(id)).toBeUndefined()
      await store.put(id, initial)
      await expect(store.put(id, new Uint8Array([4]))).rejects.toMatchObject({ code: 'EEXIST' })
      expect(await store.get(id)).toEqual(initial)
      await store.remove(id)
      expect(await store.get(id)).toBeUndefined()
    })
  })

  it('rejects untrusted keys and symlinks', async () => {
    await withStore(async (root) => {
      const store = createFilesystemLibraryBlobStore(root)
      const id = randomUUID()
      await writeFile(join(root, 'other.txt'), 'Private text')
      await symlink(join(root, 'other.txt'), join(root, id))
      await expect(store.get(id)).rejects.toMatchObject({ code: 'ELOOP' })
      await expect(store.get('../other.txt')).rejects.toBeInstanceOf(Error)
    })
  })
})
