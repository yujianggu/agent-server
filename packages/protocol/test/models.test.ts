import { describe, expect, it } from 'vitest'
import { continueSchema, homeOptionsSchema, modelCatalogSchema, modelIdSchema, newConversationSchema } from '../src/index.js'

const modelId = 'openai/gpt-5.2-codex'
const retryOfTurnId = 'e7ac4ebe-2bfa-42e2-8812-26ee99a21a8e'

describe('chat model protocol', () => {
  it('accepts a model on new messages and preserves strict retry input', () => {
    expect(newConversationSchema.parse({ providerId: 'codex', text: '任务', modelId }).modelId).toBe(modelId)
    expect(continueSchema.parse({ text: '继续', modelId })).toEqual({ text: '继续', modelId })
    expect(continueSchema.safeParse({ retryOfTurnId, modelId }).success).toBe(false)
    for (const invalid of ['', 'wrong model', 'model\nother', 'm'.repeat(129), { id: modelId }]) {
      expect(modelIdSchema.safeParse(invalid).success).toBe(false)
    }
  })

  it('reads home options with or without a model catalog', () => {
    const options = {
      providerId: 'codex', available: true,
      personalProject: { id: '5a2f08ae-23da-406e-b924-e01779829b6b', name: '个人聊天' },
      projects: [], experts: [], plugins: [],
      capabilities: { plugins: false, library: false, files: false },
    }
    const catalog = { models: [{ id: modelId, name: 'GPT-5.2 Codex', description: '编程' }], defaultModelId: modelId }
    expect(modelCatalogSchema.parse(catalog)).toEqual(catalog)
    expect(homeOptionsSchema.parse(options)).toEqual(options)
    expect(homeOptionsSchema.parse({ ...options, ...catalog })).toEqual({ ...options, ...catalog })
  })
})
