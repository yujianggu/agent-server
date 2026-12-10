import { isBuiltin } from 'node:module'
import { expect, test } from 'vitest'
import { schemaStatementsV50 } from '../schema/index.mjs'
import type { Transaction } from '../src/adapters/persistence/database.js'
import { initializeLegacySchemaToV59 as initialize } from '../src/adapters/persistence/initialize.js'
import { openPgliteConnection } from '../src/adapters/persistence/postgres-connections.js'
import { openSqliteConnection } from '../src/adapters/persistence/sqlite-connection.js'

const engines = [
  { engine: 'postgres', open: openPgliteConnection },
  ...(isBuiltin('node:sqlite') ? [{ engine: 'sqlite', open: () => openSqliteConnection(':memory:') } as const] : []),
] as const
const repoItemId = '8ba1ccfc-c00c-4eb8-9ba1-1cba7095e70b'
const commit = 'a'.repeat(40)
const stamp = new Date('2026-08-23T10:12:13.123Z')
const audit = 'created_at, updated_at, created_by_user_id, updated_by_user_id'
const actorStamp = "$1::timestamptz, $1::timestamptz, 'importer', 'editor'"

async function seedV50Market(tx: Transaction) {
  await tx.run("INSERT INTO workspaces (workspace_id) VALUES ('team')")
  await tx.run("INSERT INTO users (user_id, display_name) VALUES ('owner', 'Author')")
  await tx.run("INSERT INTO workspace_memberships (workspace_id, user_id) VALUES ('team', 'owner')")
  await tx.run(`INSERT INTO market_sources (workspace_id, source_code, kind, source_type, name, name_key, enabled,
    git_provider, repo_url, default_branch, ${audit}) VALUES
    ('team', 'origin', 'skill', 'repository', 'External', 'external', TRUE, 'github', 'https://github.com/example/sk', 'main', ${actorStamp}),
    ('team', 'official-skills', 'skill', 'official', 'Official', 'official', FALSE, NULL, NULL, NULL, ${actorStamp})`, [stamp])

  // The physical IDs of the two v50 item tables can overlap.
  await tx.run(`INSERT INTO market_items (workspace_id, item_id, source_code, kind, title, summary, tags, status,
    repo_path, repo_path_type, repo_ref_type, repo_ref, published_at, ${audit})
    VALUES ('team', $2, 'origin', 'skill', 'Repo title', 'Repo summary', $3, 'published', 'examples/demo', 'directory',
      'tag', 'release-1', $1::timestamptz, ${actorStamp})`, [stamp, repoItemId, ['tag-one', 'tag-two']])
  const sources = { commit, directories: [], files: [{ path: 'SKILL.md', content: 'IyBEZW1vCg==' }] }
  await tx.run(`INSERT INTO repository_skill_snapshots (workspace_id, item_id, commit_sha, source_code, source_name,
    name, summary, sources, ${audit}) VALUES ('team', $2, $3, 'origin', 'External', 'Repo title', 'Version summary',
      $4::jsonb, ${actorStamp})`, [stamp, repoItemId, commit, JSON.stringify(sources)])
  await tx.run(`INSERT INTO managed_skill_installations (workspace_id, user_id, scope_type, repository_item_id,
    source, source_commit, installed_at, ${audit})
    VALUES ('team', 'owner', 'user', $2, 'repository', $3, $1::timestamptz, ${actorStamp})`, [stamp, repoItemId, commit])

  await tx.run(`INSERT INTO managed_skill_spaces (workspace_id, user_id, user_path, ${audit})
    VALUES ('team', 'owner', 'skills/team/Author', ${actorStamp})`, [stamp])
  await tx.run(`INSERT INTO managed_skills (workspace_id, skill_id, owner_user_id, name, summary, ${audit})
    VALUES ('team', 'example', 'owner', 'Draft title', 'Draft summary', ${actorStamp})`, [stamp])
  await tx.run(`INSERT INTO managed_skill_installable_versions (skill_id, version_number, draft_commit, name, summary,
    scenario, trial_result, confirmed_by, confirmed_at, first_installed_at, ${audit})
    VALUES ('example', 1, $2, 'Approved title', 'Approved summary', 'demo', 'passed', 'owner', $1::timestamptz,
      $1::timestamptz, ${actorStamp})`, [stamp, commit])
  await tx.run(`INSERT INTO managed_skill_market_publications (skill_id, request_id, version_number, market_commit,
    category_id, category, category_key, published_at, ${audit})
    VALUES ('example', 'request-one', 1, $2, 'office', '办公', '办公', $1::timestamptz, ${actorStamp})`, [stamp, commit])
  await tx.run(`INSERT INTO managed_skill_market_listing_states (workspace_id, skill_id, request_id, enabled,
    published_at, ${audit}) VALUES ('team', 'example', 'request-one', TRUE, $1::timestamptz, ${actorStamp})`, [stamp])
}

test.for(engines)('v51 preserves external cards, pinned source files and installations alongside official cards ($engine)', async ({ engine, open }, t) => {
  const db = await open()
  t.onTestFinished(() => db.close())
  await db.transaction(async tx => {
    for (const sql of schemaStatementsV50(engine)) await tx.exec(sql)
    await seedV50Market(tx)
  })
  const repoCard = () => db.transaction(tx => tx.rows('SELECT * FROM market_items WHERE item_id = $1', [repoItemId]))
  const joinInstallation = () => db.transaction(tx => tx.rows(`SELECT i.id, i.scope_type, i.user_id, i.source_commit, i.installed_at,
    c.item_id, c.title, s.sources, s.commit_sha, s.created_at FROM managed_skill_installations i
    JOIN repository_skill_snapshots s ON (i.workspace_id, i.repository_item_id, i.source_commit) = (s.workspace_id, s.item_id, s.commit_sha)
    JOIN market_items c ON (s.workspace_id, s.item_id) = (c.workspace_id, c.item_id) WHERE i.source = 'repository'`))
  const [oldCard] = await repoCard()
  const installed = await joinInstallation()
  expect(installed).toHaveLength(1)
  await initialize(db, engine)
  expect(await repoCard()).toEqual([{ ...oldCard, source_type: 'repository', skill_id: null, request_id: null }])
  expect(await joinInstallation()).toEqual(installed)

  const officialCards = () => db.transaction(tx => tx.rows(`SELECT i.id, i.item_id, i.status, i.title, i.summary,
    i.skill_id, i.request_id, s.enabled FROM market_items i JOIN market_sources s
    ON (s.workspace_id, s.source_code) = (i.workspace_id, i.source_code) WHERE i.source_type = 'official'`))
  const official = await officialCards()
  expect(official).toMatchObject([{ status: 'published', title: 'Approved title', summary: 'Approved summary',
    request_id: 'request-one', skill_id: 'example', enabled: false }])
  expect(official[0]!.item_id).not.toBe(repoItemId)
  expect(official[0]!.id).not.toBe(oldCard!.id)
  await initialize(db, engine)
  expect(await officialCards()).toEqual(official)

  // A valid existing card cannot be reassigned to a source of the opposite type.
  await expect(db.transaction(tx => tx.run("UPDATE market_items SET source_code = 'official-skills' WHERE item_id = $1", [repoItemId])))
    .rejects.toThrow()
  await expect(db.transaction(tx => tx.run("UPDATE market_items SET source_code = 'origin' WHERE skill_id = 'example'")))
    .rejects.toThrow()
  await expect(db.transaction(tx => tx.run("UPDATE market_items SET kind = 'plugin' WHERE item_id = $1", [repoItemId])))
    .rejects.toThrow()
  await expect(db.transaction(tx => tx.run('DELETE FROM market_items WHERE item_id = $1', [repoItemId]))).rejects.toThrow()
  await expect(db.transaction(tx => tx.run('DELETE FROM repository_skill_snapshots WHERE item_id = $1', [repoItemId]))).rejects.toThrow()
  expect(await joinInstallation()).toEqual(installed)
})
