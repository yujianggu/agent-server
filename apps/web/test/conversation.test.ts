import { describe, expect, it } from 'vitest'
import type { ConversationDetail, Turn } from '@agent-server/protocol'
import { applyConversationEvent, mergeEarlierTurns, mergeMessages } from '../src/features/chat/conversationState'

const createdAt = '2026-12-02T00:00:00.000Z'
const turn: Turn = { id: 'turn', userMessageId: 'user', status: 'running', errorCode: null, outcome: null }
const user = { id: 'user', turnId: null, role: 'user', text: '早上好', createdAt, sequence: 1 } as const
const details: ConversationDetail = {
  conversation: {
    id: 'chat', title: '早上好', projectId: 'personal-project', projectName: '个人聊天', projectKind: 'personal',
    defaultExpertId: null, providerId: 'codex',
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

  it('syncs the explicitly selected model from another tab without changing it for retries', () => {
    const state = { ...details, conversation: { ...details.conversation, modelId: 'mock-standard' } }
    const event = {
      type: 'turn.queued', conversationId: 'chat', turnId: 'another-turn', seq: 2, occurredAt: createdAt,
      data: { turn: { ...turn, id: 'another-turn', status: 'queued', modelId: 'mock-fast' }, conversationModelId: 'mock-fast' },
    } as const
    const updated = applyConversationEvent(state, event)
    expect(updated.conversation.modelId).toBe('mock-fast')
    const retried = applyConversationEvent(updated, {
      ...event, seq: 3, data: { turn: { ...turn, status: 'queued', modelId: 'mock-standard' } },
    })
    expect(retried.conversation.modelId).toBe('mock-fast')
    expect(retried.activeTurn?.modelId).toBe('mock-standard')
  })

  it('adds older pages without replacing current message revisions', () => {
    const earlier = { ...user, sequence: 0, id: 'earlier', text: '之前的话' }
    expect(mergeMessages([earlier, { ...user, text: '旧内容' }], details.messages)).toEqual([earlier, user])
  })

  it('keeps the latest turn in place when loading older turns and updating their feedback', () => {
    const earlier: Turn = { ...turn, id: 'earlier', status: 'completed', feedback: 'helpful' }
    const state = { ...details, turns: mergeEarlierTurns([earlier, { ...turn, status: 'queued' }], details.turns) }
    const next = applyConversationEvent(state, {
      type: 'turn.feedback', conversationId: 'chat', turnId: earlier.id, seq: 2, occurredAt: createdAt,
      data: { feedback: null },
    })
    expect(next.turns).toEqual([{ ...earlier, feedback: null }, turn])
    expect(next.activeTurn).toBe(turn)
  })
})

it('keeps skill notices through stream replay, turn completion and recovery without changing the answer', async () => {
  const event = { type: 'turn.skill_notice' as const, conversationId: 'chat', turnId: 'turn', seq: 2, occurredAt: createdAt,
    data: { notices: [{ state: 'unavailable', reason: 'discovery', version: 1, skillCode: 'report' } as const] } }
  const warned = applyConversationEvent(applyConversationEvent(details, event), event)
  expect(warned.activeTurn?.skillNotices).toEqual(event.data.notices)
  const restored = applyConversationEvent(warned, { ...event, seq: 3, data: { notices: [{ ...event.data.notices[0]!, state: 'recovered' }] } })
  const done = applyConversationEvent(restored, { ...event, type: 'turn.finished', seq: 4,
    data: { turn: { ...turn, status: 'completed' } } })
  expect(done.turns[0]?.skillNotices).toHaveLength(2)
  expect(done.messages).toEqual(details.messages)
  const { createElement } = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { ConversationFeed } = await import('../src/features/chat/ConversationView')
  const render = (view: ConversationDetail) => renderToStaticMarkup(createElement(ConversationFeed, {
    view, connecting: false, loadingEarlier: false, loadEarlier: async () => {}, retry() {}, canRetry: true,
    modelSelectionEnabled: true, positions: new Map(), notify() {}, setFeedback: async () => {},
  }))
  expect(render(warned)).toMatch(/report.*暂时不可用/)
  expect(render(warned)).toContain('Codex 未发现该技能')
  expect(render(warned)).not.toContain('重试本轮')
  expect(render(done)).toMatch(/report.*已恢复/)
  const many = applyConversationEvent(details, { ...event, data: {
    notices: Array.from({ length: 5 }, (_, i) => ({ ...event.data.notices[0]!, skillCode: 'report-' + i })),
  } })
  expect(render(many)).toContain('<summary>5 个技能暂时不可用</summary>')
  const blocked = render({ ...warned, activeTurn: null, turns: [{ ...warned.turns[0]!, status: 'failed',
    errorCode: 'SKILL_EXPLICIT_UNAVAILABLE' }] })
  expect(blocked).toContain('点名')
  expect(blocked).toContain('重试本轮')
})
