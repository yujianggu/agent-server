import { skillSourceFileType, type SkillSourceFile, type SkillSources } from './skill-sources'

interface WireSkillFiles {
  directories: string[]
  files: { path: string; content: string; executable?: boolean }[]
}

export function decodeManagedSkillSources(id: string, snapshot: WireSkillFiles): SkillSources {
  return {
    root: id,
    directories: snapshot.directories,
    files: snapshot.files.map(({ path, content, executable }) => ({
      path, executable,
      contents: new Blob([Uint8Array.from(atob(content), character => character.charCodeAt(0))], {
        type: skillSourceFileType(path),
      }),
    })),
  }
}

async function encodeContents(blob: Blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  for (let start = 0; start < bytes.length; start += 16_384) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 16_384))
  }
  return btoa(binary)
}

export async function encodeManagedSkillSources(sources: SkillSources): Promise<WireSkillFiles> {
  return {
    directories: [...(sources.directories ?? [])],
    files: await Promise.all(sources.files.map(async ({ path, contents, executable }) => ({ path, executable, content: await encodeContents(contents) }))),
  }
}

export type SkillSourceChange = { path: string; label: '新增' | '修改' | '删除' }

export async function compareManagedSkillSources(released: SkillSources, draft: SkillSources): Promise<SkillSourceChange[]> {
  const entries = (sources: SkillSources) => new Map<string, SkillSourceFile | null>([
    ...(sources.directories ?? []).map(path => [`${path}/`, null] as const),
    ...sources.files.map(file => [file.path, file] as const),
  ])
  const before = entries(released)
  const after = entries(draft)
  const changes: SkillSourceChange[] = []
  const paths = [...new Set([...before.keys(), ...after.keys()])].sort((left, right) => left.localeCompare(right))
  await Promise.all(paths.map(async path => {
    if (!before.has(path)) { changes.push({ path, label: '新增' }); return }
    if (!after.has(path)) { changes.push({ path, label: '删除' }); return }
    const previous = before.get(path)
    const current = after.get(path)
    if (previous && current && (!!previous.executable !== !!current.executable || !await equalContents(previous.contents, current.contents))) changes.push({ path, label: '修改' })
  }))
  return changes.sort((left, right) => left.path.localeCompare(right.path))
}

async function equalContents(previous: Blob, current: Blob) {
  if (previous === current) return true
  if (previous.size !== current.size) return false
  const [left, right] = await Promise.all([previous.arrayBuffer(), current.arrayBuffer()])
  const rightBytes = new Uint8Array(right)
  return new Uint8Array(left).every((value, index) => value === rightBytes[index])
}
