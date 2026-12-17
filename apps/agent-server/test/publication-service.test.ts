import { expect, test, vi } from 'vitest'
import { createManagedPluginService } from '../src/modules/managed-plugins/service.js'
import { validateManagedPlugin } from '../src/modules/managed-plugins/validate-source.js'
import { GitSkillCredentialRejected, GitSkillUnavailable } from '../src/modules/managed-skills/git-repository.js'
import type { MirrorVersion } from '../src/modules/managed-skills/repository.js'
import { createManagedSkillService, type ManagedSkills } from '../src/modules/managed-skills/service.js'
import { publicError } from '../src/transport/http/boundary.js'

const metadata = { name: 'Review', summary: 'Weekly review' }
const id = 'weekly-review'
const version = { ...metadata, version: 1, commit: 'a'.repeat(40), createdAt: '2026-12-16T00:00:00.000Z' }
const marketCommit = 'b'.repeat(40)
const remote = 'https://git.example.org/fixtures/packages.git'
const file = (path: string, text: string) => ({ path, content: Buffer.from(text).toString('base64') })

function fixture(kind: 'skill' | 'plugin' = 'skill') {
  const owned = { ...metadata, id, workId: '12', draftBranch: 'draft/shared',
    draftPath: kind + 's/author/' + id, marketPath: kind + 's/' + id }
  const source = { directories: [], files: [
    file(kind === 'skill' ? 'SKILL.md' : 'skills/review/SKILL.md',
      '---\nname: ' + (kind === 'skill' ? id : 'review') + '\ndescription: Review data\n---\nReview.'),
    ...(kind === 'plugin' ? [file('.codex-plugin/plugin.json', JSON.stringify({ name: id, version: '1.0.0', skills: './skills/' }))] : []),
  ] }
  const plugin = kind === 'plugin' ? validateManagedPlugin(id, source, true) : undefined
  const read = vi.fn(async (_branch: string, _path: string, commit?: string) => ({ ...source, commit: commit ?? null }))
  const unexpected = async (): Promise<never> => { throw new Error('Unexpected write') }
  const publish = vi.fn(unexpected)
  const beforePush = vi.fn(async () => {})
  const git = { read, publish, write: unexpected, removeDraft: unexpected, archive: unexpected, remote }
  const recover = (binding = remote, packageDigest = plugin?.packageDigest, recordedCommit = marketCommit) => {
    const repository = {
      async recoverPublications(mirror: MirrorVersion) {
        const fixedVersion = { ...version, packageVersion: plugin?.packageVersion, packageDigest }
        const result = await mirror(owned, fixedVersion, beforePush, 'publication-request', recordedCommit, binding)
        expect(result).toBe(marketCommit)
      },
    } as ManagedSkills['repository']
    const service = kind === 'skill' ? createManagedSkillService({ git, repository }) : createManagedPluginService({ git, repository })
    return service.recoverPublications()
  }
  return { recover, read, publish, beforePush, owned }
}

for (const kind of ['skill', 'plugin'] as const) {
  test(kind + ' recovery revalidates both exact commits without pushing or using the branch head', async () => {
    const { recover, read, publish, beforePush, owned } = fixture(kind)
    await recover()
    expect(read.mock.calls).toEqual([
      [owned.draftBranch, owned.draftPath, version.commit], ['market/shared', owned.marketPath, marketCommit],
    ])
    expect(beforePush).not.toHaveBeenCalled()
    expect(publish).not.toHaveBeenCalled()
    read.mockResolvedValueOnce({ commit: version.commit, files: [], directories: [] })
    await expect(recover()).rejects.toMatchObject({ code: kind.toUpperCase() + '_SOURCE_CONFLICT' })
    expect(publish).not.toHaveBeenCalled()
  })
}

test('recovery rejects a plugin whose recorded package digest differs from the verified tree', async () => {
  const { recover } = fixture('plugin')
  await expect(recover(remote, '0'.repeat(64))).rejects.toMatchObject({ code: 'PLUGIN_SOURCE_CONFLICT' })
})

test('a corrupt recorded market commit cannot trigger a fresh Git write', async () => {
  const { recover, read, publish } = fixture()
  await expect(recover(remote, undefined, '')).rejects.toMatchObject({ code: 'SKILL_SOURCE_INVALID' })
  expect(read).not.toHaveBeenCalled()
  expect(publish).not.toHaveBeenCalled()
})

test('publication conflicts and terminal failures have distinct public messages', () => {
  expect(publicError('PUBLICATION_IN_PROGRESS', 'pending').message).toContain('发布中')
  expect(publicError('PUBLICATION_FAILED', 'failed').message).toContain('发布失败')
})

test('recovery rejects a changed remote before Git and distinguishes credential rejection from temporary failure', async () => {
  const { recover, read } = fixture()
  await expect(recover('https://git.example.org/fixtures/other.git')).rejects.toMatchObject({ code: 'MARKET_ITEM_CHANGED' })
  expect(read).not.toHaveBeenCalled()
  read.mockRejectedValueOnce(new GitSkillCredentialRejected())
  await expect(recover()).rejects.toMatchObject({ code: 'MARKET_GIT_CREDENTIAL_INVALID', status: 409 })
  expect(publicError('MARKET_GIT_CREDENTIAL_INVALID', 'request-id').message).toMatch(/解密.*拒绝/)
  read.mockRejectedValueOnce(new GitSkillUnavailable())
  await expect(recover()).rejects.toMatchObject({ code: 'SKILL_GIT_UNAVAILABLE', status: 503 })
})
