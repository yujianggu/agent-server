import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'

export interface VendorFile {
  locator: string
  name: string
  type: 'document' | 'base' | 'markdown' | 'text' | 'spreadsheet' | 'image' | 'slides' | 'site' | 'file'
  revision: string | null
  sourceUrl?: string
  updatedAt?: string
  canRead: boolean
  prefix?: boolean
}

export interface VendorConnector {
  readonly kind: 'feishu' | 'bos'
  inspect(actor: Actor, locator: string): Promise<VendorFile>
  checkAccess?(actor: Actor, locator: string): Promise<void>
  read(actor: Actor, locator: string, expected: { revision: string }): Promise<{ name: string; text: string }>
  list?(actor: Actor, cursor?: string, limit?: number, prefix?: string): Promise<{ files: VendorFile[]; nextCursor: string | null }>
  download?(actor: Actor, locator: string, expected: { revision: string }): Promise<{ name: string; contentType: string; bytes: Uint8Array }>
}
