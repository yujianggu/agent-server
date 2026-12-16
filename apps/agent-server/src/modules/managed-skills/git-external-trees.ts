type File = { name: string; content: Buffer; executable?: boolean }
export type Folder = Map<string, File | { name: string; children: Folder }>
type Git = (args: string[], input: Buffer | string) => Promise<Buffer>

function objectIds(output: Buffer, expected: number) {
  const ids = output.toString('utf8').trimEnd().split('\n')
  if (ids.length !== expected || ids.some(id => !/^[a-f0-9]{40}$/.test(id))) {
    throw new Error('Unexpected Git object list')
  }
  return ids
}

// Only send blob records. Literal byte counts isolate arbitrary binary content from
// the fast-import command stream. Paths, refs and commit messages never enter it.
async function writeBlobs(git: Git, files: File[]) {
  const blobs = new Map<File, string>()
  for (let start = 0; start < files.length;) {
    const input: Buffer[] = []
    let bytes = 0
    let count = 0
    while (start + count < files.length && bytes < 8 * 1024 * 1024 && count < 4096) {
      const { content } = files[start + count]!
      const mark = ':' + ++count
      input.push(Buffer.from(`blob\nmark ${mark}\ndata ${content.length}\n`), content, Buffer.from(`\nget-mark ${mark}\n`))
      bytes += content.length
    }
    input.push(Buffer.from('done\n'))
    const output = await git(['fast-import', '--quiet', '--done'], Buffer.concat(input))
    objectIds(output, count).forEach((id, i) => blobs.set(files[start + i]!, id))
    start += count
  }
  return blobs
}

// The input folders have already passed fileTree validation. Batch one depth at
// a time so each child is available before its parent, including real empty trees.
export async function writeExternalTrees(git: Git, roots: Map<string, Folder>) {
  const levels: Folder[][] = []
  const files: File[] = []
  function collect(folder: Folder, depth: number) {
    const level = levels[depth] ??= []
    level.push(folder)
    for (const node of folder.values()) {
      if ('children' in node) collect(node.children, depth + 1)
      else files.push(node)
    }
  }
  for (const root of roots.values()) collect(root, 0)
  const blobs = await writeBlobs(git, files)
  const trees = new Map<Folder, string>()
  for (const level of levels.reverse()) {
    const input: string[] = []
    for (const folder of level) {
      for (const node of folder.values()) {
        const entry = 'children' in node
          ? '040000 tree ' + trees.get(node.children)
          : (node.executable ? '100755' : '100644') + ' blob ' + blobs.get(node)
        input.push(entry + '\t' + node.name + '\0')
      }
      input.push('\0')
    }
    const output = await git(['mktree', '-z', '--batch'], input.join(''))
    objectIds(output, level.length).forEach((id, i) => trees.set(level[i]!, id))
  }
  return new Map([...roots].map(([name, folder]) => [name, trees.get(folder)!]))
}
