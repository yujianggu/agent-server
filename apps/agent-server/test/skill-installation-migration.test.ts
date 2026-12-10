import { isBuiltin } from 'node:module'
import { expect, test } from 'vitest'
import type { Database, Engine, Transaction } from '../src/adapters/persistence/database.js'
import { schemaStatementsV41, schemaStatementsV42, schemaStatementsV46, systemSkills, systemSkillSeedStatements } from '../schema/index.mjs'
import { auditDatabase } from '../src/adapters/persistence/audit-transaction.js'
import { initializeLegacySchemaToV59 as initialize } from '../src/adapters/persistence/initialize.js'
import { openMysqlConnection } from '../src/adapters/persistence/mysql-connection.js'
import { openPgliteConnection } from '../src/adapters/persistence/postgres-connections.js'
import { openSqliteConnection } from '../src/adapters/persistence/sqlite-connection.js'
import { ManagedSkillRepository } from '../src/modules/managed-skills/repository.js'

const mysqlDatabaseUrl = process.env.TEST_MYSQL_MIGRATION_URL
const localEngines = [
  { engine: 'postgres', open: openPgliteConnection },
  ...(isBuiltin('node:sqlite') ? [{ engine: 'sqlite', open: () => openSqliteConnection(':memory:') } as const] : []),
] as const
const engines = [
  ...localEngines,
  ...(mysqlDatabaseUrl ? [{ engine: 'mysql', open: () => openMysqlConnection(mysqlDatabaseUrl) } as const] : []),
] as const

function afterStatement(db: Database, prefix: string, hook: (tx: Transaction) => Promise<void>): Database {
  return {
    close: () => db.close(),
    transaction: use => db.transaction(tx => use({ ...tx, async exec(sql) {
      await tx.exec(sql)
      if (sql.startsWith(prefix)) await hook(tx)
    } })),
  }
}

const columns = 'skill_id, version_number, source, source_commit, release_request_id, installed_at, created_at, updated_at, created_by_user_id, updated_by_user_id'

async function seedInstallations(db: Database, engine: Engine, version: 41 | 42 | 46 = 41) {
  await db.transaction(async tx => {
    const statements = { 41: schemaStatementsV41, 42: schemaStatementsV42, 46: schemaStatementsV46 }[version](engine)
    for (const sql of statements) await tx.exec(sql)
  })
  const audited = auditDatabase(db)
  const actor = { workspaceId: 'team', userId: 'author' }
  const id = 'skill-creator'
  await audited.transaction(async tx => {
    await tx.run('INSERT INTO workspaces (workspace_id) VALUES ($1)', [actor.workspaceId])
    await tx.run('INSERT INTO users (user_id, display_name) VALUES ($1, $1)', [actor.userId])
    await tx.run('INSERT INTO workspace_memberships (workspace_id, user_id) VALUES ($1, $2)', [actor.workspaceId, actor.userId])
    await tx.run(`INSERT INTO managed_skill_spaces (workspace_id, user_id, draft_branch, user_path)
      VALUES ($1, $2, 'draft/02', 'skills/team/author')`, [actor.workspaceId, actor.userId])
    await tx.run(`INSERT INTO managed_skills (workspace_id, skill_id, owner_user_id, name, summary)
      VALUES ($1, $2, $3, '发布检查', '检查发布清单')`, [actor.workspaceId, id, actor.userId])
  })
  await audited.transaction(tx => tx.run("INSERT INTO projects (workspace_id, project_id, name) VALUES ('team', 'project', '示例'), ('team', 'second', '其他')"))
  const commit = 'b'.repeat(40)
  await db.transaction(async tx => {
    const confirmedAt = new Date('2026-11-30T10:00:00Z')
    for (const number of (version === 46 ? [1, 2, 3] : [1, 2])) {
      await tx.run(`INSERT INTO managed_skill_versions (skill_id, version_number, draft_commit, name, summary, scenario,
        trial_result, confirmed_by, confirmed_at, created_at, updated_at, created_by_user_id, updated_by_user_id)
        VALUES ($1, $2, $3, '发布检查', '检查发布清单', '评审', '通过', 'author', $4::timestamptz, $4::timestamptz,
          $4::timestamptz, 'author', 'author')`, [id, number, number === 1 ? 'a'.repeat(40) : commit, confirmedAt])
    }
    await tx.run(`INSERT INTO managed_skill_releases
      (skill_id, request_id, version_number, market_commit, ${version === 46 ? 'category_id,' : ''} category, category_key, published_at,
       created_at, updated_at, created_by_user_id, updated_by_user_id)
      VALUES ($1, 'release-2', 2, $2, ${version === 46 ? "'collaboration'," : ''} '协作', '协作', $3::timestamptz, $3::timestamptz, $3::timestamptz, 'author', 'author')`,
    [id, commit, confirmedAt])
  })
  const dates = ['2026-12-01T00:00:00.123Z', '2026-12-02T00:00:00.456Z', '2026-12-03T00:00:00.789Z']
  return db.transaction(async tx => {
    const projectTable = version === 41 ? 'managed_project_skill_installations' : 'managed_skill_installations'
    const scopeColumn = version !== 41 ? 'scope_type, ' : ''
    const personalScope = version !== 41 ? "'user', " : ''
    const projectScope = version !== 41 ? "'project', " : ''
    await tx.run(`INSERT INTO managed_skill_installations (id, ${scopeColumn}workspace_id, user_id, ${columns})
      VALUES (77, ${personalScope}'team', 'author', $1, 1, 'mine', $2, NULL, $3::timestamptz, $4::timestamptz, $5::timestamptz, 'creator', 'editor')`,
    [id, 'a'.repeat(40), ...dates])
    await tx.run(`INSERT INTO ${projectTable} (id, ${scopeColumn}workspace_id, project_id, ${columns})
      VALUES (${version === 41 ? 77 : 92}, ${projectScope}'team', 'project', $1, 2, 'market', $2, 'release-2', $3::timestamptz, $4::timestamptz, $5::timestamptz, 'owner', 'member')`,
    [id, commit, ...dates])
    const [user] = await tx.rows("SELECT * FROM managed_skill_installations WHERE user_id = 'author'")
    const [shared] = await tx.rows(`SELECT * FROM ${projectTable} WHERE project_id = 'project'`)
    return [user, shared] as const
  })
}

test.for(engines)('v41 combines colliding installation IDs and preserves both scoped snapshots ($engine)', async ({ engine, open }, t) => {
  const db = await open()
  t.onTestFinished(() => db.close())
  const [personal, project] = await seedInstallations(db, engine)
  // A damaged copy must be rejected before the old tables or their marker change.
  const copyProject = 'INSERT INTO managed_skill_installations_v42 (scope_type, project_id'
  const corrupted = afterStatement(db, copyProject, async tx => {
    await tx.exec("UPDATE managed_skill_installations_v42 SET updated_by_user_id = 'changed' WHERE scope_type = 'project'")
  })
  await expect(initialize(corrupted, engine)).rejects.toThrow('project records failed verification')
  const marker = () => db.transaction(tx => tx.rows('SELECT version FROM schema_migrations'))
  expect(await marker()).toEqual([{ version: 41 }])
  expect(await db.transaction(tx => tx.rows('SELECT * FROM managed_project_skill_installations'))).toEqual([project])
  if (engine === 'mysql') {
    for (const statement of ['RENAME TABLE managed_skill_installations TO', 'DROP TABLE managed_skill_installations_v41,']) {
      const interrupted = afterStatement(db, statement, async () => { throw new Error('simulated restart') })
      await expect(initialize(interrupted, engine)).rejects.toThrow('simulated restart')
      expect(await marker()).toEqual([{ version: 41 }])
    }
  }
  await initialize(db, engine)
  await initialize(db, engine)
  expect(await marker()).toEqual([{ version: 59 }])
  const author = { workspaceId: 'team', userId: 'author' }
  const skills = new ManagedSkillRepository(auditDatabase(db))
  expect((await skills.versions(author, 'skill-creator')).map(version => version.firstInstalledAt))
    .toEqual(['2026-12-01T00:00:00.123Z', '2026-12-01T00:00:00.123Z'])
  await db.transaction(async tx => {
    const scoped = "scope_type IN ('user', 'project')"
    const [user, shared] = await tx.rows(`SELECT id, workspace_id, scope_type, user_id, project_id, ${columns}
      FROM managed_skill_installations WHERE ${scoped} ORDER BY id`)
    expect(user).toEqual({ ...personal, scope_type: 'user', project_id: null })
    expect(shared).toEqual({ ...project, scope_type: 'project', user_id: null, id: expect.anything() })
    const system = await tx.rows(`SELECT skill_id, source, workspace_id, user_id, project_id, version_number, source_commit, release_request_id
      FROM managed_skill_installations WHERE scope_type = 'system' ORDER BY skill_id`)
    expect(system).toEqual(systemSkills.map(({ id }) => ({
      skill_id: id, source: 'system', workspace_id: null, user_id: null, project_id: null,
      version_number: null, source_commit: null, release_request_id: null,
    })))
    expect(Number(shared!.id)).toBeGreaterThan(77)
    await tx.run(`INSERT INTO managed_skill_installations (scope_type, workspace_id, project_id, ${columns})
      SELECT 'project', workspace_id, 'second', ${columns} FROM managed_skill_installations WHERE scope_type = 'user'`)
    const [next] = await tx.rows("SELECT id FROM managed_skill_installations WHERE project_id = 'second'")
    expect(Number(next!.id)).toBeGreaterThan(Number(shared!.id))
    await tx.run("DELETE FROM projects WHERE workspace_id = 'team' AND project_id = 'project'")
    expect(await tx.rows(`SELECT scope_type FROM managed_skill_installations WHERE ${scoped} ORDER BY id`))
      .toEqual([{ scope_type: 'user' }, { scope_type: 'project' }])
  })
  await expect(db.transaction(tx => tx.rows('SELECT 1 FROM managed_project_skill_installations'))).rejects.toThrow()
})

test.for(localEngines)('v46 backfills install history only for versions with retained managed installs ($engine)', async ({ engine, open }, t) => {
  const db = await open()
  t.onTestFinished(() => db.close())
  await seedInstallations(db, engine, 46)
  const author = { workspaceId: 'team', userId: 'author' }
  const skills = new ManagedSkillRepository(auditDatabase(db))
  const id = 'skill-creator'
  await initialize(db, engine)
  expect(await db.transaction(tx => tx.rows('SELECT version FROM schema_migrations'))).toEqual([{ version: 59 }])
  expect((await skills.versions(author, id)).map(({ version, firstInstalledAt }) => [version, firstInstalledAt])).toEqual([
    [3, undefined], [2, '2026-12-01T00:00:00.123Z'], [1, '2026-12-01T00:00:00.123Z'],
  ])
  await skills.uninstall(author, id)
  await initialize(db, engine)
  expect((await skills.version(author, id, 1)).firstInstalledAt).toBe('2026-12-01T00:00:00.123Z')
})

const mysqlSystemUrl = process.env.TEST_MYSQL_SYSTEM_MIGRATION_URL
const systemEngines = [...localEngines,
  ...(mysqlSystemUrl ? [{ engine: 'mysql', open: () => openMysqlConnection(mysqlSystemUrl) } as const] : [])]

test.for(systemEngines)('v42 preserves installed rows and IDs and seeds global skills once ($engine)', async ({ engine, open }, t) => {
  const db = await open()
  t.onTestFinished(() => db.close())
  const before = await seedInstallations(db, engine, 42)
  const marker = () => db.transaction(tx => tx.rows('SELECT version FROM schema_migrations'))
  const stageCopy = 'INSERT INTO managed_skill_installations_v43 (id,'
  const corrupt = afterStatement(db, stageCopy, async tx => {
    await tx.exec("UPDATE managed_skill_installations_v43 SET installed_at = created_at WHERE scope_type = 'user'")
  })
  await expect(initialize(corrupt, engine)).rejects.toThrow('original installations failed verification')
  expect(await marker()).toEqual([{ version: 42 }])
  if (engine === 'mysql') {
    for (const statement of ['RENAME TABLE managed_skill_installations TO', 'DROP TABLE managed_skill_installations_v42_backup',
      systemSkillSeedStatements(engine)[0]!]) {
      const interrupted = afterStatement(db, statement, async () => { throw new Error('simulated v42 restart') })
      await expect(initialize(interrupted, engine)).rejects.toThrow('simulated v42 restart')
      expect(await marker()).toEqual([{ version: 42 }])
    }
  }
  await initialize(db, engine)
  const snapshot = () => db.transaction(tx => tx.rows(`SELECT id, workspace_id, scope_type, user_id, project_id, ${columns}
    FROM managed_skill_installations ORDER BY id`))
  const after = await snapshot()
  expect(after.filter(row => row.scope_type !== 'system')).toEqual(before)
  expect(after.filter(row => row.scope_type === 'system').map(row => row.skill_id).sort()).toEqual(systemSkills.map(s => s.id).sort())
  expect(await marker()).toEqual([{ version: 59 }])
  await initialize(db, engine)
  expect(await snapshot()).toEqual(after)
  await db.transaction(tx => tx.run("DELETE FROM managed_skill_installations WHERE scope_type = 'system' AND skill_id = 'skill-creator'"))
  await initialize(db, engine)
  const restored = await snapshot()
  expect(restored.filter(row => row.scope_type === 'system').map(row => row.skill_id).sort()).toEqual(systemSkills.map(s => s.id).sort())
  expect(restored.filter(row => row.skill_id !== 'skill-creator' || row.scope_type !== 'system'))
    .toEqual(after.filter(row => row.skill_id !== 'skill-creator' || row.scope_type !== 'system'))
})
