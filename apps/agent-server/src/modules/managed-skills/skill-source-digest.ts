import { createHash } from 'node:crypto'
import type { GitSkillFiles } from './git-repository.js'

// Shared by marketplace discovery and installed snapshot verification.
// Exclude the parent path and Git commit so unrelated commits and moves keep the version.
export function sourceHash({ directories, files }: GitSkillFiles) {
  const hash = createHash('sha256').update(JSON.stringify([...directories].sort()))
  const ordered = [...files].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
  for (const file of ordered) hash.update(JSON.stringify([file.path, !!file.executable, file.content]))
  return hash.digest('hex')
}

// Managed Git reads omit .gitkeep, while ensureInstalled materializes empty
// folders. Pin the exact tree the runtime should find on disk after checkout.
export function projectedSkillHash({ directories, files }: GitSkillFiles) {
  const folders = new Set(directories)
  const parents = new Set<string>()
  for (const path of [...directories, ...files.map(file => file.path)]) {
    for (let i = path.indexOf('/'); i >= 0; i = path.indexOf('/', i + 1)) {
      const parent = path.slice(0, i)
      folders.add(parent)
      parents.add(parent)
    }
  }
  const placeholders = [...folders].filter(path => !parents.has(path))
    .map(path => ({ path: path + '/.gitkeep', content: '' }))
  return sourceHash({ directories: [...folders], files: [...files, ...placeholders] })
}
