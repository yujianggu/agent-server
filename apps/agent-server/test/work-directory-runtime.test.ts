import { access, chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { createWorkDirectoryRuntime, projectRootCode, projectRootPath, validateProjectRoot } from '../src/work-directory-runtime.js'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { DataDictionaryRepository } from '../src/adapters/persistence/data-dictionaries.js'
import { WorkDirectoryRepository } from '../src/adapters/persistence/work-directories.js'
import { configureProjectRoot } from '../src/configure-project-root.js'

let base: string
beforeEach(async () => { base = await mkdtemp(join(tmpdir(), 'agent-work-dir-')) })
afterEach(async () => { await rm(base, { recursive: true, force: true }) })

function settings() {
  return { dataDir: join(base, 'db'), protectedPaths: [join(base, 'db'), join(base, 'projects')] }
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

test('switches temporary roots without reading or changing legacy Git storage', async () => {
  const options = settings()
  const marker = options.dataDir + '.work-directories.json'
  const legacy = join(options.dataDir + '.skills', 'remote.git')
  const target = join(base, 'temporary')
  await mkdir(legacy, { recursive: true })
  await writeFile(join(legacy, 'HEAD'), 'untouched')
  await writeFile(marker, 'not json')

  const runtime = await createWorkDirectoryRuntime(options, { [skill]: target })
  expect(runtime.effectivePaths[skill]).toBe(target)
  expect(await readFile(marker, 'utf8')).toBe('not json')
  expect(await readFile(join(legacy, 'HEAD'), 'utf8')).toBe('untouched')
  await expect(access(target)).rejects.toMatchObject({ code: 'ENOENT' })
})

test('checks default temporary paths against protected service storage', async () => {
  const options = settings()
  const nested = join(options.dataDir + '.plugins', 'uploads')
  await expect(createWorkDirectoryRuntime({ ...options, protectedPaths: [nested] }, {}))
    .rejects.toMatchObject(details(plugin, 'overlap'))
})

test('rejects symlinks and directories writable by others for temporary Git operations', async () => {
  const options = settings()
  const outside = join(base, 'outside')
  const path = options.dataDir + '.skills'
  await mkdir(outside, { mode: 0o700 })
  await symlink(outside, path)
  await expect(createWorkDirectoryRuntime(options, {})).rejects.toMatchObject(details(skill, 'unavailable'))
  await rm(path)
  await chmod(outside, 0o777)
  await expect(createWorkDirectoryRuntime(options, { [plugin]: outside })).rejects.toMatchObject(details(plugin, 'unavailable'))
})
