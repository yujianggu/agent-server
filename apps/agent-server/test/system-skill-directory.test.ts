import { randomUUID } from 'node:crypto'
import { isBuiltin } from 'node:module'
import { expect, test } from 'vitest'
import { withAuditUser } from '../src/audit-actor.js'
import { openDatabase, type Database } from '../src/adapters/persistence/database.js'
import { cardReferences } from '../src/adapters/persistence/market-card-references.js'
import { systemSkillCandidate, systemSkillDirectory, type SystemSkillQuery } from '../src/adapters/persistence/system-skill-directory.js'
import { seedAdminSkillInstallations } from './admin-skill-installations-fixture.js'

const external = { itemId: '321', sourceCode: 'reports', sourceName: '外部', sourceType: 'repository', title: '报表', summary: '演示',
  version: 3, commit: 'b'.repeat(40), revision: randomUUID(), contentHash: 'f'.repeat(64) }
const userId = randomUUID()

async function seed(db: Database) {
  await db.transaction(tx => tx.run("INSERT INTO users (user_id, display_name) VALUES ($1, '管理员')", [userId]))
  await seedAdminSkillInstallations(db, userId)
  await db.transaction(async tx => {
    await tx.run("INSERT INTO market_sources (source_code, kind, source_type, name) VALUES ('official', 'skill', 'official', '官方')")
    await tx.run(`INSERT INTO managed_package_releases
      (package_kind, package_id, request_id, version_number, market_commit, category_id, category, category_key, published_at)
      VALUES ('skill', 123, 'release', 2, $1, 'office', '办公', '办公', now())`, ['a'.repeat(40)])
    await tx.run(`INSERT INTO market_items
      (id, source_code, kind, source_type, skill_id, skill_code, request_id, title, summary, tags, repo_path, repo_path_type, status, published_at)
      VALUES (9007199254740994, 'official', 'skill', 'official', 123, 'report-tools', 'release', '官方报表', '描述', $1, NULL, NULL, 'published', now())`, [[]])
    await tx.run("UPDATE market_sources SET enabled=true WHERE source_code='reports'")
    await tx.run(`UPDATE market_items SET sync_managed=true, version_number=4, market_commit=$1, content_hash=$2, status='published'
      WHERE id=321`, ['c'.repeat(40), 'd'.repeat(64)])
    await tx.run(`INSERT INTO market_items (id, source_code, kind, skill_code, title, summary, tags, repo_path, status, published_at)
      VALUES (322, 'reports', 'skill', 'manual', '手工', '示例', $1, 'manual', 'published', now())`, [[]])
    await tx.run(`INSERT INTO managed_package_installations (package_kind, scope_type, package_code, source, installed_at, installation_metadata)
      VALUES ('skill', 'system', 'report-tools', 'system', now(), $1::jsonb), ('skill', 'system', 'manual', 'system', now(), NULL)`, [external])
  })
}

const engines = [undefined, ...(isBuiltin('node:sqlite') ? ['sqlite::memory:'] : [])]
test.for(engines)('system directory joins immutable pins, published releases and replacement options (%s)', async (databaseUrl, t) => {
  const db = await openDatabase({ databaseUrl })
  t.onTestFinished(() => db.close())
  await withAuditUser(userId, () => seed(db))
  const list = (query: Partial<SystemSkillQuery> = {}) => db.transaction(tx => systemSkillDirectory(tx, {
    view: 'market', keyword: '', status: 'all', page: 1, pageSize: 10, ...query,
  }))
  const find = (id: string, lock = true) => db.transaction(tx => systemSkillCandidate(tx, id, lock))
  const officialId = '9007199254740994'
  expect(await find(officialId)).toMatchObject({ skillId: '123', candidate: { itemId: officialId, version: 2, commit: 'a'.repeat(40) } })
  expect(await find('321', false)).toMatchObject({ contentHash: 'd'.repeat(64), candidate: { version: 4 } })
  expect(await find('322')).toBeUndefined()
  expect(await list({ itemIds: [] })).toEqual({ items: [], total: 0 })
  expect(await list({ itemIds: ['5678'] })).toEqual({ items: [], total: 0 })
  expect((await list()).total).toBe(2)
  expect(await list({ page: 3, pageSize: 1 })).toEqual({ items: [], total: 2 })
  expect(await list({ status: 'available' })).toMatchObject({ total: 1, items: [{ candidate: { itemId: officialId }, installed: { itemId: '321' } }] })
  expect(await list({ status: 'upgrade', keyword: 'REPORT-TOOLS' })).toMatchObject({ total: 1, items: [{ candidate: { version: 4 } }] })
  expect((await list({ status: 'installed', sourceCode: 'official' })).total).toBe(0)
  expect((await list({ status: 'installed', sourceCode: 'reports' })).total).toBe(1)
  const pins = await list({ view: 'installed', keyword: '报表' })
  expect(pins).toMatchObject({ total: 1, items: [{ installed: { installedBy: '管理员', title: '报表', version: 3 },
    candidate: { itemId: '321', version: 4 } }] })
  expect(pins.items[0]!.installed).not.toHaveProperty('contentHash')
  await db.transaction(tx => tx.run("UPDATE market_sources SET enabled=false WHERE source_code='reports'"))
  expect(await find('321')).toBeUndefined()
  expect(await list({ view: 'installed' })).toMatchObject({ total: 1, items: [{ candidate: null, installed: { itemId: '321' } }] })
  expect((await list({ view: 'installed', status: 'installed', sourceCode: 'reports' })).total).toBe(1)
  expect(await list({ itemIds: ['322', '321', officialId], pageSize: 1, keyword: 'unused' })).toMatchObject({ total: 3, items: [
    { skillCode: 'manual', installed: null, candidate: null }, { candidate: null, installed: { itemId: '321' } },
    { candidate: { itemId: officialId }, installed: { itemId: '321' } },
  ] })
  const card = { id: 321, source_code: 'reports', skill_code: 'report-tools', plugin_code: null, status: 'unlisted' as const }
  const ref = () => db.transaction(async tx => (await cardReferences(tx, [card], 'delete'))(card))
  expect(await ref()).toEqual({ installationCount: 2, blocker: 'installed' })
  await db.transaction(tx => tx.run("DELETE FROM managed_package_installations WHERE package_kind='skill' AND scope_type='project'"))
  expect(await ref()).toEqual({ installationCount: 1, blocker: 'installed' })
})
