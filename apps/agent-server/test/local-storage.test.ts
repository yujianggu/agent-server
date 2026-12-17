import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { schemaVersion } from '../schema/index.mjs'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { openPgliteConnection } from '../src/adapters/persistence/postgres-connections.js'
import { WorkDirectoryRepository } from '../src/adapters/persistence/work-directories.js'
import { runtimeStorage } from '../src/auth-config.js'
import { projectRootCode, projectRootPath } from '../src/work-directory-runtime.js'

const seededDirectories = {
  [projectRootCode]: '/Users/yuwujian/svr',
  skill_repo_dir: join(homedir(), 'skills_cache'),
  plugin_repo_dir: join(homedir(), 'plugins_cache'),
}

const localManaged = {
  AGENT_AUTH_MODE: 'managed',
  AGENT_PUBLIC_ORIGIN: 'http://127.0.0.1:5173',
  AGENT_ALLOW_LOOPBACK_HTTP: '1',
}

test.each([
  [{}, 'data'],
  [{ AGENT_PROVIDER: 'mock' }, 'mock-data'],
  [localManaged, 'managed-data'],
] as const)('selects the local initialization script without deriving a project root for %j', (env, profile) => {
  const root = join(tmpdir(), 'agent-server')
  const dataDir = join(root, '.agent-server', `${profile}-v${schemaVersion}`)
  expect(runtimeStorage(root, env)).toEqual({ dataDir, databaseUrl: undefined, localDirectorySeed: {} })
})

test('honors an explicit directory or database URL and preserves hosted defaults', () => {
  const root = join(tmpdir(), 'agent-server')
  expect(runtimeStorage(root, { ...localManaged, AGENT_DATA_DIR: 'custom' }))
    .toEqual({ dataDir: join(root, 'custom'), databaseUrl: undefined, localDirectorySeed: {} })
  const databaseUrl = 'postgres://localhost/shared'
  expect(runtimeStorage(root, { ...localManaged, DATABASE_URL: databaseUrl }))
    .toEqual({ dataDir: join(root, '.agent-server/managed-data'), databaseUrl })
  expect(runtimeStorage(root, { ...localManaged, AGENT_PUBLIC_ORIGIN: 'https://agent.example' }))
    .toEqual({ dataDir: join(root, '.agent-server/managed-data'), databaseUrl: undefined })
})

test('initializes the latest local database once and preserves the old database at its own path', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-storage-'))
  const previousDir = join(root, '.agent-server', `data-v${schemaVersion - 1}`)
  try {
    await mkdir(previousDir, { recursive: true })
    const previous = await openPgliteConnection(previousDir)
    try {
      await previous.transaction(tx => tx.exec(`
        CREATE TABLE schema_migrations (version integer PRIMARY KEY);
        INSERT INTO schema_migrations VALUES (${schemaVersion - 1});
        CREATE TABLE workspaces (workspace_id text PRIMARY KEY, name text);
        INSERT INTO workspaces (workspace_id, name) VALUES ('old', 'Old workspace');
      `))
    } finally { await previous.close() }

    const settings = runtimeStorage(root, {})
    const current = await openDatabase(settings)
    let initial: Awaited<ReturnType<WorkDirectoryRepository['list']>>
    try {
      if (process.getuid) expect((await stat(settings.dataDir)).mode & 0o077).toBe(0)
      await expect(current.transaction(tx => tx.rows('SELECT version FROM schema_migrations')))
        .resolves.toEqual([{ version: schemaVersion }])
      await expect(current.transaction(tx => tx.rows('SELECT user_id FROM users'))).resolves.toEqual([])
      await expect(current.transaction(tx => tx.rows("SELECT to_regclass('workspaces') AS workspace_table")))
        .resolves.toEqual([{ workspace_table: null }])
      const repository = new WorkDirectoryRepository(current)
      initial = await repository.list()
      expect(initial.items).toHaveLength(3)
      expect(await repository.configured()).toEqual(seededDirectories)
    } finally { await current.close() }

    const reopened = await openDatabase(settings)
    try {
      await expect(new WorkDirectoryRepository(reopened).list()).resolves.toEqual(initial)
    } finally { await reopened.close() }

    const retained = await openPgliteConnection(previousDir)
    try {
      await expect(retained.transaction(tx => tx.rows('SELECT workspace_id FROM workspaces'))).resolves.toEqual([{ workspace_id: 'old' }])
      await expect(retained.transaction(tx => tx.rows('SELECT version FROM schema_migrations')))
        .resolves.toEqual([{ version: schemaVersion - 1 }])
    } finally { await retained.close() }
  } finally { await rm(root, { recursive: true, force: true }) }
})

test.each(['pglite', 'sqlite'] as const)('initializes %s on startup and keeps a saved project root across restarts', async engine => {
  const root = await mkdtemp(join(tmpdir(), 'agent-local-init-'))
  const dataDir = join(root, 'data')
  const databaseUrl = engine === 'sqlite' ? 'sqlite:' + join(dataDir, 'database.sqlite') : undefined
  const settings = runtimeStorage(root, { ...localManaged, AGENT_DATA_DIR: dataDir, DATABASE_URL: databaseUrl })
  const custom = join(root, 'custom')
  try {
    const db = await openDatabase(settings)
    try {
      expect(await db.transaction(tx => tx.rows('SELECT version FROM schema_migrations'))).toEqual([{ version: schemaVersion }])
      expect(await db.transaction(tx => tx.rows(
        "SELECT kind FROM market_sources WHERE source_type = 'official' ORDER BY kind",
      ))).toEqual([])
      await db.transaction(tx => tx.run(`INSERT INTO market_sources (source_code, kind, source_type, name, git_provider, repo_url)
        VALUES ('deployment-skills', 'skill', 'official', '自定义技能', 'gitlab', 'https://git.example.org/platform/skills')`))
      const repository = new WorkDirectoryRepository(db)
      const { items } = await repository.list()
      expect(await repository.configured()).toEqual(seededDirectories)
      const findId = (code: string) => items.find(item => item.dirTypeCode === code)!.id
      await repository.update(findId(projectRootCode), projectRootCode, custom)
      await repository.update(findId('skill_repo_dir'), 'skill_repo_dir', join(root, 'custom-skills'))
      await repository.remove(findId('plugin_repo_dir'))
    } finally { await db.close() }
    const reopened = await openDatabase(settings)
    try {
      expect(await reopened.transaction(tx => tx.rows(
        "SELECT source_code, kind, name, repo_url FROM market_sources WHERE source_type = 'official'",
      ))).toEqual([{ source_code: 'deployment-skills', kind: 'skill', name: '自定义技能', repo_url: 'https://git.example.org/platform/skills' }])
      const repository = new WorkDirectoryRepository(reopened)
      const { items } = await repository.list()
      expect(await repository.configured()).toEqual({ [projectRootCode]: custom, skill_repo_dir: join(root, 'custom-skills') })
      for (const item of items) await repository.remove(item.id)
    } finally { await reopened.close() }

    // Reopening an installed schema must not replay the first-install directory seed.
    const installed = await openDatabase(settings)
    try {
      const configured = await new WorkDirectoryRepository(installed).configured()
      expect(configured).toEqual({})
      expect(() => projectRootPath(configured[projectRootCode])).toThrow(expect.objectContaining({
        code: 'WORK_DIRECTORY_INVALID', details: { workDirectory: { code: projectRootCode, reason: 'missing' } },
      }))
    } finally { await installed.close() }
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('initializes an in-memory development SQLite database on the service connection', async () => {
  const settings = runtimeStorage(tmpdir(), { AGENT_DATA_DIR: 'agent-memory', DATABASE_URL: 'sqlite::memory:' })
  const db = await openDatabase(settings)
  try {
    expect(await new WorkDirectoryRepository(db).configured()).toEqual(seededDirectories)
  } finally { await db.close() }
})
