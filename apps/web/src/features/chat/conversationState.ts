import type { ConversationDetail, ConversationEvent, Message, Turn } from '@agent-server/protocol'

export function mergeMessages(older: Message[], latest: Message[]): Message[] {
  const byId = new Map([...older, ...latest].map((message) => [message.id, message]))
  return [...byId.values()].sort((a, b) => a.sequence - b.sequence)
}

export function setTurn(state: ConversationDetail, turn: Turn): ConversationDetail {
  const active = turn.status === 'running' || turn.status === 'queued' || turn.status === 'stopping'
  const turns = state.turns.some((current) => current.id === turn.id)
    ? state.turns.map((current) => current.id === turn.id ? turn : current)
    : [...state.turns, turn]
  return { ...state, turns, activeTurn: active ? turn : state.activeTurn?.id === turn.id ? null : state.activeTurn }
}

export function applyConversationEvent(state: ConversationDetail, event: ConversationEvent): ConversationDetail {
  if (event.seq <= state.cursor || event.conversationId !== state.conversation.id) return state
  const current = { ...state, cursor: event.seq }
  switch (event.type) {
    case 'turn.queued':
    case 'turn.started':
    case 'turn.stopping':
    case 'turn.finished':
      return setTurn(current, event.data.turn)
    case 'message.updated':
      return { ...current, messages: mergeMessages(current.messages, [event.data.message]) }
    case 'message.delta': {
      const { messageId, text, sequence, createdAt } = event.data
      const previous = current.messages.find((message) => message.id === messageId)
      const message: Message = {
        id: messageId, role: 'assistant', text: (previous?.text ?? '') + text,
        turnId: event.turnId, sequence, createdAt,
      }
      return { ...current, messages: mergeMessages(current.messages, [message]) }
    }
    default:
      return current
  }
}
