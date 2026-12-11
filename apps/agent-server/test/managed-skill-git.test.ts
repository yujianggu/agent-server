import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { GitSkillConflict, GitSkillInvalid, GitSkillUnavailable, ManagedSkillGit, installedSkillPath } from '../src/modules/managed-skills/git-repository.js'
import { openManagedGit } from '../src/modules/managed-skills/runtime.js'

const draft = 'draft/v67'
const authorPath = 'skills/author/meeting-notes'
const secondPath = 'skills/member/review'
const marketPath = 'skills/meeting-notes'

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

  it('materializes immutable installations on a separate orphan branch and prunes only unreferenced directories', async () => {
    const path = installedSkillPath('user-a', 'weekly-report', 'v2')
    expect(path).toBe('users/user-a/weekly-report/v2/weekly-report')
    const old = installedSkillPath('user-a', 'weekly-report', 'v1')
    const source = { ...sources('ready'), files: [...sources('ready').files, { path: 'bin/run', content: 'Z28=', executable: true }] }
    const approved = await repository.write(draft, authorPath, null, source, 'Approve')
    await repository.removeInstalled(path)
    expect(git('branch', '--list', 'installed-v67')).toBe('')
    await repository.ensureInstalled(path, approved)
    expect(git('rev-parse', 'installed-v67:' + path)).toBe(git('rev-parse', draft + ':' + authorPath))
    const first = git('rev-parse', 'installed-v67')
    expect(git('rev-list', '--count', 'installed-v67')).toBe('1')
    await repository.ensureInstalled(path, source)
    await expect(repository.ensureInstalled(path, sources('different'))).rejects.toBeInstanceOf(GitSkillConflict)
    expect(git('rev-parse', 'installed-v67')).toBe(first)
    await repository.ensureInstalled(old, sources('previous'))
    await repository.removeInstalled(path)
    expect(git('ls-tree', 'installed-v67:users/user-a/weekly-report', '--name-only')).toBe('v1')
    const removed = git('rev-parse', 'installed-v67')
    await repository.removeInstalled(path)
    expect(git('rev-parse', 'installed-v67')).toBe(removed)
    await repository.removeInstalled(old)
    expect(git('ls-tree', 'installed-v67')).toBe('')
  })

  it('retains parallel installations across separate caches, including immutable repository snapshots', async () => {
    const other = new ManagedSkillGit({ remote, cacheDirectory: join(directory, 'second-cache') })
    const key = 'repo_62a37a6b-a17b-4dc6-9e87-497641ca3ce3'
    const repo = installedSkillPath('a', key, 'f'.repeat(64))
    expect(installedSkillPath('a', 'repo_' + key.slice(5).toUpperCase(), 'f'.repeat(64))).toBe(repo)
    const managed = installedSkillPath('b', 'test', 'v3')
    await Promise.all([repository.ensureInstalled(repo, sources('repo')), other.ensureInstalled(managed, sources('managed'))])
    expect(git('show', 'installed-v67:' + repo + '/SKILL.md')).toBe('repo')
    expect(git('show', 'installed-v67:' + managed + '/SKILL.md')).toBe('managed')
    await Promise.all([repository.removeInstalled(repo), other.removeInstalled(managed)])
    expect(git('ls-tree', 'installed-v67')).toBe('')
  })

  it('retains large external directory snapshots and their original .gitkeep file contents', async () => {
    const key = 'repo_62a37a6b-a17b-4dc6-9e87-497641ca3ce3'
    const path = installedSkillPath('member', key, 'f'.repeat(40))
    const source = {
      directories: ['examples'],
      files: [{ path: 'SKILL.md', content: 'Z28=' }, { path: 'examples/.gitkeep', content: 'a2VlcA==' },
        ...Array.from({ length: 220 }, (_, i) => ({ path: 'examples/' + i, content: '' }))],
    }
    await repository.ensureInstalled(path, source)
    expect(git('show', 'installed-v67:' + path + '/examples/.gitkeep')).toBe('keep')
    expect(git('ls-tree', '-r', '--name-only', 'installed-v67:' + path).split('\n')).toHaveLength(222)
  })

  it('rejects non-canonical installed paths and incomplete versions', async () => {
    const good = installedSkillPath('a', 'test', 'v1')
    await expect(repository.ensureInstalled(good, { files: [], directories: [] })).rejects.toBeInstanceOf(GitSkillInvalid)
    for (const path of [good + '/..', good.replace('v1', 'v0'), good.replace('users', 'plugins'),
      good.replace('users/a/', 'users/../'), good + '-wrong']) {
      await expect(repository.removeInstalled(path)).rejects.toBeInstanceOf(GitSkillInvalid)
    }
    expect(() => installedSkillPath('a', '../test', 'v1')).toThrow()
    expect(() => installedSkillPath('a', 'test', 'f'.repeat(40))).toThrow()
    expect(git('branch', '--list', 'installed-v67')).toBe('')
  })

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
    expect(git('rev-parse', `market-v67:${marketPath}`)).toBe(git('rev-parse', `${draft}:${authorPath}`))
    expect(git('rev-list', '--count', 'market-v67')).toBe('1')
    expect(git('ls-tree', '-r', '--name-only', 'market-v67')).not.toContain('author/')
    await expect(repository.read('market-v67', marketPath, draftVersion.commit!)).rejects.toBeInstanceOf(GitSkillInvalid)

    const newer = await repository.write(draft, authorPath, draftVersion.commit, sources('next draft'), 'Edit draft')
    expect(newer.commit).not.toBe(draftVersion.commit)
    expect(await repository.read('market-v67', marketPath)).toEqual(publication)
  })

  it('leaves v66 draft, market and installation refs untouched on a shared remote', async () => {
    const archived = await repository.write('draft/v67-02', authorPath, null, sources('archived content'), 'Archive fixture')
    const oldRefs = ['draft/01', 'draft/02', 'market', 'installed']
    for (const ref of oldRefs) git('update-ref', 'refs/heads/' + ref, archived.commit!)
    git('update-ref', '-d', 'refs/heads/draft/v67-02')
    const storage = { storageDirectory: directory, remote, initializeRemote: false, protectedPaths: [] }
    const active = (await openManagedGit(storage))!
    await active.prepareSharedDraft()
    await expect(active.read('draft/01', authorPath)).rejects.toBeInstanceOf(GitSkillInvalid)
    await expect(active.read(draft, authorPath, archived.commit!)).rejects.toBeInstanceOf(GitSkillInvalid)
    await expect(active.read('market-v67', marketPath)).resolves.toMatchObject({ commit: null })
    const written = await active.write(draft, authorPath, null, sources('new content'), 'Create current draft')
    expect(written.commit).not.toBe(archived.commit)
    for (const ref of oldRefs) expect(git('rev-parse', ref)).toBe(archived.commit)
  })

  it('consolidates legacy drafts, preserves pinned commits and retires old branches', async () => {
    const shared = await repository.write(draft, authorPath, null, sources('shared'), 'Save shared draft')
    const formerBranch = 'draft/v67-02'
    const approved = await repository.write(formerBranch, secondPath, null, sources('approved'), 'Approve old draft')
    const current = await repository.write(formerBranch, secondPath, approved.commit, sources('current'), 'Edit old draft')

    const other = new ManagedSkillGit({ remote, cacheDirectory: join(directory, 'other-cache') })
    await Promise.all([repository.consolidateDraftBranches(), other.consolidateDraftBranches()])
    expect(git('for-each-ref', '--format=%(refname:short)', 'refs/heads/draft/')).toBe(draft)
    expect(await repository.read(draft, secondPath, approved.commit!)).toEqual(approved)
    expect(await repository.read(draft, secondPath)).toEqual(current)
    expect(await repository.read(draft, authorPath)).toEqual(shared)
    const publication = await repository.publish(draft, secondPath, approved.commit!, 'skills/review', null, 'Publish approved draft')
    expect(publication.files).toEqual(approved.files)
    expect((await repository.archive(draft, secondPath, approved.commit!)).length).toBeGreaterThan(0)
    const edited = await repository.write(draft, secondPath, current.commit, sources('edited'), 'Edit shared draft')
    await repository.consolidateDraftBranches()
    expect(await repository.read(draft, secondPath)).toEqual(edited)
    expect(await repository.read(draft, secondPath, approved.commit!)).toEqual(approved)
  })

  it('prepares the shared plugin branch before the first draft read', async () => {
    const path = 'plugins/author/weekly-review'
    const draftFromOldBranch = await repository.write('draft/v67-08', path, null, sources('plugin'), 'Save plugin draft')
    const runtime = await openManagedGit({ remote, storageDirectory: directory, initializeRemote: false, protectedPaths: [] })
    expect(await runtime!.read(draft, path, draftFromOldBranch.commit!)).toEqual(draftFromOldBranch)
    expect(git('for-each-ref', '--format=%(refname:short)', 'refs/heads/draft/')).toBe(draft)
  })

  it('preserves both branch heads if they contain conflicting drafts', async () => {
    const shared = await repository.write(draft, authorPath, null, sources('shared'), 'Save shared draft')
    const formerBranch = 'draft/v67-02'
    const original = await repository.write(formerBranch, authorPath, null, sources('legacy'), 'Save old draft')

    await expect(repository.consolidateDraftBranches()).rejects.toBeInstanceOf(GitSkillConflict)
    expect(git('rev-parse', draft)).toBe(shared.commit)
    expect(git('rev-parse', formerBranch)).toBe(original.commit)
  })

  it('rejects out-of-scope and colliding paths before writing', async () => {
    await expect(repository.write('market-v67', authorPath, null, sources('x'), 'Invalid target')).rejects.toBeInstanceOf(GitSkillInvalid)
    await expect(repository.read(draft, 'skills/author/../review')).rejects.toBeInstanceOf(GitSkillInvalid)
    await expect(repository.read('main', authorPath)).rejects.toBeInstanceOf(GitSkillInvalid)
    for (const path of ['../other/SKILL.md', '.git/config', 'skill.md', 'references']) {
      const bundle = sources('draft')
      bundle.files.push({ path, content: 'YQ==' })
      await expect(repository.write(draft, authorPath, null, bundle, 'Invalid bundle')).rejects.toBeInstanceOf(GitSkillInvalid)
    }
    expect(await repository.read(draft, authorPath)).toEqual({ commit: null, directories: [], files: [] })
  })

  it('preserves the exact spelling of encoded user identities', async () => {
    const firstPath = 'skills/~YQ/meeting-notes'
    const secondPath = 'skills/~yQ/meeting-notes'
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
    await expect(unavailable.read('market-v67', marketPath)).rejects.toBeInstanceOf(GitSkillUnavailable)
  })

  it('keeps published history unchanged when a remote refuses a push', async () => {
    const draftVersion = await repository.write(draft, authorPath, null, sources('first'), 'Initialize skill')
    const publication = await repository.publish(draft, authorPath, draftVersion.commit!, marketPath, null, 'Publish skill')
    const newer = await repository.write(draft, authorPath, draftVersion.commit, sources('next draft'), 'Save draft')
    git('config', 'receive.denyCurrentBranch', 'refuse')
    git('symbolic-ref', 'HEAD', 'refs/heads/market-v67')
    git('config', 'core.bare', 'false')
    await expect(repository.publish(draft, authorPath, newer.commit!, marketPath, publication.commit, 'Publish update'))
      .rejects.toBeInstanceOf(GitSkillUnavailable)
    expect(git('rev-parse', 'market-v67')).toBe(publication.commit)
  })
})
