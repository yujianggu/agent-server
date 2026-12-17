import { expect, test } from 'vitest'
import { compareSkills, type SkillReference } from '../src/modules/managed-skills/skill-change-plan.js'

const ref = (skillCode: string, skillId = '1'): SkillReference =>
  ({ skillCode, source: 'mine', skillId, version: 1, sourceCommit: 'a'.repeat(40) })

test('compare by code in linear passes, including project fallback and replacement across sources', () => {
  const personal = ref('notes')
  const project = { ...personal, version: 3, sourceCommit: 'b'.repeat(40) }
  const original = ref('excel')
  const replacement = { ...original, source: 'market' }
  const item = ref('audit')
  const same = ref('unchanged')
  const add = ref('new')
  const remove = ref('old')
  const target = { ...item, skillId: '2' }
  const plan = compareSkills('token', [add, personal, same, replacement, target], [project, original, remove, item, same])
  expect(plan).toEqual({ changeToken: 'token', add: [add], remove: [remove],
    update: [{ current: project, target: personal }],
    replace: [{ current: original, target: replacement }, { current: item, target }] })
})

test('compare external card IDs, recorded hashes and commits, detect damage and reject duplicate inventory', () => {
  const repo = { source: 'repository', repositoryItemId: '10', skillCode: 'external', version: 1, sourceCommit: 'c'.repeat(40) }
  const newer = { ...repo, repositoryItemId: '11' }
  expect(compareSkills(null, [newer], [repo]).replace).toEqual([{ current: repo, target: newer }])
  for (const current of [{ ...repo, sourceCommit: 'd'.repeat(40) }, { ...repo, damaged: true },
    { ...repo, contentHash: 'f'.repeat(64) }]) {
    expect(compareSkills('T', [{ ...repo, contentHash: 'b'.repeat(64) }], [current]).update).toHaveLength(1)
  }
  expect(() => compareSkills(null, [], [repo, repo])).toThrow()
  expect(() => compareSkills(null, [repo, repo], [])).toThrow()
  expect(compareSkills(null, [], [repo]).remove).toEqual([repo])
})
