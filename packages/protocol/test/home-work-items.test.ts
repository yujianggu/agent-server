import { expect, test } from 'vitest'
import { completeHomeWorkItemSchema, createHomeWorkItemSchema } from '../src/home-work-items.js'

const item = { kind: 'issue', title: '复核缺陷' }

test('accepts an undated next step or a valid calendar date and trims the note', () => {
  expect(createHomeWorkItemSchema.parse({ ...item, task: ' 复查 ' })).toEqual({ ...item, task: '复查' })
  expect(createHomeWorkItemSchema.safeParse({ ...item, task: '复查', dueDate: '2028-02-29' }).success).toBe(true)
  expect(completeHomeWorkItemSchema.parse({ note: ' 核实完毕 ' })).toEqual({ note: '核实完毕' })
})

test('rejects excessive text, invalid date combinations, unsafe database text and actor overrides', () => {
  for (const extra of [{ title: '件'.repeat(201) }, { summary: 'a\0b' }, { dueDate: '2028-02-29' },
    { task: '复查', dueDate: '2027-02-29' }, { workspaceId: 'untrusted' }]) {
    expect(createHomeWorkItemSchema.safeParse({ ...item, ...extra }).success).toBe(false)
  }
  expect(completeHomeWorkItemSchema.safeParse({ note: ' ' }).success).toBe(false)
})
