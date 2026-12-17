import { expect, test } from 'vitest'
import { adminSkillInstallationsSchema } from '../src/index.js'

const personal = {
  id: '9007199254740993', skillCode: 'notes', name: '笔记', owner: { username: 'alice', displayName: '小艾' },
  scope: 'user', project: null, source: 'mine', sourceName: null, version: 2, installedAt: '2026-12-01T00:00:00.000Z',
}
const project = { ...personal, id: '12', scope: 'project', project: { id: '1', name: '项目' }, source: 'repository', sourceName: '外部库' }

test('admin installation pages preserve distinct locations and precise identifiers', () => {
  const page = { items: [personal, project], total: 2 }
  expect(adminSkillInstallationsSchema.parse(page)).toEqual(page)
})

test('admin installation rows require a matching location and a pinned user-installed version', () => {
  for (const row of [
    { ...personal, scope: 'system' }, { ...personal, source: 'system' }, { ...personal, version: 0 },
    { ...personal, project: project.project }, { ...project, project: null }, { ...project, id: 12 },
  ]) expect(adminSkillInstallationsSchema.safeParse({ items: [row], total: 1 }).success).toBe(false)
})
