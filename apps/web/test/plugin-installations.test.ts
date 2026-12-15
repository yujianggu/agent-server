import { expect, test } from 'vitest'
import { groupByProject, matchesEffectiveInstallation, pluginSkillEntries } from '../src/features/plugins/installed-packages'

const plugin = { id: 'review', name: '项目评审', summary: '评审记录' }
const installation = {
  source: 'market' as const, version: 1, commit: 'a'.repeat(40), projectId: '102', skill: plugin,
  installedAt: '2026-12-14T00:00:00Z', pluginSkills: [{ id: 'summary', path: 'skills/summary/SKILL.md' }],
}
const projectPin = { source: 'market' as const, scope: 'project' as const, projectId: '102',
  version: 1, commit: installation.commit, skillCode: plugin.id }

test('a project installation must match both the current project and effective snapshot', () => {
  const entry = { key: '1', scope: 'project' as const, skill: plugin, managed: installation }
  expect(matchesEffectiveInstallation(entry, projectPin, '102')).toBe(true)
  expect(matchesEffectiveInstallation(entry, projectPin, '100')).toBe(false)
  expect(matchesEffectiveInstallation({ ...entry, managed: { ...installation, projectId: '101' } }, projectPin, '102')).toBe(false)
  expect(matchesEffectiveInstallation(entry, { ...projectPin, version: 2 }, '102')).toBe(false)
  expect(matchesEffectiveInstallation(entry, { ...projectPin, source: 'mine' }, '102')).toBe(false)
  expect(matchesEffectiveInstallation(entry, { ...projectPin, commit: 'b'.repeat(40) }, '102')).toBe(false)
  expect(matchesEffectiveInstallation(entry, { scope: 'system', source: 'system', skillCode: plugin.id }, '102')).toBe(false)
})

test('skills included in two installed copies retain separate project and personal paths', () => {
  const entries = pluginSkillEntries([
    { name: plugin.name, managed: installation, projectName: '研发' },
    { name: plugin.name, managed: { ...installation, projectId: undefined } },
  ])
  expect(entries).toMatchObject([
    { scope: 'project', provided: 'plugin', projectName: '研发', plugin: { path: 'skills/summary/SKILL.md' } },
    { scope: 'user', provided: 'plugin', plugin: { path: 'skills/summary/SKILL.md' } },
  ])
  expect(new Set(entries.map(row => row.key)).size).toBe(2)
  const groups = groupByProject(entries)
  expect(groups.size).toBe(1)
  expect(groups.get('102')).toEqual({ name: '研发', entries: [entries[0]] })
})

test('system and external installations only match their own source and scope', () => {
  const system = { key: 'system', skill: plugin, scope: 'system' as const }
  const systemPin = { scope: 'system' as const, source: 'system' as const, skillCode: plugin.id }
  expect(matchesEffectiveInstallation(system, systemPin, '102')).toBe(true)
  expect(matchesEffectiveInstallation(system, { ...systemPin, skillCode: 'other' }, '102')).toBe(false)
  const repository = { itemId: '201', version: 2, commit: installation.commit, sourceName: '仓库',
    sourceCode: 'custom', authorName: null, installedAt: installation.installedAt, title: plugin.name, summary: plugin.summary }
  const external = { key: 'external', skill: plugin, scope: 'user' as const, repository }
  const pin = { scope: 'user' as const, source: 'repository' as const, itemId: '201', version: 2,
    skillCode: plugin.id, commit: installation.commit }
  expect(matchesEffectiveInstallation(external, pin, '102')).toBe(true)
  expect(matchesEffectiveInstallation(external, { ...pin, itemId: '202' }, '102')).toBe(false)
  expect(matchesEffectiveInstallation(external, { ...pin, version: 1 }, '102')).toBe(false)
})
