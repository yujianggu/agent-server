import { describe, expect, it } from 'vitest'
import type { ConversationDetail, Turn } from '@agent-server/protocol'
import { applyConversationEvent, mergeMessages } from '../src/features/chat/conversationState'

const createdAt = '2026-12-02T00:00:00.000Z'
const turn: Turn = { id: 'turn', userMessageId: 'user', status: 'running', errorCode: null, outcome: null }
const user = { id: 'user', turnId: null, role: 'user', text: '早上好', createdAt, sequence: 1 } as const
const details: ConversationDetail = {
  conversation: {
    id: 'chat', title: '早上好', projectId: null, defaultExpertId: null, providerId: 'codex',
    pinned: false, archived: false, updatedAt: createdAt,
  },
  messages: [user], turns: [turn], activeTurn: turn, cursor: 1, nextCursor: null,
}

describe('conversation snapshots', () => {
  it('appends each streamed delta once and retains partial content when stopped', () => {
    const delta = {
      type: 'message.delta', conversationId: 'chat', turnId: 'turn', seq: 2, occurredAt: createdAt,
      data: { messageId: 'answer', text: '回复片段', sequence: 2, createdAt },
    } as const
    let state = applyConversationEvent(details, delta)
    state = applyConversationEvent(state, delta)
    state = applyConversationEvent(state, {
      type: 'turn.finished', conversationId: 'chat', turnId: 'turn', seq: 3, occurredAt: createdAt,
      data: { turn: { ...turn, status: 'stopped', outcome: 'known' } },
    })
    expect(state.messages.map((message) => message.text)).toEqual(['早上好', '回复片段'])
    expect(state.activeTurn).toBeNull()
    expect(state.cursor).toBe(3)
  })

  it('adds older pages without replacing current message revisions', () => {
    const earlier = { ...user, sequence: 0, id: 'earlier', text: '之前的话' }
    expect(mergeMessages([earlier, { ...user, text: '旧内容' }], details.messages)).toEqual([earlier, user])
  })
})
