import { deepStrictEqual, doesNotMatch, rejects, throws } from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { renderDatabaseSchema } from './index.mjs'

function fixtures(engine) {
  const now = engine === 'sqlite' ? '0' : 'CURRENT_TIMESTAMP'
  const audit = 'created_at, updated_at, created_by_user_id, updated_by_user_id'
  const actor = `${now}, ${now}, 'member', 'member'`
  const commit = "'" + 'a'.repeat(40) + "'"
  const skillId = "(SELECT id FROM managed_skills WHERE created_by_user_id = 'member')"
  const install = (scope, user, project) => `INSERT INTO managed_skill_installations
    (scope_type, user_id, project_id, skill_id, skill_code, version_number, source, source_commit, installed_at, ${audit})
    VALUES ('${scope}', ${user}, ${project}, ${skillId}, 'skill-creator', 1, 'mine', ${commit}, ${now}, ${actor})`
  const repository = (scope, user, project, code, version = 1) => `INSERT INTO managed_skill_installations
    (scope_type, user_id, project_id, skill_code, repository_item_id, version_number, installation_metadata, source, source_commit, installed_at, ${audit})
    VALUES ('${scope}', ${user}, ${project}, '${code}', (SELECT id FROM market_items WHERE source_code = 'external'),
      ${version}, '{"title":"Example"}', 'repository', ${commit}, ${now}, ${actor})`
  const userInstall = install('user', "'member'", 'NULL')
  const projectId = "(SELECT id FROM projects WHERE name = '团队项目')"
  const projectInstall = install('project', 'NULL', projectId)
  return {
    setup: `INSERT INTO users (user_id, display_name) VALUES ('member', '成员'), ('colleague', '同事');
      INSERT INTO projects (name, owner_user_id) VALUES ('团队项目', 'member');
      INSERT INTO managed_skills (skill_code, name, summary, ${audit})
        VALUES ('skill-creator', '评审', '检查记录', ${actor}),
          ('skill-creator', '同事的评审', '另一位作者', ${now}, ${now}, 'colleague', 'colleague');
      INSERT INTO managed_skill_installable_versions (skill_id, version_number, draft_commit, name, summary,
        confirmed_by, confirmed_at, ${audit})
        VALUES (${skillId}, 1, ${commit}, '评审', '检查记录', 'member', ${now}, ${actor});
      ${publication(engine, skillId, commit, now, audit, actor)}
      INSERT INTO market_sources (source_code, kind, name, git_provider, repo_url, default_branch, ${audit})
        VALUES ('external', 'skill', '外部', 'gitlab', 'https://git.example.org/team/skills', 'main', ${actor});
      INSERT INTO market_items (source_code, kind, skill_code, title, summary, tags, ${audit})
        VALUES ('external', 'skill', 'skill-creator', '第三方作品', '测试', '${engine === 'sqlite' ? '[]' : '{}'}', ${actor});
      INSERT INTO skill_install_git_operations
        (owner_user_id, scope_type, scope_id, skill_key, kind, source, status, payload, next_attempt_at, ${audit})
        VALUES ('member', 'user', 'member', 'repo_1', 'download', 'repository', 'complete', '{}', ${now}, ${actor});
      ${userInstall}; ${projectInstall};
      INSERT INTO managed_skill_installations (scope_type, skill_code, source, installed_at, ${audit})
        VALUES ('system', 'skill-creator', 'system', ${now}, ${actor});`,
    accepted: repository('project', 'NULL', projectId, '例'.repeat(255)),
    violations: installationViolations({ install, repository, projectId, userInstall, projectInstall, audit, now, actor }),
  }
}

function publication(engine, skillId, commit, now, audit, actor) {
  return `INSERT INTO market_sources (source_code, kind, source_type, name, ${audit})
      VALUES ('official', 'skill', 'official', '官方', ${actor});
    INSERT INTO managed_skill_market_publications (skill_id, request_id, version_number, market_commit,
      category_id, category, category_key, published_at, ${audit})
      VALUES (${skillId}, 'request', 1, ${commit}, 'review', '审核', '审核', ${now}, ${actor});
    INSERT INTO market_items (source_code, kind, source_type, skill_id, skill_code, request_id, title, summary, tags,
      repo_path, repo_path_type, status, published_at, ${audit})
      VALUES ('official', 'skill', 'official', ${skillId}, 'skill-creator', 'request', '评审', '检查记录',
        '${engine === 'sqlite' ? '[]' : '{}'}', NULL, NULL, 'published', ${now}, ${actor});`
}

function installationViolations({ install, repository, projectId, userInstall, projectInstall, audit, now, actor }) {
  return [
    ...['NULL', 0, -1].map(version =>
      [repository('user', "'member'", 'NULL', 'external', version), '23514', /CHECK constraint/]),
    [repository('user', "'member'", 'NULL', 'external') + "; DELETE FROM market_items WHERE source_code = 'external'",
      '23503', /FOREIGN KEY constraint/],
    [repository('user', "'member'", 'NULL', 'skill-creator'), '23505', /UNIQUE constraint/],
    [repository('project', 'NULL', projectId, 'skill-creator'), '23505', /UNIQUE constraint/],
    [repository('user', "'member'", 'NULL', ' '), '23514', /CHECK constraint/],
    [repository('user', "'member'", 'NULL', 'a'.repeat(256)), '23514', /CHECK constraint/],
    ["UPDATE managed_skill_installations SET skill_code = NULL WHERE scope_type = 'user'", '23502', /NOT NULL constraint/],
    ["UPDATE managed_skills SET created_by_user_id = 'member' WHERE created_by_user_id = 'colleague'", '23505', /UNIQUE constraint/],
    ["UPDATE managed_skills SET skill_code = 'Invalid' WHERE created_by_user_id = 'colleague'", '23514', /CHECK constraint/],
    ["UPDATE market_items SET skill_code = 'other' WHERE source_type = 'official'", '23503', /FOREIGN KEY constraint/],
    ["UPDATE managed_skill_installations SET skill_code = 'other' WHERE scope_type = 'user'", '23503', /FOREIGN KEY constraint/],
    ["UPDATE managed_skill_installations SET skill_id = NULL WHERE scope_type = 'user'", '23514', /CHECK constraint/],
    ["UPDATE managed_skill_installations SET skill_id = 1 WHERE scope_type = 'system'", '23514', /CHECK constraint/],
    ...["status = 'pending'", "source = 'mine'", "old_path = 'x'", "target_path = 'y'"].map(set =>
      [`UPDATE skill_install_git_operations SET ${set} WHERE kind = 'download'`, '23514', /CHECK constraint/]),
    [userInstall, '23505', /UNIQUE constraint/],
    [projectInstall, '23505', /UNIQUE constraint/],
    [`INSERT INTO managed_skill_installations (scope_type, skill_id, skill_code, source, installed_at, ${audit})
      VALUES ('system', NULL, 'skill-creator', 'system', ${now}, ${actor})`, '23505', /UNIQUE constraint/],
    ["UPDATE managed_skill_installations SET user_id = 'member' WHERE scope_type = 'system'", '23514', /CHECK constraint/],
    ["UPDATE managed_skill_installations SET source = 'mine' WHERE scope_type = 'system'", '23514', /CHECK constraint/],
    ["UPDATE managed_skill_installations SET version_number = 1 WHERE scope_type = 'system'", '23514', /CHECK constraint/],
    ["UPDATE managed_skill_installations SET source = 'system' WHERE scope_type = 'user'", '23514', /CHECK constraint/],
    ["UPDATE managed_skill_installations SET source_commit = NULL WHERE scope_type = 'project'", '23514', /CHECK constraint/],
    ["UPDATE managed_skill_installations SET user_id = NULL WHERE scope_type = 'user'", '23514', /CHECK constraint/],
    [install('project', 'NULL', 'NULL'), '23514', /CHECK constraint/],
    [install('unsupported', 'NULL', 'NULL'), '23514', /CHECK constraint/],
    [`UPDATE managed_skill_installations SET project_id = ${projectId} WHERE scope_type = 'user'`, '23514', /CHECK constraint/],
    ["UPDATE managed_skill_installations SET scope_type = 'user' WHERE scope_type = 'project'", '23514', /CHECK constraint/],
    ["UPDATE managed_skill_installations SET version_number = 99 WHERE scope_type = 'user'", '23503', /FOREIGN KEY constraint/],
    [install('user', "'missing'", 'NULL'), '23503', /FOREIGN KEY constraint/],
    [install('project', 'NULL', '9999'), '23503', /FOREIGN KEY constraint/],
  ]
}

const deleteProject = "DELETE FROM projects WHERE name = '团队项目'"
const remaining = 'SELECT scope_type, user_id, CAST(skill_id AS TEXT) AS skill_id, skill_code FROM managed_skill_installations ORDER BY scope_type, skill_code'
const expected = [
  { scope_type: 'system', user_id: null, skill_id: null, skill_code: 'skill-creator' },
  { scope_type: 'user', user_id: 'member', skill_id: '1', skill_code: 'skill-creator' },
]

for (const engine of ['postgres', 'mysql', 'sqlite']) {
  test(engine + ' leaves skill installations empty on creation', () => {
    doesNotMatch(renderDatabaseSchema(engine), /INSERT\s+INTO\s+managed_skill_installations/i)
  })
}

test('PostgreSQL enforces skill installation ownership, scoped uniqueness and project deletion', async () => {
  const db = new PGlite()
  try {
    const { setup, accepted, violations } = fixtures('postgres')
    await db.exec(renderDatabaseSchema('postgres') + setup)
    for (const [sql, code] of violations) await rejects(db.exec(sql), { code }, sql)
    await db.exec(accepted)
    await db.exec(deleteProject)
    deepStrictEqual((await db.query(remaining)).rows, expected)
  } finally {
    await db.close()
  }
})

test('SQLite enforces the same skill installation ownership, uniqueness and cascade', () => {
  const { setup, accepted, violations } = fixtures('sqlite')
  const schema = renderDatabaseSchema('sqlite')
  const execute = sql => execFileSync('sqlite3', ['-json', ':memory:'], {
    input: '.bail on\n' + schema + setup + sql + ';', encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'],
  })
  for (const [sql, , error] of violations) throws(() => execute(sql), error, sql)
  deepStrictEqual(JSON.parse(execute(accepted + ';' + deleteProject + ';' + remaining)), expected)
})
