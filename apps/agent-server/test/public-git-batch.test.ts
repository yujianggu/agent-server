import { execFileSync, spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi, type TestContext } from 'vitest'
import { ManagedSkillGit } from '../src/modules/managed-skills/git-repository.js'

vi.mock('node:child_process', { spy: true })

async function setup(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'public-batch-'))
  t.onTestFinished(() => rm(root, { recursive: true, force: true }))
  const remote = join(root, 'market.git')
  execFileSync('git', ['init', '--bare', '--quiet', remote])
  const git = (...args: string[]) => execFileSync('git', ['--git-dir', remote, ...args], { encoding: 'utf8' }).trim()
  const repo = new ManagedSkillGit({ remote, workspaceRoot: join(root, 'work') })
  return { git, repo }
}

test('bulk import uses bounded Git calls and preserves external trees byte for byte', async t => {
  const { git, repo } = await setup(t)
  const data = Buffer.from('\0\ndone\nreset refs/heads/injected\n')
  const changes = Array.from({ length: 10 }, (_, i) => ({
    skillCode: 'example-' + i,
    files: {
      directories: ['empty/empty', 'nested', 'other'],
      files: [
        { path: 'SKILL.md', content: Buffer.from('example ' + i).toString('base64') },
        { path: 'nested/多 语言".bin', content: data.toString('base64'), executable: true },
        { path: 'nested/.gitkeep', content: '' },
        { path: 'other/data', content: 'AP8=' },
      ],
    },
  }))
  vi.mocked(spawn).mockClear()
  const head = await repo.syncExternal('demo', '1', null, changes)
  const calls = vi.mocked(spawn).mock.calls.length
  expect(git('for-each-ref', '--format=%(refname)')).toBe('refs/heads/external/demo')
  // The original per-file implementation produced this exact root tree.
  expect(git('rev-parse', head + '^{tree}')).toBe('fda30c26b0850fc2c8e8d42739c8bec23eca0eba')
  expect(calls).toBeLessThan(20)
  expect(await repo.syncExternal('demo', '2', head, changes)).toBe(head)
}, 60_000)

test('blob marks stay associated with their plugin across import batches', async t => {
  const { git, repo } = await setup(t)
  const changes = Array.from({ length: 5 }, (_, i) => ({
    kind: 'plugin' as const,
    skillCode: 'plugin-' + i,
    files: {
      directories: [],
      files: Array.from({ length: 820 }, (_, j) => ({
        path: j === 0 ? '.codex-plugin/plugin.json' : 'assets/file-' + j,
        content: Buffer.from(i + '-' + j).toString('base64'),
      })),
    },
  }))
  const head = await repo.syncExternal('demo', '1', null, changes)
  expect(git('show', head + ':plugins/plugin-4/assets/file-815')).toBe('4-815')
  expect(git('show', head + ':plugins/plugin-4/assets/file-816')).toBe('4-816')
  expect(git('show', head + ':plugins/plugin-4/assets/file-819')).toBe('4-819')
}, 60_000)
