import { expect, test } from 'vitest'
import { managedDraftKey } from '../src/features/plugins/managed-skill-events'
import { skillRemoval } from '../src/features/plugins/skill-lifecycle'

test('a recreated skill never shares the local draft or event key of its predecessor', () => {
  const original = { id: 'example', workId: '100' }
  const recreated = { ...original, workId: '101' }
  expect(managedDraftKey('skill', original)).not.toBe(managedDraftKey('skill', recreated))
  expect(managedDraftKey('skill', original)).not.toBe(original.id)
  expect(managedDraftKey('plugin', original)).not.toBe(managedDraftKey('plugin', recreated))
  expect(managedDraftKey('plugin', original)).not.toBe(managedDraftKey('skill', original))
})

test('only never-published works without installations or pending changes can be permanently removed', () => {
  const empty = { users: 0, projects: 0, pending: false }
  expect(skillRemoval(null, empty)).toEqual({ action: 'delete', blocked: '' })
  for (const usage of [undefined, { ...empty, users: 1 }, { ...empty, projects: 1 }, { ...empty, pending: true }]) {
    expect(skillRemoval(null, usage)).toMatchObject({ action: 'delete', blocked: expect.any(String) })
    expect(skillRemoval(null, usage).blocked).toBeTruthy()
  }
})

test('published works must be unlisted before archiving and active installations can remain', () => {
  const installed = { users: 1, projects: 2, pending: false }
  expect(skillRemoval('published', installed)).toMatchObject({ action: 'archive', blocked: expect.stringContaining('下架') })
  expect(skillRemoval('unlisted', installed)).toEqual({ action: 'archive', blocked: '' })
  expect(skillRemoval('unlisted', { ...installed, pending: true }).blocked).toBeTruthy()
})
