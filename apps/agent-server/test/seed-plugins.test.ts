import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import { tmpdir } from 'node:os'
import { isBuiltin } from 'node:module'
import { expect, test } from 'vitest'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { addExclusion, syncSource } from '../src/adapters/persistence/market-sync-records.js'
import { parsePluginCatalog, seedPlugins } from '../src/adapters/persistence/seed-plugins.js'

const engines = [
  { engine: 'postgres', databaseUrl: undefined },
  ...(isBuiltin('node:sqlite') ? [{ engine: 'sqlite', databaseUrl: 'sqlite::memory:' }] : []),
]
const source = { sourceCode: 'team-plugins', name: '团队插件', gitProvider: 'github',
  repoUrl: 'https://github.com/example/team-plugins', defaultBranch: 'main', pluginsRoot: 'plugins' }
const demo = { path: 'plugins/demo', name: 'demo', description: '示例插件' }
const other = { path: 'plugins/other', name: 'other', description: '其他插件' }

test.for(engines)('seeds external plugin cards, preserving edits and exclusions on $engine', async ({ databaseUrl }, t) => {
  const database = await openDatabase({ databaseUrl })
  t.onTestFinished(() => database.close())
  const catalog = parsePluginCatalog({ source, items: [demo] })
  expect(await seedPlugins(database, catalog)).toEqual({ sourceCode: source.sourceCode, inserted: 1, existing: 0, skipped: [] })
  await database.transaction(async tx => {
    const origin = await syncSource(tx, source.sourceCode)
    expect(origin).toMatchObject({ kind: 'plugin', skillsRoot: 'plugins', enabled: true })
    await addExclusion(tx, origin.id, other.name)
    await tx.run("UPDATE market_sources SET enabled = FALSE, name = '自定义' WHERE source_code = 'team-plugins'")
    await tx.run("UPDATE market_items SET title = '自定义', status = 'unlisted' WHERE plugin_code = 'demo'")
  })
  expect(await seedPlugins(database, parsePluginCatalog({ source, items: [demo, other] }))).toEqual({
    sourceCode: source.sourceCode, inserted: 0, existing: 1, skipped: [{ pluginCode: 'other', repoPath: 'plugins/other' }],
  })
  expect(await database.transaction(tx => syncSource(tx, source.sourceCode))).toMatchObject({ name: '自定义', enabled: false })
  const rows = await database.transaction(tx => tx.rows('SELECT * FROM market_items'))
  expect(rows).toMatchObject([{ kind: 'plugin', source_type: 'repository', plugin_code: 'demo', skill_code: null,
    title: '自定义', status: 'unlisted', repo_path: demo.path, version_number: null, created_by_user_id: 'system' }])
})

test.for(engines)('rejects source, path, manifest alias and code conflicts atomically on $engine', async ({ databaseUrl }, t) => {
  const database = await openDatabase({ databaseUrl })
  t.onTestFinished(() => database.close())
  await seedPlugins(database, parsePluginCatalog({ source, items: [demo] }))
  const changed = { ...source, defaultBranch: 'next' }
  await expect(seedPlugins(database, parsePluginCatalog({ source: changed, items: [other] }))).rejects.toThrow(/来源/)
  for (const conflict of [{ ...demo, path: 'plugins/new' }, { ...demo, name: 'new' }]) {
    await expect(seedPlugins(database, parsePluginCatalog({ source, items: [other, conflict] }))).rejects.toThrow(/冲突/)
  }
  await database.transaction(tx => tx.run("UPDATE market_items SET repo_path_type='file', repo_path='plugins/demo/.codex-plugin/plugin.json'"))
  const alias = parsePluginCatalog({ source, items: [other, { ...demo, name: 'new' }] })
  await expect(seedPlugins(database, alias)).rejects.toThrow(/冲突/)
  expect(await database.transaction(tx => tx.rows('SELECT plugin_code FROM market_items'))).toEqual([{ plugin_code: 'demo' }])
})

test.for(engines)('rolls back nested plugin directories across batches and manifest aliases on $engine', async ({ databaseUrl }, t) => {
  const database = await openDatabase({ databaseUrl })
  t.onTestFinished(() => database.close())
  const seed = (...items: typeof demo[]) => seedPlugins(database, parsePluginCatalog({
    source: { ...source, pluginsRoot: '' }, items,
  }))
  await seed(demo)
  const independent = { ...other, name: 'independent', path: 'independent' }
  const parent = { ...other, path: 'plugins' }
  const nested = { ...other, path: 'plugins/demo/inner' }
  await expect(seed(independent, nested)).rejects.toThrow(/冲突/)
  await expect(seed(independent, parent)).rejects.toThrow(/冲突/)
  await expect(seed({ ...other, path: '' })).rejects.toThrow(/冲突/)
  await database.transaction(tx => tx.run("UPDATE market_items SET repo_path_type='file', repo_path='plugins/demo/.codex-plugin/plugin.json'"))
  await expect(seed(demo)).resolves.toMatchObject({ existing: 1 })
  await expect(seed(independent, nested)).rejects.toThrow(/冲突/)
  await expect(seed(independent, parent)).rejects.toThrow(/冲突/)
  await database.transaction(tx => tx.run("UPDATE market_items SET repo_path='.codex-plugin/plugin.json'"))
  await expect(seed(independent)).rejects.toThrow(/冲突/)
  expect(await database.transaction(tx => tx.rows('SELECT plugin_code FROM market_items'))).toEqual([{ plugin_code: 'demo' }])
})

test('validates plugin catalogs before writing any data', () => {
  for (const invalid of [
    { source: { ...source, sourceCode: 'mine' }, items: [demo] },
    { source: { ...source, repoUrl: 'https://bad.example/example/tree' }, items: [demo] },
    { source: { ...source, kind: 'skill' }, items: [demo] },
    { source, items: [] },
    { source, items: [{ ...demo, name: 'Invalid' }] },
    { source, items: [{ ...demo, path: 'plugins/../unsafe' }] },
    { source, items: [{ ...demo, path: 'elsewhere' }] },
    { source, items: [demo, { ...demo, path: other.path }] },
    { source, items: [demo, { ...demo, name: 'new' }] },
    { source, items: [demo, { ...other, path: demo.path + '/nested' }] },
  ]) expect(() => parsePluginCatalog(invalid)).toThrow()
})

test.skipIf(!isBuiltin('node:sqlite'))('runs the CLI with a local snapshot and requires an explicit catalog', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'seed-plugins-'))
  t.onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'catalog.json')
  await writeFile(file, JSON.stringify({ source, items: [demo] }))
  const cwd = fileURLToPath(new URL('../../../', import.meta.url))
  const run = (...args: string[]) => promisify(execFile)(process.execPath, ['--import', 'tsx', 'scripts/seed-plugins.mjs', ...args], {
    cwd, env: { ...process.env, DATABASE_URL: 'sqlite::memory:' },
  })
  await expect(run()).rejects.toThrow(/market:seed-plugins/)
  expect(JSON.parse((await run(file)).stdout)).toEqual({ sourceCode: source.sourceCode, inserted: 1, existing: 0, skipped: [] })
})
