import { catalog, parseSavedPlugins, type Plugin } from './catalog'

export type CustomEntry = { name: string; summary: string; endpoint?: string }
export type CustomPlugin = Plugin & { endpoint?: string }
export type Directory = { installed: string[]; custom: CustomPlugin[] }

export function pluginDirectoryKey(workspaceKey: string) {
  return 'plugin-directory.v1.' + workspaceKey
}

export function installedPlugins(directory: Directory) {
  const entries: CustomPlugin[] = [...catalog, ...directory.custom]
  return directory.installed.flatMap(id => entries.find(entry => entry.id === id) ?? [])
}

export function customPlugin(entry: CustomEntry, id: string): CustomPlugin {
  return { ...entry, id, group: '小型企业', color: '#575b68', skills: [], capabilities: [] }
}

export function readDirectory(key: string): Directory {
  const raw = localStorage.getItem(key)
  if (raw === null) return { installed: parseSavedPlugins(null), custom: [] }
  const value = JSON.parse(raw)
  if (!value || !Array.isArray(value.custom) || !Array.isArray(value.installed)) throw Error('无效的插件记录')
  const custom: CustomPlugin[] = value.custom.flatMap((item: Partial<CustomPlugin> | null) =>
    item && typeof item.id === 'string' && /^custom-[a-f0-9-]{36}$/.test(item.id)
      && typeof item.name === 'string' && typeof item.summary === 'string'
      ? [customPlugin({ name: item.name, summary: item.summary, endpoint: typeof item.endpoint === 'string' ? item.endpoint : undefined }, item.id)] : [])
  const known = new Set([...catalog, ...custom].map(({ id }) => id))
  return { custom, installed: [...new Set<string>(value.installed.filter((id: unknown) => typeof id === 'string' && known.has(id)))] }
}
