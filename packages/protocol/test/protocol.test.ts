import { describe, expect, it } from 'vitest'
import { continueSchema, conversationEventSchema, conversationSchema, newConversationSchema, projectDetailSchema, scheduledTaskSchema, submissionSchema, viewStateSchema } from '../src/index.js'

const id = 'e7ac4ebe-2bfa-42e2-8812-26ee99a21a8e'

describe('homepage protocol', () => {
  it('uses decimal-string primary keys for conversations across the API', () => {
    const largest = '9223372036854775807'
    const submission = { conversationId: largest, messageId: id, turnId: id }
    expect(submissionSchema.parse(submission)).toEqual(submission)
    expect(conversationSchema.shape.id.parse(largest)).toBe(largest)
    expect(scheduledTaskSchema.shape.conversationId.parse(largest)).toBe(largest)
    expect(projectDetailSchema.shape.latestDiscussion.parse({ id: largest, title: '讨论', question: '问题' })?.id).toBe(largest)
    for (const value of [id, '9223372036854775808', '0', '-1', '01', '1\n', '1.0', 1]) {
      expect(submissionSchema.shape.conversationId.safeParse(value).success).toBe(false)
    }
  })

  it('keeps submitted text and rejects blank or unrecognized input', () => {
    expect(newConversationSchema.parse({ providerId: 'codex', text: '  工作\n' }).text).toBe('  工作\n')
    expect(newConversationSchema.safeParse({ providerId: 'codex', text: '  ' }).success).toBe(false)
    expect(newConversationSchema.safeParse({ providerId: 'codex', text: '任务', ownerId: id }).success).toBe(false)
  })

  it('rejects mixed retry and message submissions', () => {
    expect(continueSchema.safeParse({ retryOfTurnId: id, text: '新消息' }).success).toBe(false)
    expect(continueSchema.parse({ retryOfTurnId: id })).toEqual({ retryOfTurnId: id })
    expect(viewStateSchema.parse({ archived: false })).toEqual({ archived: false })
    expect(viewStateSchema.safeParse({}).success).toBe(false)
  })

  it('binds a space on first send and accepts immutable library version references on later turns', () => {
    const ref = { kind: 'library-version', id }
    const first = { providerId: 'codex', text: '资料问答', librarySpaceId: id, fileRefs: [ref] }
    expect(newConversationSchema.parse(first)).toEqual(first)
    expect(continueSchema.parse({ text: '跟进', fileRefs: [ref] })).toEqual({ text: '跟进', fileRefs: [ref] })
    expect(continueSchema.safeParse({ text: '跟进', librarySpaceId: id }).success).toBe(false)
    expect(continueSchema.safeParse({ retryOfTurnId: id, fileRefs: [ref] }).success).toBe(false)
  })

  it('ties event payload types to event names and requires positive sequence numbers', () => {
    const occurredAt = new Date().toISOString()
    const event = { conversationId: '9223372036854775807', turnId: id, seq: 1, occurredAt, type: 'message.delta', data: { messageId: id, text: '好', sequence: 2, createdAt: occurredAt } }
    expect(conversationEventSchema.parse(event)).toEqual(event)
    expect(conversationEventSchema.safeParse({ ...event, type: 'turn.finished' }).success).toBe(false)
    expect(conversationEventSchema.safeParse({ ...event, seq: 0 }).success).toBe(false)
  })
})
