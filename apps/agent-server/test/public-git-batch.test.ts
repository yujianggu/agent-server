import { execFileSync, spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { ManagedSkillGit } from '../src/modules/managed-skills/git-repository.js'

vi.mock('node:child_process', { spy: true })

test('bulk import uses bounded Git calls and preserves external trees byte for byte', async t => {
  const root = await mkdtemp(join(tmpdir(), 'public-batch-'))
  t.onTestFinished(() => rm(root, { recursive: true, force: true }))
  const remote = join(root, 'market.git')
  execFileSync('git', ['init', '--bare', '--quiet', remote])
  const git = (...args: string[]) => execFileSync('git', ['--git-dir', remote, ...args], { encoding: 'utf8' }).trim()
  const repo = new ManagedSkillGit({ remote, workspaceRoot: join(root, 'work') })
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
  expect(git('rev-parse', head + '^{tree}')).toBe('fda30c26b0850fc2c8e8d42739c8bec23eca0eba')
  expect(calls).toBeLessThan(20)
  expect(await repo.syncExternal('demo', '2', head, changes)).toBe(head)
}, 60_000)
