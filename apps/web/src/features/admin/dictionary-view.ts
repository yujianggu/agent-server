import type { DataDictionaryDetail } from '@agent-server/protocol'

type DictionaryValue = DataDictionaryDetail['values'][number]

export type DictionaryRow = {
  entry: DictionaryValue
  hasChildren: boolean
  expanded: boolean
}

export function dictionaryRows(
  values: readonly DictionaryValue[],
  collapsed: ReadonlySet<string>,
  search: string,
): DictionaryRow[] {
  const query = search.trim().toLowerCase()
  const matches = (value: DictionaryValue) =>
    value.code.toLowerCase().includes(query) || value.name.toLowerCase().includes(query)
  const siblings = new Map<string | null, DictionaryValue[]>()
  const ordered = [...values].sort((a, b) => a.sortOrder - b.sortOrder || a.code.localeCompare(b.code))
  for (const entry of ordered) {
    const group = siblings.get(entry.parentCode)
    if (group) group.push(entry)
    else siblings.set(entry.parentCode, [entry])
  }

  return (siblings.get(null) ?? []).flatMap(entry => {
    const children = siblings.get(entry.code) ?? []
    const matched = matches(entry)
    const visibleChildren = matched ? children : children.filter(matches)
    if (!matched && !visibleChildren.length) return []
    const expanded = Boolean(query) || !collapsed.has(entry.code)
    return [
      { entry, hasChildren: children.length > 0, expanded },
      ...(expanded ? visibleChildren.map(child => ({ entry: child, hasChildren: false, expanded: false })) : []),
    ]
  })
}
