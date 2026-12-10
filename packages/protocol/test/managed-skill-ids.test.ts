import { expect, it } from 'vitest'
import { managedSkillCreateSchema, managedSkillSchema } from '../src/index.js'

const skill = { name: '会议纪要', summary: '整理会议内容' }
it.each(['a', 'v2-report', 'meeting2', 'console', 'aux-tools', 'com10', 'a'.repeat(64)])(
  'accepts the new skill directory name %s verbatim', id => {
    expect(managedSkillCreateSchema.parse({ ...skill, id }).id).toBe(id)
  },
)

it.each([
  '', '123', '2fa-helper', 'Meeting', '会议纪要', 'a/b', 'a\\b', 'meeting notes', 'a_b', 'a.b',
  ' notes', 'notes ', 'notes\n', '-notes', 'meeting--notes', 'notes-', 'a'.repeat(65),
  'con', 'prn', 'aux', 'nul', 'com1', 'com9', 'lpt1', 'lpt9',
])('rejects %j as a new skill directory name', id => {
  expect(managedSkillCreateSchema.safeParse({ ...skill, id }).success).toBe(false)
})

it.each(['123', '2fa-helper', 'con'])('still reads the historical skill ID %s', id => {
  expect(managedSkillSchema.parse({ ...skill, id }).id).toBe(id)
})
