import type { ConversationDetail, ConversationEvent, Message, Turn, TurnFeedback } from '@agent-server/protocol'

export function mergeMessages(older: Message[], latest: Message[]): Message[] {
  const byId = new Map([...older, ...latest].map((message) => [message.id, message]))
  return [...byId.values()].sort((a, b) => a.sequence - b.sequence)
}

export function mergeEarlierTurns(earlier: Turn[], latest: Turn[]): Turn[] {
  const latestIds = new Set(latest.map((turn) => turn.id))
  return [...earlier.filter((turn) => !latestIds.has(turn.id)), ...latest]
}

export function updateTurnFeedback(state: ConversationDetail, turnId: string, feedback: TurnFeedback | null): ConversationDetail {
  return { ...state, turns: state.turns.map((turn) => turn.id === turnId ? { ...turn, feedback } : turn) }
}

export function setTurn(state: ConversationDetail, turn: Turn): ConversationDetail {
  const active = turn.status === 'running' || turn.status === 'queued' || turn.status === 'stopping'
  const previous = state.turns.find(current => current.id === turn.id)
  const next = previous ? {
    ...turn,
    ...(!turn.skillNotices && previous.skillNotices && { skillNotices: previous.skillNotices }),
    ...(!turn.pluginNotice && previous.pluginNotice && { pluginNotice: previous.pluginNotice }),
  } : turn
  const turns = previous ? state.turns.map(current => current.id === turn.id ? next : current) : [...state.turns, next]
  return { ...state, turns, activeTurn: active ? next : state.activeTurn?.id === turn.id ? null : state.activeTurn }
}

export function applyConversationEvent(state: ConversationDetail, event: ConversationEvent): ConversationDetail {
  if (event.seq <= state.cursor || event.conversationId !== state.conversation.id) return state
  const current = { ...state, cursor: event.seq }
  switch (event.type) {
    case 'turn.queued': {
      const { conversationModelId, turn } = event.data
      const queued = setTurn(current, turn)
      return conversationModelId ? { ...queued, conversation: { ...queued.conversation, modelId: conversationModelId } } : queued
    }
    case 'turn.started':
    case 'turn.stopping':
    case 'turn.finished':
      return setTurn(current, event.data.turn)
    case 'turn.skill_notice': {
      const turn = current.turns.find(item => item.id === event.turnId)
      return turn ? setTurn(current, { ...turn, skillNotices: [...(turn.skillNotices ?? []), ...event.data.notices] }) : current
    }
    case 'turn.plugin_notice': {
      const turn = current.turns.find(item => item.id === event.turnId)
      return turn ? setTurn(current, { ...turn, pluginNotice: event.data }) : current
    }
    case 'turn.feedback':
      return updateTurnFeedback(current, event.turnId, event.data.feedback)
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
