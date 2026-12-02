import type { Attachment, FileRef, LibraryFile, Page, UploadAttachmentInput } from '@agent-server/protocol'
import type { Actor } from '../../conversations/ports/conversation-repository.js'

export interface TextFile {
  name: string
  text: string
}

export interface AttachmentService {
  canBrowseLibrary(actor: Actor): boolean
  upload(actor: Actor, input: UploadAttachmentInput): Promise<Attachment>
  list(actor: Actor, q: string, cursor?: string, limit?: number): Promise<Page<LibraryFile>>
  resolve(actor: Actor, refs: FileRef[]): Promise<TextFile[]>
}
