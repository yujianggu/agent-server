import { libraryUploadSizeLimit, type AddLibraryItemInput } from '@agent-server/protocol'

export function libraryReplyInput(sourceId: string, title: string, reply: string): AddLibraryItemInput | undefined {
  const bytes = new TextEncoder().encode(reply)
  if (!reply.trim() || bytes.length > libraryUploadSizeLimit) return undefined
  const cleaned = title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/^[.\s]+|[.\s]+$/g, '')
  const name = Array.from(cleaned || '会话回复').slice(0, 76).join('') + '.md'
  const contentBase64 = btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''))
  return { kind: 'upload', sourceId, name, contentBase64 }
}
