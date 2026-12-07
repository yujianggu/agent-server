export const directoryIcons = [
  'folder', 'briefcase', 'code', 'book', 'chart', 'sparkles',
  'rocket', 'target', 'compass', 'globe', 'users', 'megaphone',
  'palette', 'camera', 'pen-tool', 'music', 'lightbulb', 'flask',
  'layers', 'database', 'cpu', 'terminal', 'shield', 'workflow',
] as const

export type DirectoryIcon = typeof directoryIcons[number]
