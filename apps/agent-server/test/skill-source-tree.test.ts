import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, test, vi } from 'vitest'
import * as checkout from '../src/modules/managed-skills/installed-checkout.js'
import { verifySkillTrees } from '../src/modules/managed-skills/skill-source-tree.js'

test('500 selected versions are verified in bounded Git batches, with retry only for oversized output', async t => {
  const root = await mkdtemp(join(tmpdir(), 'skill-source-batch-'))
  const read = vi.spyOn(checkout, 'readCheckoutGit')
  t.onTestFinished(async () => {
    read.mockRestore()
    await rm(root, { recursive: true, force: true })
  })
  const entries = Array.from({ length: 500 }, (_, i) => {
    const skillCode = 'notes-' + i
    return { path: 'alice/mine/' + skillCode + '/v1', reference: {
      skillCode, source: 'mine', skillId: String(i + 1), version: 1, sourceCommit: 'a'.repeat(40),
    } }
  })
  for (let start = 0; start < entries.length; start += 16) {
    await Promise.all(entries.slice(start, start + 16).map(async ({ path, reference }) => {
      const directory = join(root, path)
      await mkdir(directory, { recursive: true, mode: 0o700 })
      await writeFile(join(directory, 'SKILL.md'), '---\nname: ' + reference.skillCode + '\ndescription: Test\n---\nBody.')
    }))
  }
  const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim()
  git('init', '--quiet', '--template=', '--object-format=sha1')
  git('add', 'alice')
  const tree = git('write-tree')
  await verifySkillTrees(root, tree, entries)
  expect(read).toHaveBeenCalledTimes(8)
  read.mockClear()
  read.mockRejectedValueOnce(Object.assign(new Error('large output'), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' }))
  await verifySkillTrees(root, tree, entries.slice(0, 2))
  expect(read).toHaveBeenCalledTimes(3)
})
