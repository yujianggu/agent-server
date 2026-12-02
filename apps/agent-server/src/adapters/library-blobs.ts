import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { link, mkdir, open, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { idSchema, libraryUploadSizeLimit } from '@agent-server/protocol'
import type { LibraryBlobStore } from '../modules/library/storage.js'

function isMissing(error: unknown) {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

export function createFilesystemLibraryBlobStore(root: string): LibraryBlobStore {
  const location = (versionId: string) => join(root, idSchema.parse(versionId))
  return {
    async put(versionId, bytes) {
      const path = location(versionId)
      if (bytes.length > libraryUploadSizeLimit) throw new Error('Library blob exceeds the configured limit')
      await mkdir(root, { recursive: true, mode: 0o700 })
      const temporary = join(root, `.${randomUUID()}.upload`)
      try {
        await writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 })
        await link(temporary, path)
      } finally {
        await unlink(temporary).catch((error: unknown) => {
          if (!isMissing(error)) throw error
        })
      }
    },
    async get(versionId) {
      const path = location(versionId)
      try {
        const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
        try {
          const stat = await file.stat()
          if (!stat.isFile() || stat.size > libraryUploadSizeLimit) throw new Error('Invalid library blob')
          const buffer = new Uint8Array(libraryUploadSizeLimit + 1)
          const { bytesRead } = await file.read(buffer)
          if (bytesRead !== stat.size) throw new Error('Library blob changed during read')
          return buffer.slice(0, bytesRead)
        } finally {
          await file.close()
        }
      } catch (error) {
        if (isMissing(error)) return undefined
        throw error
      }
    },
    async remove(versionId) {
      await unlink(location(versionId)).catch((error: unknown) => {
        if (!isMissing(error)) throw error
      })
    },
  }
}
