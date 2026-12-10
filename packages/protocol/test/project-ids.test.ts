import { expect, test } from 'vitest'
import { homeOptionsSchema, newConversationSchema, projectIdSchema, projectSchema } from '../src/index.js'

const uuid = '76655413-8e84-42e2-8d82-2e32f340bd6c'

test('preserves positive signed bigint project identifiers as decimal strings', () => {
  const largest = '9223372036854775807'
  expect(projectSchema.parse({ id: largest, name: '巡检' }).id).toBe(largest)
  expect(newConversationSchema.parse({ text: 'hello', providerId: 'codex', projectId: largest }).projectId).toBe(largest)
  for (const value of [uuid, '9223372036854775808', '0', '-1', '01', '1\n', '1.0', 1]) {
    expect(projectIdSchema.safeParse(value).success).toBe(false)
  }
})

test('uses bigint strings for project and expert options and UUIDs for plugin options', () => {
  const expert = { id: '9223372036854775807', name: '安全专家' }
  const plugin = { id: uuid, name: '安全插件' }
  expect(homeOptionsSchema.shape.experts.parse([expert])).toEqual([expert])
  expect(homeOptionsSchema.shape.experts.safeParse([{ ...expert, id: uuid }]).success).toBe(false)
  expect(homeOptionsSchema.shape.plugins.parse([plugin])).toEqual([plugin])
  expect(homeOptionsSchema.shape.projects.parse([{ id: '42', name: '巡检' }])).toEqual([{ id: '42', name: '巡检' }])
})
