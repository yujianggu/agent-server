import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { access, chmod, cp, mkdir, mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { createWorkDirectoryRuntime, projectRootCode, projectRootPath, validateProjectRoot } from '../src/work-directory-runtime.js'
import { installedBranch } from '../src/modules/managed-skills/draft-branch.js'
import { managedGitCacheDirectory } from '../src/modules/managed-skills/git-repository.js'
import { managedPackageStorage, openManagedGit } from '../src/modules/managed-skills/runtime.js'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { DataDictionaryRepository } from '../src/adapters/persistence/data-dictionaries.js'
import { WorkDirectoryRepository } from '../src/adapters/persistence/work-directories.js'
import { configureProjectRoot } from '../src/configure-project-root.js'

const git = promisify(execFile)
let base: string
beforeEach(async () => { base = await mkdtemp(join(tmpdir(), 'agent-work-dir-')) })
afterEach(async () => { await rm(base, { recursive: true, force: true }) })

function settings(local = false) {
  return { dataDir: join(base, 'db'), allowLocalGit: true, skillRemote: local ? undefined : 'https://example.invalid/skills.git',
    pluginRemote: 'https://example.invalid/plugins.git', protectedPaths: [join(base, 'db'), join(base, 'projects')] }
}
const skill = 'skill_repo_dir'
const plugin = 'plugin_repo_dir'
const details = (code: string, reason: string) => ({ code: 'WORK_DIRECTORY_INVALID', details: { workDirectory: { code, reason } } })

test('requires an explicit absolute project root in the saved configuration', () => {
  expect(() => projectRootPath()).toThrow(expect.objectContaining(details('project-root-dir', 'missing')))
  expect(projectRootCode).toBe('project-root-dir')
  for (const path of ['relative', base + '/a/../b', base + '/bad\0path']) {
    expect(() => projectRootPath(path)).toThrow(expect.objectContaining(details(projectRootCode, 'absolute')))
  }
  expect(projectRootPath(join(base, 'project-root') + '/./')).toBe(join(base, 'project-root'))
})

test('validates project and state roots against service storage, links and unusable directories', async () => {
  const root = join(base, 'work')
  const state = root + '.codex-state'
  const service = join(base, 'db')
  const outside = join(base, 'outside')
  await mkdir(outside)
  await expect(validateProjectRoot(root, [service])).resolves.toBeUndefined()
  await expect(access(root)).rejects.toThrow()
  for (const path of [join(root, 'db'), join(state, 'uploads')]) {
    await expect(validateProjectRoot(root, [path])).rejects.toMatchObject(details(projectRootCode, 'overlap'))
  }
  await writeFile(root, '')
  await expect(validateProjectRoot(root, [service])).rejects.toMatchObject(details(projectRootCode, 'unavailable'))
  await rm(root)
  await symlink(outside, root)
  await expect(validateProjectRoot(root, [service])).rejects.toMatchObject(details(projectRootCode, 'unavailable'))
  await rm(root)
  await mkdir(root, { mode: 0o700 })
  await mkdir(state, { mode: 0o500 })
  await expect(validateProjectRoot(root, [service])).rejects.toMatchObject(details(projectRootCode, 'unavailable'))
})

test('bootstraps a private database and restores a deleted project root directory type offline', async () => {
  const dataDir = join(base, 'db')
  const env = { AGENT_DATA_DIR: dataDir }
  const first = join(base, 'first')
  await configureProjectRoot(first, env)
  if (process.getuid) expect((await stat(dataDir)).mode & 0o777).toBe(0o700)
  const database = await openDatabase({ dataDir })
  try {
    const repository = new WorkDirectoryRepository(database)
    const list = await repository.list()
    expect(list.items).toEqual([expect.objectContaining({ dirTypeCode: projectRootCode, directoryPath: first })])
    await repository.remove(list.items[0]!.id)
    await new DataDictionaryRepository(database).deleteType('sys_server_dir_type')
  } finally { await database.close() }

  const second = join(base, 'second')
  await configureProjectRoot(second, env)
  const reopened = await openDatabase({ dataDir })
  try {
    expect(await new WorkDirectoryRepository(reopened).configured()).toEqual({ [projectRootCode]: second })
  } finally { await reopened.close() }
})

test('saved paths take effect only in the next runtime, with defaults for other repositories', async () => {
  const options = settings()
  const runtime = await createWorkDirectoryRuntime(options, {})
  const path = join(base, 'new', 'skill-root')
  expect(runtime.effectivePaths[skill]).toBe(options.dataDir + '.skills')
  await expect(access(path)).rejects.toThrow()
  const restarted = await createWorkDirectoryRuntime(options, { [skill]: path + '/./', custom_dir: 'records/../other' })
  expect(restarted.effectivePaths).toEqual({ [skill]: path, [plugin]: options.dataDir + '.plugins' })
  await expect(access(path)).rejects.toThrow()
  const storage = managedPackageStorage(options.dataDir, 'skills', options.skillRemote, true, path)
  expect(storage).toMatchObject({ storageDirectory: path, remote: options.skillRemote })
})

test('rejects invalid, unwritable, overlapping and symlinked repository paths at startup', async () => {
  const options = settings()
  await mkdir(join(base, 'db'))
  const link = join(base, 'linked')
  await symlink(join(base, 'db'), link)
  const file = join(base, 'file')
  await writeFile(file, '')
  const readOnly = join(base, 'read-only')
  await mkdir(readOnly)
  await chmod(readOnly, 0o500)
  try {
    for (const [candidate, reason] of [
      ['relative', 'absolute'], [base + '/a/../b', 'absolute'], [base + '/bad\0path', 'absolute'], [join(link, 'repos'), 'overlap'], [options.dataDir + '.plugins', 'overlap'],
      [file, 'unavailable'], [join(readOnly, 'child'), 'unavailable'],
    ]) {
      const configured = { [skill]: candidate! }
      await expect(createWorkDirectoryRuntime(options, configured)).rejects.toMatchObject(details(skill, reason!))
    }
    await expect(createWorkDirectoryRuntime(options, { [skill]: join(base, 'shared'), [plugin]: join(base, 'shared', 'sub') }))
      .rejects.toMatchObject({ code: 'WORK_DIRECTORY_INVALID' })
  } finally { await chmod(readOnly, 0o700) }
})

test('implicit local remote must be migrated before switching roots, even when an empty bare target exists', async () => {
  const options = settings(true)
  const runtime = await createWorkDirectoryRuntime(options, {})
  const source = join(runtime.effectivePaths[skill]!, 'remote.git')
  const path = join(base, 'migrated')
  const target = join(path, 'remote.git')
  await git('git', ['init', '--bare', '-q', source])
  const work = join(base, 'seed')
  await git('git', ['init', '-q', work])
  await git('git', ['-C', work, '-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-qm', 'first', '--allow-empty'])
  await git('git', ['-C', work, 'push', source, `HEAD:refs/heads/${installedBranch}`])
  await expect(createWorkDirectoryRuntime(options, { [skill]: path })).rejects.toMatchObject(details(skill, 'local_remote'))
  await git('git', ['init', '--bare', '-q', target])
  await expect(createWorkDirectoryRuntime(options, { [skill]: path })).rejects.toMatchObject(details(skill, 'local_remote'))
  await rm(target, { recursive: true })
  await cp(source, target, { recursive: true })
  const restarted = await createWorkDirectoryRuntime(options, { [skill]: path })
  expect(restarted.effectivePaths[skill]).toBe(path)
  await restarted.markStarted()
  await git('git', ['--git-dir=' + source, 'update-ref', '-d', `refs/heads/${installedBranch}`])
  await expect(createWorkDirectoryRuntime(options, {})).rejects.toMatchObject(details(skill, 'local_remote'))
})

test('real installs after restart write through the new skill cache while the plugin uses its default', async () => {
  const dataDir = join(base, 'db')
  const skillRemote = join(base, 'skill.git')
  const pluginRemote = join(base, 'plugin.git')
  await Promise.all([skillRemote, pluginRemote].map(path => git('git', ['init', '--bare', '-q', path])))
  const configured = { [skill]: join(base, 'skill-storage') }
  const active = await createWorkDirectoryRuntime({ ...settings(), skillRemote, pluginRemote }, configured)
  const skillGit = await openManagedGit(managedPackageStorage(dataDir, 'skills', skillRemote, false, active.effectivePaths[skill]))
  const pluginGit = await openManagedGit(managedPackageStorage(dataDir, 'plugins', pluginRemote, false, active.effectivePaths[plugin]))
  await Promise.all([skillGit!.prepareSharedDraft(), pluginGit!.prepareSharedDraft()])
  const path = 'users/user-a/report/v1/report'
  await skillGit!.ensureInstalled(path, { directories: [], files: [{ path: 'SKILL.md', content: 'b2s=' }] })
  expect((await git('git', ['--git-dir=' + skillRemote, 'show', `${installedBranch}:${path}/SKILL.md`])).stdout).toBe('ok')
  await skillGit!.removeInstalled(path)
  await access(join(configured[skill], managedGitCacheDirectory))
  await access(join(dataDir + '.plugins', managedGitCacheDirectory))
  await expect(access(dataDir + '.skills')).rejects.toThrow()
})

test('rechecks the last running local repository after shutdown for either migration direction', async () => {
  const options = settings(true)
  const defaults = await createWorkDirectoryRuntime(options, {})
  const original = join(defaults.effectivePaths[skill]!, 'remote.git')
  const path = join(base, 'custom')
  const copy = join(path, 'remote.git')
  await git('git', ['init', '--bare', '-q', original])
  await cp(original, copy, { recursive: true })
  await defaults.markStarted()
  const work = join(base, 'late-write')
  await git('git', ['init', '-q', work])
  await git('git', ['-C', work, '-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-qm', 'after save', '--allow-empty'])
  await git('git', ['-C', work, 'push', original, `HEAD:refs/heads/${installedBranch}`])
  await expect(createWorkDirectoryRuntime(options, { [skill]: path })).rejects.toMatchObject(details(skill, 'local_remote'))
  await git('git', ['-C', work, 'push', copy, `HEAD:refs/heads/${installedBranch}`])
  const moved = await createWorkDirectoryRuntime(options, { [skill]: path })
  await moved.markStarted()
  await git('git', ['--git-dir=' + copy, 'update-ref', '-d', `refs/heads/${installedBranch}`])
  await expect(createWorkDirectoryRuntime(options, {})).rejects.toMatchObject(details(skill, 'local_remote'))
  await git('git', ['--git-dir=' + original, 'update-ref', '-d', `refs/heads/${installedBranch}`])
  const reset = await createWorkDirectoryRuntime(options, {})
  await reset.markStarted()
  await rm(path, { recursive: true })
  await expect(createWorkDirectoryRuntime(options, {})).resolves.toBeDefined()
})

test('cache links and local bare-repository links cannot redirect Git outside the selected root', async () => {
  const options = settings()
  const path = join(base, 'repos')
  const outside = join(base, 'projects')
  const cache = join(path, managedGitCacheDirectory)
  await mkdir(path)
  await mkdir(outside)
  await symlink(outside, cache)
  await expect(createWorkDirectoryRuntime(options, { [skill]: path })).rejects.toMatchObject(details(skill, 'overlap'))
  await rm(cache)
  await mkdir(cache)
  await symlink(outside, join(cache, createHash('sha256').update(options.skillRemote!).digest('hex') + '.git'))
  await expect(createWorkDirectoryRuntime(options, { [skill]: path })).rejects.toMatchObject(details(skill, 'overlap'))
  await symlink(outside, join(path, 'remote.git'))
  await expect(createWorkDirectoryRuntime(settings(true), { [skill]: path })).rejects.toMatchObject(details(skill, 'overlap'))
})

test('rejects an unreadable local state marker without assuming the previous deployment used defaults', async () => {
  const options = settings(true)
  const file = options.dataDir + '.work-directories.json'
  await writeFile(file, 'not json')
  await expect(createWorkDirectoryRuntime(options, {})).rejects.toMatchObject(details(skill, 'local_remote'))
})
