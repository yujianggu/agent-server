import { execFileSync } from 'node:child_process'
import { mkdtemp, readdir, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { unzipSync } from 'fflate'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ServiceError } from '../src/service-error.js'
import {
  GitSkillConflict, GitSkillInvalid, GitSkillUnavailable, ManagedSkillGit,
  installedSkillKey, installedSkillPath, legacyInstalledSkillPath, previousInstalledSkillPath, probeManagedRemote,
  safeSkillSegment, usernameInstalledSkillPath, verifyPublishedTree,
} from '../src/modules/managed-skills/git-repository.js'
import { sharedDraftBranch as draft } from '../src/modules/managed-skills/draft-branch.js'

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

it('rejects missing published directories, substituted revisions and mismatched publication paths', async () => {
  const draftCommit = 'a'.repeat(40)
  const marketCommit = 'b'.repeat(40)
  const read = vi.fn(async () => ({ ...sources('approved'), commit: draftCommit as string | null }))
  const verify = (path = marketPath) => verifyPublishedTree({ read }, draft, authorPath, draftCommit, path, marketCommit)
  await expect(verify('plugins/meeting-notes')).rejects.toBeInstanceOf(GitSkillInvalid)
  await expect(verify('skills/other')).rejects.toBeInstanceOf(GitSkillInvalid)
  expect(read).not.toHaveBeenCalled()
  read.mockResolvedValueOnce({ ...sources('approved'), commit: marketCommit })
  await expect(verify()).rejects.toBeInstanceOf(GitSkillConflict)
  expect(read).toHaveBeenCalledTimes(1)
  read.mockResolvedValueOnce({ ...sources('approved'), commit: draftCommit })
    .mockResolvedValueOnce({ commit: null, files: [], directories: [] })
  await expect(verify()).rejects.toBeInstanceOf(GitSkillConflict)
  expect(read).toHaveBeenLastCalledWith('market/shared', marketPath, marketCommit)
})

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
    repository = new ManagedSkillGit({ remote, workspaceRoot: join(directory, 'workspace') })
  })

  afterEach(async () => { await rm(directory, { recursive: true, force: true }) })

  it('probes an empty repository without creating branches and hides transport errors', async () => {
    await expect(probeManagedRemote(remote)).resolves.toBeUndefined()
    expect(git('for-each-ref')).toBe('')
    await expect(probeManagedRemote(join(directory, 'missing'))).rejects.toThrow(new GitSkillUnavailable().message)
    await expect(probeManagedRemote('https://user:secret@example.invalid/repo')).rejects.toBeInstanceOf(GitSkillUnavailable)
  })

  it('successful and failed temporary Git operations leave the checkout path absent', async () => {
    const root = join(directory, 'workspace')
    const draftVersion = await repository.write(draft, authorPath, null, sources('first'), 'Initialize skill')
    await expect(readdir(root)).rejects.toMatchObject({ code: 'ENOENT' })
    await repository.archive(draft, authorPath, draftVersion.commit!)
    await expect(readdir(root)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(repository.write(draft, authorPath, null, sources('other'), 'Stale')).rejects.toBeInstanceOf(GitSkillConflict)
    await expect(readdir(root)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('syncs external skills atomically and keeps executable files and empty directories pinned to each commit', async () => {
    const branch = 'external/team-a'
    const code = '团队/记录'
    const path = 'skills/' + safeSkillSegment(code)
    const files = { directories: ['empty', 'tools'], files: [
      { path: 'SKILL.md', content: 'eA==' }, { path: 'tools/run', content: 'eQ==', executable: true },
      { path: 'tools/.gitkeep', content: 'eg==' },
    ] }
    const first = await repository.syncExternal('team-a', '1', null, [
      { skillCode: code, files }, { skillCode: 'second', files: sources('old') },
    ])
    expect(first).toMatch(/^[a-f0-9]{40}$/)
    expect(git('rev-list', '--count', branch)).toBe('1')
    expect(git('ls-tree', '--name-only', branch + ':skills').split('\n').sort()).toEqual(['second', safeSkillSegment(code)].sort())
    const pinned = await repository.read(branch, path, first!)
    expect(pinned.directories).toEqual(files.directories)
    expect(pinned.files).toEqual(expect.arrayContaining(files.files))
    expect(pinned.commit).toBe(first)
    const next = await repository.syncExternal('team-a', '2', first, [
      { skillCode: code, files: null }, { skillCode: 'third', files: sources('new') },
    ])
    expect(git('rev-parse', branch + '^')).toBe(first)
    expect(git('ls-tree', '--name-only', branch + ':skills')).toBe('second\nthird')
    expect((await repository.read(branch, 'skills/second', next!)).files).toEqual(sources('old').files)
    expect(await repository.read(branch, path, first!)).toEqual(pinned)
    expect((await repository.read(branch, path, next!)).commit).toBeNull()
  })

  it('retries external sync only for a matching task, parent and tree without adopting unrelated history', async () => {
    const change = [{ skillCode: 'notes', files: sources('first') }]
    const update = [{ skillCode: 'notes', files: sources('second') }]
    const sync = (task: string, base: string | null, changes = change) => repository.syncExternal('team', task, base, changes)
    expect(await sync('1', null, [])).toBeNull()
    expect(git('for-each-ref')).toBe('')
    const first = await sync('2', null)
    expect(await sync('2', null)).toBe(first)
    await expect(sync('2', null, update)).rejects.toBeInstanceOf(GitSkillConflict)
    await expect(sync('3', null)).rejects.toBeInstanceOf(GitSkillConflict)
    expect(await sync('3', first)).toBe(first)
    const second = await sync('4', first, update)
    expect(await sync('4', first, update)).toBe(second)
    await expect(sync('4', null, update)).rejects.toBeInstanceOf(GitSkillConflict)
    await expect(sync('5', first)).rejects.toBeInstanceOf(GitSkillConflict)
    expect(git('rev-list', '--count', 'external/team')).toBe('2')
    git('update-ref', 'refs/heads/external/other', first!)
    await expect(repository.syncExternal('other', '2', null, change)).rejects.toBeInstanceOf(GitSkillConflict)
    await expect(repository.syncExternal('other', '3', first, update)).rejects.toBeInstanceOf(GitSkillConflict)
    expect(git('rev-parse', 'external/other')).toBe(first)
  })

  it('restricts external operations to valid source branches and pinned versions', async () => {
    const change = { skillCode: 'notes', files: sources('first') }
    const invalid = GitSkillInvalid
    await expect(repository.syncExternal('../bad', '1', null, [change])).rejects.toBeInstanceOf(invalid)
    await expect(repository.syncExternal('team', '1\n2', null, [change])).rejects.toBeInstanceOf(invalid)
    await expect(repository.syncExternal('team', '1', 'short', [change])).rejects.toBeInstanceOf(invalid)
    await expect(repository.syncExternal('team', '1', null, [change, change])).rejects.toBeInstanceOf(invalid)
    await expect(repository.syncExternal('team', '1', null, [change,
      { skillCode: 'other', files: { files: [], directories: [] } }])).rejects.toBeInstanceOf(invalid)
    expect(git('for-each-ref')).toBe('')
    const head = await repository.syncExternal('team', '2', null, [change])
    await expect(repository.read('external/team', 'skills/notes')).rejects.toBeInstanceOf(invalid)
    await expect(repository.read('external/team', 'skills/notes', 'a'.repeat(40))).rejects.toBeInstanceOf(invalid)
    await expect(repository.read('external/team', 'plugins/notes', head!)).rejects.toBeInstanceOf(invalid)
    await expect(repository.read('external/team', 'skills/../notes', head!)).rejects.toBeInstanceOf(invalid)
    await expect(repository.write('external/team', 'skills/notes', head, sources('bad'), 'Invalid')).rejects.toBeInstanceOf(invalid)
    expect(git('rev-parse', 'external/team')).toBe(head)
  })

  it('accepts only one external sync based on the same branch head, even for disjoint paths', async () => {
    const second = new ManagedSkillGit({ remote, workspaceRoot: join(directory, 'second-workspace') })
    const first = await repository.syncExternal('team', '1', null, [{ skillCode: 'base', files: sources('initial') }])
    const results = await Promise.allSettled([
      repository.syncExternal('team', '2', first, [{ skillCode: 'one', files: sources('one') }]),
      second.syncExternal('team', '3', first, [{ skillCode: 'two', files: sources('two') }]),
    ])
    expect(results).toContainEqual({ status: 'fulfilled', value: git('rev-parse', 'external/team') })
    expect(results).toContainEqual({ status: 'rejected', reason: expect.any(GitSkillConflict) })
    expect(git('rev-parse', 'external/team^')).toBe(first)
  })

  it('looks up a lost external push by exact random receipt and exports a pinned archive', async () => {
    const task = '13-62a37a6b-a17b-4dc6-9e87-497641ca3ce3'
    const branch = 'external/team'
    const code = '工作报告'
    const name = safeSkillSegment(code)
    const change = { skillCode: code, files: sources('private copy') }
    expect(await repository.externalReceipt('team', task, null)).toBeNull()
    const first = await repository.syncExternal('team', task, null, [change])
    expect(await repository.externalReceipt('team', task, null)).toBe(first)
    expect(await repository.externalReceipt('team', '13', null)).toBeNull()
    expect(await repository.externalReceipt('team', task.slice(0, -1) + '4', null)).toBeNull()
    expect(await repository.externalReceipt('team', task, first)).toBeNull()
    await expect(repository.externalReceipt('team', '13-abc', null)).rejects.toBeInstanceOf(GitSkillInvalid)
    const next = await repository.syncExternal('team', '14', first, [{ skillCode: code, files: null }])
    expect(await repository.externalReceipt('team', '14', first)).toBe(next)
    expect(await repository.externalReceipt('team', task, null)).toBeNull()
    expect(git('ls-tree', branch)).toBe('')
    const archive = unzipSync(await repository.archive(branch, 'skills/' + name, first!))
    expect(Buffer.from(archive[name + '/SKILL.md']!).toString()).toBe('private copy')
    expect(archive[name + '/agents/']).toHaveLength(0)
    await expect(repository.archive(branch, 'skills/' + name, next!)).rejects.toBeInstanceOf(GitSkillInvalid)
    expect(git('rev-list', '--count', branch)).toBe('2')
  })

  it('builds versioned installation paths using actual source codes without internal IDs', () => {
    expect(installedSkillPath('alice.chen', '123', 'v1', 'mine', 'weekly-notes')).toBe('alice.chen/mine/weekly-notes/v1')
    expect(installedSkillPath('alice', '123', 'v2', 'main-office', 'notes')).toBe('alice/main-office/notes/v2')
    expect(installedSkillPath('alice', 'repo_42', 'v3', 'team-x', 'notes')).toBe('alice/team-x/notes/v3')
    expect(installedSkillKey('alice/team-x/notes/v3')).toBeNull()
    expect(safeSkillSegment('a'.repeat(128))).toBe('a'.repeat(128))
    expect(safeSkillSegment('../x')).not.toBe(safeSkillSegment('../y'))
    for (const code of ['../x', '记录', 'x--y', 'a'.repeat(129), 'A']) {
      const safe = safeSkillSegment(code)
      expect(safe).toMatch(/^~[a-f0-9]{64}$/)
      const path = installedSkillPath('alice', 'repo_42', 'v3', 'team-x', code)
      expect(path).toBe(`alice/team-x/${safe}/v3`)
      expect(installedSkillKey(path)).toBeNull()
    }
    for (const path of ['alice/../notes/v1', 'alice/team/../v1', 'alice/team/~ab/v1', 'alice/team/notes/v0', 'A/team/notes/v1']) {
      expect(() => installedSkillKey(path)).toThrow(GitSkillInvalid)
    }
    expect(() => installedSkillPath('a', 'repo_42', 'f'.repeat(40), 'team', 'test')).toThrow(GitSkillInvalid)
  })

  it('reclaims only vacant system paths under a fresh pre-push check, keeping Git history', async () => {
    const path = '_system/team/weekly-report/v1'
    const read = (revision: string) => git('show', revision + ':' + path + '/SKILL.md')
    const guard = vi.fn(async () => {})
    await repository.ensureInstalled(path, sources('old'))
    const previous = git('rev-parse', 'installed/shared')
    await expect(repository.ensureInstalled(path, sources('new'))).rejects.toBeInstanceOf(GitSkillConflict)
    guard.mockRejectedValueOnce(new ServiceError('MARKET_INSTALLATION_CHANGED', 409))
    await expect(repository.ensureInstalled(path, sources('new'), 'skill', guard, 'reclaim-system'))
      .rejects.toMatchObject({ code: 'MARKET_INSTALLATION_CHANGED' })
    expect(read('installed/shared')).toBe('old')
    await repository.ensureInstalled(path, sources('new'), 'skill', guard, 'reclaim-system')
    expect(read('installed/shared')).toBe('new')
    expect(read(previous)).toBe('old')
    const head = git('rev-parse', 'installed/shared')
    await repository.ensureInstalled(path, sources('new'), 'skill', guard, 'reclaim-system')
    expect(git('rev-parse', 'installed/shared')).not.toBe(head)
    expect(guard).toHaveBeenCalledTimes(3)
    for (const unsafe of ['alice/team/weekly-report/v1', '_system/45/weekly-report/v1']) {
      await expect(repository.ensureInstalled(unsafe, sources('new'), 'skill', guard, 'reclaim-system'))
        .rejects.toBeInstanceOf(GitSkillInvalid)
    }
    await expect(repository.ensureInstalled(path, sources('new'), 'skill', undefined, 'reclaim-system'))
      .rejects.toBeInstanceOf(GitSkillInvalid)
  })

  it('materializes immutable installations on a separate orphan branch and prunes only unreferenced directories', async () => {
    const path = installedSkillPath('user-a', '1', 'v2', 'mine', 'weekly-report')
    expect(path).toBe('user-a/mine/weekly-report/v2')
    const old = installedSkillPath('user-a', '1', 'v1', 'mine', 'weekly-report')
    const source = { ...sources('ready'), files: [...sources('ready').files, { path: 'bin/run', content: 'Z28=', executable: true }] }
    const approved = await repository.write(draft, authorPath, null, source, 'Approve')
    await repository.removeInstalled(path)
    expect(git('branch', '--list', 'installed/shared')).toBe('')
    await repository.ensureInstalled(path, approved)
    expect(git('rev-parse', 'installed/shared:' + path)).toBe(git('rev-parse', draft + ':' + authorPath))
    const first = git('rev-parse', 'installed/shared')
    expect(git('rev-list', '--count', 'installed/shared')).toBe('1')
    await repository.ensureInstalled(path, source)
    await expect(repository.ensureInstalled(path, sources('different'))).rejects.toBeInstanceOf(GitSkillConflict)
    expect(git('rev-parse', 'installed/shared')).toBe(first)
    await repository.ensureInstalled(old, sources('previous'))
    await repository.removeInstalled(path)
    expect(git('ls-tree', 'installed/shared:user-a/mine/weekly-report', '--name-only')).toBe('v1')
    const removed = git('rev-parse', 'installed/shared')
    await repository.removeInstalled(path)
    expect(git('rev-parse', 'installed/shared')).toBe(removed)
    await repository.removeInstalled(old)
    expect(git('ls-tree', 'installed/shared')).toBe('')
  })

  it('retains parallel installations across separate clients, including immutable repository snapshots', async () => {
    const other = new ManagedSkillGit({ remote, workspaceRoot: join(directory, 'second-workspace') })
    const key = 'repo_62a37a6b-a17b-4dc6-9e87-497641ca3ce3'
    const repo = previousInstalledSkillPath('a', key, 'f'.repeat(64), 'repo-git-hub', 'notes')
    expect(repo).toBe(`a/repo-git-hub/notes--${key.slice(5)}/sha-${'f'.repeat(64)}`)
    expect(installedSkillKey(repo)).toBe(key)
    expect(previousInstalledSkillPath('a', 'repo_' + key.slice(5).toUpperCase(), 'f'.repeat(64), 'repo-git-hub', 'notes')).toBe(repo)
    const managed = previousInstalledSkillPath('b', '123', 'v3', 'official', 'test')
    await Promise.all([repository.ensureInstalled(repo, sources('repo')), other.ensureInstalled(managed, sources('managed'))])
    expect(git('show', 'installed/shared:' + repo + '/SKILL.md')).toBe('repo')
    expect(git('show', 'installed/shared:' + managed + '/SKILL.md')).toBe('managed')
    await Promise.all([repository.removeInstalled(repo), other.removeInstalled(managed)])
    expect(git('ls-tree', 'installed/shared')).toBe('')
  })

  it('retains previous paths with permanent item IDs for cleanup', () => {
    const sha = 'f'.repeat(40)
    const id = '9223372036854775807'
    const mine = previousInstalledSkillPath('a.b', id, 'v2', 'mine', 'weekly-notes')
    expect(mine).toBe(`a.b/mine/weekly-notes--${id}/v2`)
    expect(installedSkillKey(mine)).toBe(id)
    expect(installedSkillKey('users/mine/notes--1/v1')).toBe('1')
    expect(previousInstalledSkillPath('a.b', id, 'v2', 'official', 'weekly-notes')).toBe(mine.replace('mine', 'official'))
    const repo = previousInstalledSkillPath('a.b', 'repo_42', sha, 'repo-example', 'weekly-notes')
    expect(repo).toBe(`a.b/repo-example/weekly-notes--42/sha-${sha}`)
    expect(installedSkillKey(repo)).toBe('repo_42')
    for (const code of ['../path', '条目', 'UPPER', 'x--y', 'a'.repeat(129), '']) {
      expect(previousInstalledSkillPath('a.b', 'repo_42', sha, 'repo-example', code)).toBe(repo.replace('weekly-notes', 'skill'))
    }
    expect(previousInstalledSkillPath('a.b', id, 'v2', 'mine', 'a'.repeat(128))).toContain('a'.repeat(128) + '--')
    expect(installedSkillKey(usernameInstalledSkillPath('a.b', 'repo_42', sha))).toBe('repo_42')
    expect(installedSkillKey(legacyInstalledSkillPath('Old_ID-1', '123', 'v1'))).toBe('123')
  })

  it('rejects malformed legacy installation keys, sources, version pins and parsed paths', () => {
    const sha = 'f'.repeat(40)
    for (const [key, version, source] of [
      ['0', 'v1', 'mine'], ['01', 'v1', 'mine'], ['abc', 'v1', 'mine'], ['9223372036854775808', 'v1', 'mine'],
      ['42', 'v1', 'repo-x'], ['42', 'v1', 'external'], ['42', 'v2147483648', 'mine'], ['repo_42', sha, 'mine'],
      ['repo_42', sha, 'repo-'], ['repo_42', sha, 'repo-X'], ['repo_42', 'v1', 'repo-x'], ['repo_42', sha, 'repo-../x'],
    ] as const) {
      expect(() => previousInstalledSkillPath('a', key, version, source, 'notes')).toThrow(GitSkillInvalid)
    }
    for (const path of [
      'users/a/mine/notes--1/v1', 'A/mine/notes--1/v1', 'a/mine/a--b--1/v1', 'a/official/--42/v1', 'a/mine/notes--01/v1',
      'a/official/../v1', 'a/mine/notes--42/v1/', 'users/a/42/v1/43', 'a/repo-x/notes--1/sha-abc',
      `a/repo-x/notes--1/${sha}`, `a/repo-x/notes--1/sha-${sha.toUpperCase()}`,
    ]) expect(() => installedSkillKey(path)).toThrow(GitSkillInvalid)
  })

  it('skips cleanup when another tree occupies a previous installation path', async () => {
    const path = usernameInstalledSkillPath('a.b', '123', 'v2')
    await repository.ensureInstalled(path, sources('other'))
    const before = git('rev-parse', 'installed/shared')
    await repository.removeInstalled(path, sources('expected'))
    expect(git('rev-parse', 'installed/shared')).toBe(before)
    expect(git('show', 'installed/shared:' + path + '/SKILL.md')).toBe('other')
    await repository.removeInstalled(path, sources('other'))
    expect(git('ls-tree', 'installed/shared')).toBe('')
  })

  it('preserves dotted login usernames for installed skills and cleans up legacy owner IDs independently', async () => {
    const current = usernameInstalledSkillPath('a.b', '123', 'v2')
    expect(current).toBe('users/a.b/123/v2/123')
    const repoKey = 'repo_62a37a6b-a17b-4dc6-9e87-497641ca3ce3'
    expect(usernameInstalledSkillPath('a.b', repoKey, 'f'.repeat(40))).toBe(`users/a.b/${repoKey}/${'f'.repeat(40)}/${repoKey}`)
    const hashed = legacyInstalledSkillPath('a.b', '123', 'v2')
    const unescaped = legacyInstalledSkillPath('Old_ID-1', '123', 'v2')
    expect(hashed).toBe('users/~LnM23I66h-9HLfVow1SCq_JXXcPl6sDFxiuP-urCyTQ/123/v2/123')
    expect(unescaped).toBe('users/Old_ID-1/123/v2/123')
    for (const path of [hashed, unescaped, current]) await repository.ensureInstalled(path, sources('ready'))
    for (const path of [hashed, unescaped]) await repository.removeInstalled(path)
    expect(git('ls-tree', 'installed/shared:users', '--name-only')).toBe('a.b')
    expect(git('show', 'installed/shared:' + current + '/SKILL.md')).toBe('ready')
    await repository.removeInstalled(current)
    expect(git('ls-tree', 'installed/shared')).toBe('')
  })

  it('rejects noncanonical usernames when constructing new installation paths', () => {
    for (const username of ['', 'A.B', 'Old_ID-1', 'a.b ', ' a.b', '..', '.hidden', 'a/b', '~legacy', 'a'.repeat(65)]) {
      expect(() => installedSkillPath(username, '123', 'v1', 'mine', 'test')).toThrow(GitSkillInvalid)
      expect(() => previousInstalledSkillPath(username, '123', 'v1', 'mine', 'test')).toThrow(GitSkillInvalid)
    }
    expect(() => legacyInstalledSkillPath('', '123', 'v1')).toThrow(GitSkillInvalid)
    expect(() => legacyInstalledSkillPath('Old_ID-1', '../test', 'v1')).toThrow(GitSkillInvalid)
  })

  it('retains large external versions and their original .gitkeep file contents', async () => {
    const key = 'repo_62a37a6b-a17b-4dc6-9e87-497641ca3ce3'
    const path = installedSkillPath('member', key, 'v2', 'demo', 'example')
    const source = {
      directories: ['examples'],
      files: [{ path: 'SKILL.md', content: 'Z28=' }, { path: 'examples/.gitkeep', content: 'a2VlcA==' },
        ...Array.from({ length: 220 }, (_, i) => ({ path: 'examples/' + i, content: '' }))],
    }
    const head = await repository.syncExternal('demo', '1', null, [{ skillCode: 'example', files: source }])
    const copy = await repository.read('external/demo', 'skills/example', head!)
    expect(copy.files).toHaveLength(222)
    await repository.ensureInstalled(path, copy)
    expect(git('show', 'installed/shared:' + path + '/examples/.gitkeep')).toBe('keep')
    expect(git('ls-tree', '-r', '--name-only', 'installed/shared:' + path).split('\n')).toHaveLength(222)
  }, 30_000)

  it('rejects non-canonical installed paths and incomplete versions', async () => {
    const good = previousInstalledSkillPath('a', '321', 'v1', 'mine', 'test')
    await expect(repository.ensureInstalled(good, { files: [], directories: [] })).rejects.toBeInstanceOf(GitSkillInvalid)
    for (const path of [good + '/..', good.replace('v1', 'v0'), good.replace('mine', 'plugins'),
      good.replace('a/', '../'), good + '-wrong']) {
      await expect(repository.removeInstalled(path)).rejects.toBeInstanceOf(GitSkillInvalid)
    }
    expect(() => previousInstalledSkillPath('a', '../test', 'v1', 'mine', 'test')).toThrow()
    expect(() => previousInstalledSkillPath('a', '321', 'f'.repeat(40), 'official', 'test')).toThrow()
    expect(git('branch', '--list', 'installed/shared')).toBe('')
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

  it('removes a draft by its last change while retaining adjacent paths, other authors and history', async () => {
    const adjacent = authorPath + '-extended'
    const otherAuthor = 'skills/member/meeting-notes'
    const first = await repository.write(draft, authorPath, null, sources('first'), 'Create draft')
    const sibling = await repository.write(draft, adjacent, null, sources('adjacent'), 'Create adjacent draft')
    const other = await repository.write(draft, otherAuthor, null, sources('member'), 'Create another draft')
    await expect(repository.removeDraft(draft, authorPath, other.commit!)).rejects.toBeInstanceOf(GitSkillConflict)
    await repository.removeDraft(draft, authorPath, first.commit!)
    expect(git('rev-parse', draft + '^')).toBe(other.commit)
    expect(await repository.read(draft, authorPath)).toMatchObject({ commit: null, files: [] })
    expect(await repository.read(draft, authorPath, first.commit!)).toEqual(first)
    expect(await repository.read(draft, adjacent)).toEqual(sibling)
    expect(await repository.read(draft, otherAuthor)).toEqual(other)
  })

  it('removes a draft idempotently and protects a recreated draft even with the same contents', async () => {
    await repository.removeDraft(draft, authorPath, 'a'.repeat(40))
    expect(git('for-each-ref')).toBe('')
    const first = await repository.write(draft, authorPath, null, sources('first'), 'Create draft')
    await repository.removeDraft(draft, authorPath, first.commit!)
    const removed = git('rev-parse', draft)
    expect(git('ls-tree', draft)).toBe('')
    await repository.removeDraft(draft, authorPath, first.commit!)
    expect(git('rev-parse', draft)).toBe(removed)
    const recreated = await repository.write(draft, authorPath, null, sources('first'), 'Recreate draft')
    await expect(repository.removeDraft(draft, authorPath, first.commit!)).rejects.toBeInstanceOf(GitSkillConflict)
    expect(await repository.read(draft, authorPath)).toEqual(recreated)
  })

  it('rejects draft removal outside canonical skill paths or without a complete commit ID', async () => {
    const commit = 'a'.repeat(40)
    for (const [branch, path, sha] of [
      ['market/shared', marketPath, commit], ['installed/shared', authorPath, commit], ['draft/v70', authorPath, commit],
      [draft, 'plugins/author/meeting-notes', commit], [draft, 'skills/../review', commit],
      [draft, 'skills/Member/review', commit], [draft, authorPath + '/', commit], [draft, authorPath + '/nested', commit],
      [draft, authorPath, ''], [draft, authorPath, 'abc123'], [draft, authorPath, commit.toUpperCase()],
    ] as const) {
      await expect(repository.removeDraft(branch, path, sha)).rejects.toBeInstanceOf(GitSkillInvalid)
    }
    expect(git('for-each-ref')).toBe('')
  })

  it('allows only one concurrent edit or removal of the same draft revision', async () => {
    const other = new ManagedSkillGit({ remote, workspaceRoot: join(directory, 'other-workspace') })
    const first = await repository.write(draft, authorPath, null, sources('first'), 'Create draft')
    const [edit, removal] = await Promise.allSettled([
      repository.write(draft, authorPath, first.commit, sources('updated'), 'Update draft'),
      other.removeDraft(draft, authorPath, first.commit!),
    ])
    const current = await repository.read(draft, authorPath)
    if (edit.status === 'fulfilled') {
      expect(removal).toMatchObject({ status: 'rejected', reason: expect.any(GitSkillConflict) })
      expect(current).toEqual(edit.value)
    } else {
      expect(edit.reason).toBeInstanceOf(GitSkillConflict)
      expect(removal.status).toBe('fulfilled')
      expect(current.commit).toBeNull()
    }
    expect(git('rev-list', '--count', draft)).toBe('2')
  })

  it('keeps market history separate and pins reads to commits on the requested branch', async () => {
    const draftVersion = await repository.write(draft, authorPath, null, sources('first'), 'Initialize skill')
    const publication = await repository.publish(draft, authorPath, draftVersion.commit!, marketPath, null, 'Publish skill')
    expect(publication.files).toEqual(draftVersion.files)
    expect(git('rev-parse', `market/shared:${marketPath}`)).toBe(git('rev-parse', `${draft}:${authorPath}`))
    expect(git('rev-list', '--count', 'market/shared')).toBe('1')
    expect(git('ls-tree', '-r', '--name-only', 'market/shared')).not.toContain('author/')
    await expect(repository.read('market/shared', marketPath, draftVersion.commit!)).rejects.toBeInstanceOf(GitSkillInvalid)

    const newer = await repository.write(draft, authorPath, draftVersion.commit, sources('next draft'), 'Edit draft')
    expect(newer.commit).not.toBe(draftVersion.commit)
    expect(await repository.read('market/shared', marketPath)).toEqual(publication)
  })

  async function independentWriter() {
    // A second path to the same bare repository bypasses the in-process branch
    // queue so the tests exercise the actual Git compare-and-swap.
    const alias = join(directory, 'other.git')
    await symlink(remote, alias, 'dir')
    return new ManagedSkillGit({ remote: alias, workspaceRoot: join(directory, 'other') })
  }

  it('allows a publication to be cancelled immediately before push without creating the branch', async () => {
    const saved = await repository.write(draft, authorPath, null, sources('first'), 'Draft')
    const cancelled = new ServiceError('FORBIDDEN', 403)
    const check = vi.fn(async () => { throw cancelled })
    await expect(repository.publish(draft, authorPath, saved.commit!, marketPath, null, 'Cancelled', check))
      .rejects.toBe(cancelled)
    expect(check).toHaveBeenCalledTimes(1)
    expect(git('for-each-ref', 'refs/heads/market/shared')).toBe('')
  })

  it('checks each real push on a branch race and reuses the same tree without another push', async () => {
    const other = await independentWriter()
    const first = await repository.write(draft, authorPath, null, sources('first'), 'Draft')
    const second = await other.write(draft, secondPath, null, sources('second'), 'Other draft')
    const check = vi.fn(async () => {})
    check.mockImplementationOnce(async () => {
      await other.publish(draft, secondPath, second.commit!, 'skills/review', null, 'Other publish')
    })
    const result = await repository.publish(draft, authorPath, first.commit!, marketPath, null, 'Publish', check)
    expect(check).toHaveBeenCalledTimes(2)
    expect(git('rev-list', '--count', 'market/shared')).toBe('2')
    const otherPublication = await repository.read('market/shared', 'skills/review')
    expect(otherPublication.files).toEqual(sources('second').files)
    const newer = await other.write(draft, secondPath, second.commit!, sources('newer'), 'Revise')
    await other.publish(draft, secondPath, newer.commit!, 'skills/review', otherPublication.commit, 'Revise publication')
    await expect(repository.publish(draft, authorPath, first.commit!, marketPath, null, 'Retry', check)).resolves.toEqual(result)
    expect(check).toHaveBeenCalledTimes(2)
    expect(git('rev-list', '--count', 'market/shared')).toBe('3')
    expect(result.commit).not.toBe(git('rev-parse', 'market/shared'))
  })

  it('does not replace a different tree published into the same directory during a push', async () => {
    const other = await independentWriter()
    const first = await repository.write(draft, authorPath, null, sources('first'), 'Draft')
    const second = await other.write(draft, authorPath, first.commit, sources('second'), 'Change')
    const check = vi.fn(async () => {
      await other.publish(draft, authorPath, second.commit!, marketPath, null, 'Winner')
    })
    await expect(repository.publish(draft, authorPath, first.commit!, marketPath, null, 'Stale', check))
      .rejects.toBeInstanceOf(GitSkillConflict)
    expect(check).toHaveBeenCalledTimes(1)
    expect((await repository.read('market/shared', marketPath)).files).toEqual(sources('second').files)
    expect(git('rev-list', '--count', 'market/shared')).toBe('1')
  })

  it.each(['skills', 'plugins'])('verifies the recorded %s tree at both pinned commits even after newer writes', async kind => {
    const path = kind + '/author/report'
    const destination = kind + '/report'
    const files = kind === 'skills' ? sources('approved').files : [
      { path: '.codex-plugin/plugin.json', content: Buffer.from('{"name":"report"}').toString('base64') },
    ]
    const tree = { files, directories: ['references'] }
    const first = await repository.write(draft, path, null, tree, 'Approved')
    const published = await repository.publish(draft, path, first.commit!, destination, null, 'First')
    const next = await repository.write(draft, path, first.commit,
      { ...tree, files: files.map(file => ({ ...file, executable: true })) }, 'Permission change')
    const changed = await repository.publish(draft, path, next.commit!, destination, published.commit, 'Second')
    const verify = (commit: string) => verifyPublishedTree(repository, draft, path, first.commit!, destination, commit)
    await expect(verify(published.commit!)).resolves.toEqual(published)
    await expect(verify(changed.commit!)).rejects.toBeInstanceOf(GitSkillConflict)
    await expect(verify(first.commit!)).rejects.toBeInstanceOf(GitSkillInvalid)
  })

  it('leaves historical refs intact and never imports their private drafts', async () => {
    const archived = await repository.write(draft, authorPath, null, sources('old private draft'), 'Old draft fixture')
    const oldRefs = ['draft/v67', 'draft/v67-02', 'draft/01', 'draft/02', 'market-v67', 'installed-v67']
    for (const ref of oldRefs) git('update-ref', 'refs/heads/' + ref, archived.commit!)
    git('update-ref', '-d', 'refs/heads/' + draft)
    const active = new ManagedSkillGit({ remote, workspaceRoot: join(directory, 'fresh') })
    expect(draft).toBe('draft/shared')
    await expect(active.read('draft/v67', authorPath)).rejects.toBeInstanceOf(GitSkillInvalid)
    await expect(active.read(draft, authorPath)).resolves.toMatchObject({ commit: null, files: [] })
    const written = await active.write(draft, authorPath, null, sources('new content'), 'Create current draft')
    expect(written.commit).not.toBe(archived.commit)
    await expect(active.read(draft, authorPath, archived.commit!)).rejects.toBeInstanceOf(GitSkillInvalid)
    for (const ref of oldRefs) expect(git('rev-parse', ref)).toBe(archived.commit)
  })

  it('keeps pinned versions readable after cutting over from the username-based draft branch', async () => {
    const pinned = await repository.write(draft, authorPath, null, sources('approved'), 'First draft')
    const latest = await repository.write(draft, authorPath, pinned.commit, sources('edited'), 'Edit draft')
    git('branch', '-m', draft, 'draft/v70')
    git('branch', 'draft/shared', 'draft/v70')

    const active = new ManagedSkillGit({ remote, workspaceRoot: join(directory, 'fresh-workspace') })
    expect(await active.read(draft, authorPath)).toEqual(latest)
    await active.write(draft, authorPath, latest.commit, sources('next'), 'Save on shared branch')
    expect(await active.read(draft, authorPath, pinned.commit!)).toEqual(pinned)
    expect(git('rev-parse', 'draft/v70')).toBe(latest.commit)
    await expect(active.read('draft/v70', authorPath)).rejects.toBeInstanceOf(GitSkillInvalid)
  })

  it('rejects out-of-scope and colliding paths before writing', async () => {
    await expect(repository.write('market/shared', authorPath, null, sources('x'), 'Invalid target')).rejects.toBeInstanceOf(GitSkillInvalid)
    await expect(repository.read(draft, 'skills/author/../review')).rejects.toBeInstanceOf(GitSkillInvalid)
    await expect(repository.read('main', authorPath)).rejects.toBeInstanceOf(GitSkillInvalid)
    for (const path of ['../other/SKILL.md', '.git/config', 'skill.md', 'references']) {
      const bundle = sources('draft')
      bundle.files.push({ path, content: 'YQ==' })
      await expect(repository.write(draft, authorPath, null, bundle, 'Invalid bundle')).rejects.toBeInstanceOf(GitSkillInvalid)
    }
    expect(await repository.read(draft, authorPath)).toEqual({ commit: null, directories: [], files: [] })
  })

  it('accepts login usernames containing dots in both package directories', async () => {
    for (const collection of ['skills', 'plugins']) {
      const path = collection + '/chen.ming/meeting-notes'
      const written = await repository.write(draft, path, null, sources(collection), 'Save draft')
      expect(await repository.read(draft, path)).toEqual(written)
    }
  })

  it('recovers concurrent writes to unrelated skills across clients', async () => {
    const other = new ManagedSkillGit({ remote, workspaceRoot: join(directory, 'second-workspace') })
    const first = await repository.write(draft, authorPath, null, sources('first'), 'Initialize skill')
    await Promise.all([
      repository.write(draft, authorPath, first.commit, sources('update A'), 'Update skill'),
      other.write(draft, secondPath, null, sources('update B'), 'Initialize other skill'),
    ])
    expect((await repository.read(draft, authorPath)).files).toEqual(sources('update A').files)
    expect((await repository.read(draft, secondPath)).files).toEqual(sources('update B').files)
    expect(git('for-each-ref', '--format=%(refname:short)', 'refs/heads/')).toBe('draft/shared')
  })

  it('reports unavailable repositories without throwing command output', async () => {
    const unavailable = new ManagedSkillGit({ remote: join(directory, 'missing'), workspaceRoot: join(directory, 'offline-workspace') })
    await expect(unavailable.read('market/shared', marketPath)).rejects.toBeInstanceOf(GitSkillUnavailable)
    await expect(readdir(join(directory, 'offline-workspace'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('keeps published history unchanged when a remote refuses a push', async () => {
    const draftVersion = await repository.write(draft, authorPath, null, sources('first'), 'Initialize skill')
    const publication = await repository.publish(draft, authorPath, draftVersion.commit!, marketPath, null, 'Publish skill')
    const newer = await repository.write(draft, authorPath, draftVersion.commit, sources('next draft'), 'Save draft')
    git('config', 'receive.denyCurrentBranch', 'refuse')
    git('symbolic-ref', 'HEAD', 'refs/heads/market/shared')
    git('config', 'core.bare', 'false')
    await expect(repository.publish(draft, authorPath, newer.commit!, marketPath, publication.commit, 'Publish update'))
      .rejects.toBeInstanceOf(GitSkillUnavailable)
    expect(git('rev-parse', 'market/shared')).toBe(publication.commit)
  })
})
