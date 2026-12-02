import type { Attachment, FileRef, LibraryFile, Page, UploadAttachmentInput } from '@agent-server/protocol'
import type { Actor } from '../../conversations/ports/conversation-repository.js'

export interface TextFile {
  name: string
  text: string
}

export type LibrarySource = {
  name: string
  version: string
}

export interface AttachmentService {
  canBrowseLibrary(actor: Actor): boolean
  upload(actor: Actor, input: UploadAttachmentInput): Promise<Attachment>
  list(actor: Actor, q: string, cursor?: string, limit?: number): Promise<Page<LibraryFile>>
  listLinked(actor: Actor, sources: readonly LibrarySource[]): Promise<LibraryFile[]>
  readLibraryFile(actor: Actor, id: string, sources?: readonly LibrarySource[]): Promise<(TextFile & LibrarySource) | undefined>
  resolve(actor: Actor, refs: FileRef[]): Promise<TextFile[]>
}
