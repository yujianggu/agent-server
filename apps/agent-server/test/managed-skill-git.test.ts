import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { GitSkillConflict, GitSkillInvalid, GitSkillUnavailable, ManagedSkillGit } from '../src/modules/managed-skills/git-repository.js'

const draft = 'draft/01'
const authorPath = 'skills/workspace/author/meeting-notes'
const secondPath = 'skills/workspace/member/review'
const marketPath = 'skills/workspace/meeting-notes'

function sources(text: string) {
  return {
    directories: ['agents', 'references'],
    files: [
      { path: 'SKILL.md', content: Buffer.from(text).toString('base64') },
      { path: 'assets/example.bin', content: 'AP8=' },
    ],
  }
}

describe('managed skill Git storage', () => {
  let directory: string
  let remote: string
  let repository: ManagedSkillGit

  function git(...args: string[]) {
    return execFileSync('git', [`--git-dir=${remote}`, ...args], { encoding: 'utf8' }).trim()
  }

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'managed-skill-git-'))
    remote = join(directory, 'remote.git')
    execFileSync('git', ['init', '--bare', '--quiet', remote])
    repository = new ManagedSkillGit({ remote, cacheDirectory: join(directory, 'cache') })
  })

  afterEach(async () => { await rm(directory, { recursive: true, force: true }) })

  it('round trips a skill, empty directories, binary assets and immutable versions', async () => {
    expect(await repository.read(draft, authorPath)).toEqual({ commit: null, directories: [], files: [] })
    const first = await repository.write(draft, authorPath, null, sources('first'), 'Initialize skill')
    expect(await repository.read(draft, authorPath)).toEqual(first)
    expect(first.directories).toEqual(['agents', 'assets', 'references'])
    expect(first.files).toHaveLength(2)
    expect(git('ls-tree', '-r', '--name-only', `${draft}:${authorPath}`)).toContain('agents/.gitkeep')

    const second = await repository.write(draft, authorPath, first.commit, sources('second'), 'Save skill')
    expect(second.commit).not.toBe(first.commit)
    expect(await repository.read(draft, authorPath, first.commit!)).toEqual(first)
  })

  it('accepts other skill updates and rejects stale writes to the same skill directory', async () => {
    const first = await repository.write(draft, authorPath, null, sources('first'), 'Initialize skill')
    await repository.write(draft, secondPath, null, sources('second member'), 'Initialize other skill')
    expect(await repository.read(draft, authorPath)).toEqual(first)
    const updated = await repository.write(draft, authorPath, first.commit, sources('updated'), 'Save skill')
    expect(updated.files).toEqual(sources('updated').files)
    expect((await repository.read(draft, secondPath)).files).toEqual(sources('second member').files)
    await expect(repository.write(draft, authorPath, first.commit, sources('stale'), 'Save stale draft')).rejects.toBeInstanceOf(GitSkillConflict)
  })

  it('keeps market history separate and pins reads to commits on the requested branch', async () => {
    const draftVersion = await repository.write(draft, authorPath, null, sources('first'), 'Initialize skill')
    const publication = await repository.publish(draft, authorPath, draftVersion.commit!, marketPath, null, 'Publish skill')
    expect(publication.files).toEqual(draftVersion.files)
    expect(git('rev-parse', `market:${marketPath}`)).toBe(git('rev-parse', `${draft}:${authorPath}`))
    expect(git('rev-list', '--count', 'market')).toBe('1')
    expect(git('ls-tree', '-r', '--name-only', 'market')).not.toContain('author/')
    await expect(repository.read('market', marketPath, draftVersion.commit!)).rejects.toBeInstanceOf(GitSkillInvalid)

    const newer = await repository.write(draft, authorPath, draftVersion.commit, sources('next draft'), 'Edit draft')
    expect(newer.commit).not.toBe(draftVersion.commit)
    expect(await repository.read('market', marketPath)).toEqual(publication)
  })

  it('rejects out-of-scope and colliding paths before writing', async () => {
    await expect(repository.write('market', authorPath, null, sources('x'), 'Invalid target')).rejects.toBeInstanceOf(GitSkillInvalid)
    await expect(repository.read(draft, 'skills/workspace/author/../review')).rejects.toBeInstanceOf(GitSkillInvalid)
    await expect(repository.read('main', authorPath)).rejects.toBeInstanceOf(GitSkillInvalid)
    for (const path of ['../other/SKILL.md', '.git/config', 'skill.md', 'references']) {
      const bundle = sources('draft')
      bundle.files.push({ path, content: 'YQ==' })
      await expect(repository.write(draft, authorPath, null, bundle, 'Invalid bundle')).rejects.toBeInstanceOf(GitSkillInvalid)
    }
    expect(await repository.read(draft, authorPath)).toEqual({ commit: null, directories: [], files: [] })
  })

  it('preserves the exact spelling of encoded workspace and user identities', async () => {
    const firstPath = 'skills/~V1NfMQ/~YQ/meeting-notes'
    const secondPath = 'skills/~V1NfMQ/~yQ/meeting-notes'
    const first = await repository.write(draft, firstPath, null, sources('A'), 'Save A')
    const second = await repository.write(draft, secondPath, null, sources('B'), 'Save B')
    expect(await repository.read(draft, firstPath)).toEqual(first)
    expect(await repository.read(draft, secondPath)).toEqual(second)
  })

  it('recovers concurrent writes to unrelated skills across caches', async () => {
    const other = new ManagedSkillGit({ remote, cacheDirectory: join(directory, 'second-cache') })
    const first = await repository.write(draft, authorPath, null, sources('first'), 'Initialize skill')
    await Promise.all([
      repository.write(draft, authorPath, first.commit, sources('update A'), 'Update skill'),
      other.write(draft, secondPath, null, sources('update B'), 'Initialize other skill'),
    ])
    expect((await repository.read(draft, authorPath)).files).toEqual(sources('update A').files)
    expect((await repository.read(draft, secondPath)).files).toEqual(sources('update B').files)
  })

  it('reports unavailable repositories without throwing command output', async () => {
    const unavailable = new ManagedSkillGit({ remote: join(directory, 'missing'), cacheDirectory: join(directory, 'offline-cache') })
    await expect(unavailable.read('market', marketPath)).rejects.toBeInstanceOf(GitSkillUnavailable)
  })

  it('keeps published history unchanged when a remote refuses a push', async () => {
    const draftVersion = await repository.write(draft, authorPath, null, sources('first'), 'Initialize skill')
    const publication = await repository.publish(draft, authorPath, draftVersion.commit!, marketPath, null, 'Publish skill')
    const newer = await repository.write(draft, authorPath, draftVersion.commit, sources('next draft'), 'Save draft')
    git('config', 'receive.denyCurrentBranch', 'refuse')
    git('symbolic-ref', 'HEAD', 'refs/heads/market')
    git('config', 'core.bare', 'false')
    await expect(repository.publish(draft, authorPath, newer.commit!, marketPath, publication.commit, 'Publish update'))
      .rejects.toBeInstanceOf(GitSkillUnavailable)
    expect(git('rev-parse', 'market')).toBe(publication.commit)
  })
})
