import { describe, expect, it } from 'vitest'
import { libraryReplyInput } from '../src/features/chat/reply-file'

describe('saving a conversation result as Markdown', () => {
  it('preserves reply bytes and uses a safe name in the model source', () => {
    expect(libraryReplyInput('model', '../../巡检:报告', '**完成**')).toEqual({
      kind: 'upload', sourceId: 'model', name: '巡检 报告.md', contentBase64: Buffer.from('**完成**').toString('base64'),
    })
  })

  it('rejects empty and oversized replies without truncating them', () => {
    expect(libraryReplyInput('model', '标题', '   ')).toBeUndefined()
    expect(libraryReplyInput('model', '标题', '档'.repeat(12_000))).toBeUndefined()
  })
})
