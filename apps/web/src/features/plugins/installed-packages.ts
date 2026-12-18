import type { ManagedSkill, ManagedSkillInstallation, RepositorySkillInstallation, SystemSkillInstallation, effectiveSkillInstallationsSchema } from '@agent-server/protocol'

type EffectivePin = ReturnType<typeof effectiveSkillInstallationsSchema.parse>['items'][number]

export type PluginInstallation = {
  name: string
  managed?: ManagedSkillInstallation
  repository?: RepositorySkillInstallation
  projectName?: string
}

export const scopeLabels = { all: '全部', user: '个人', project: '项目', system: '系统' } as const
export type Scope = keyof typeof scopeLabels
export const scopeOptions = (Object.keys(scopeLabels) as Scope[]).map(value => ({ value, label: scopeLabels[value] }))

export interface InstalledEntry {
  key: string
  scope: Exclude<Scope, 'all'>
  skill: ManagedSkill
  system?: SystemSkillInstallation
  managed?: ManagedSkillInstallation
  repository?: RepositorySkillInstallation
  projectName?: string
  provided?: 'system' | 'plugin'
  plugin?: PluginInstallation & { path: string }
}

type Installation = ManagedSkillInstallation | RepositorySkillInstallation

export function repositoryEntry(repository: RepositorySkillInstallation): InstalledEntry {
  const { projectId, itemId, projectName, pluginCode, skillCode, title, summary, authorName } = repository
  return {
    key: 'repository/' + (projectId ?? 'user') + '/' + itemId,
    scope: projectId ? 'project' : 'user', projectName, repository,
    skill: { id: pluginCode ?? skillCode ?? itemId, name: title, summary, authorName: authorName ?? undefined },
  }
}

export function withRefreshedInstallation(list: { items: RepositorySkillInstallation[] },
  previous: RepositorySkillInstallation, next: RepositorySkillInstallation) {
  return { items: list.items.map(row =>
    row.projectId === previous.projectId && row.itemId === previous.itemId && row.commit === previous.commit
      ? { ...next, projectName: next.projectName ?? row.projectName } : row) }
}

// While the directory is reloading it can still contain the pre-upgrade version.
export function withoutRemovedInstallation<T extends Installation>(list: { items: T[] }, removed: Installation, previousCommit?: string) {
  return { items: list.items.filter(row => {
    if (row.projectId !== removed.projectId || (row.commit !== removed.commit && row.commit !== previousCommit)) return true
    if ('itemId' in removed) return !('itemId' in row) || row.itemId !== removed.itemId
    return !('skill' in row) || row.skill.id !== removed.skill.id || row.source !== removed.source
  }) }
}

export function groupByProject(entries: InstalledEntry[]) {
  const groups = new Map<string, { name: string; entries: InstalledEntry[] }>()
  for (const entry of entries) {
    const id = entry.managed?.projectId ?? entry.repository?.projectId ?? entry.plugin?.managed?.projectId ?? entry.plugin?.repository?.projectId
    if (!id) continue
    const group = groups.get(id)
    if (group) group.entries.push(entry)
    else groups.set(id, { name: entry.projectName || id, entries: [entry] })
  }
  return groups
}

export function pluginSkillEntries(installations: PluginInstallation[]) {
  return installations.flatMap(plugin => {
    const row = plugin.managed ?? plugin.repository
    const code = plugin.managed?.skill.id ?? plugin.repository?.pluginCode ?? plugin.repository?.itemId
    return (row?.pluginSkills ?? []).map(({ id, path }) => ({
      key: JSON.stringify(['plugin', row?.projectId, row?.commit, plugin.repository?.itemId, code, path]),
      scope: row?.projectId ? 'project' as const : 'user' as const,
      projectName: plugin.projectName, provided: 'plugin' as const,
      plugin: { ...plugin, path },
      skill: { id: code + '/' + id, name: id, summary: '来自插件「' + plugin.name + '」' },
    }))
  })
}

export function matchesEffectiveInstallation(entry: InstalledEntry, pin: EffectivePin, projectId: string) {
  if (pin.scope !== entry.scope) return false
  if (pin.scope === 'project' && (pin.projectId !== projectId ||
    (entry.managed?.projectId ?? entry.repository?.projectId) !== projectId)) return false
  if (pin.source === 'system') return entry.skill.id === pin.skillCode && entry.system?.revision === pin.revision
  if (pin.source === 'repository') return entry.repository?.itemId === pin.itemId &&
    entry.repository.commit === pin.commit && entry.repository.version === pin.version
  return entry.skill.id === pin.skillCode && entry.managed?.source === pin.source &&
    entry.managed.commit === pin.commit && entry.managed.version === pin.version
}
