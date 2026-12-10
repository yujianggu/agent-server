import { deepStrictEqual, rejects, throws } from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { renderDatabaseSchema, systemSkillSeedStatements } from './index.mjs'

function fixtures(engine) {
  const now = engine === 'sqlite' ? '0' : 'CURRENT_TIMESTAMP'
  const audit = 'created_at, updated_at, created_by_user_id, updated_by_user_id'
  const actor = `${now}, ${now}, 'member', 'member'`
  const commit = "'" + 'a'.repeat(40) + "'"
  const install = (scope, user, project) => `INSERT INTO managed_skill_installations
    (workspace_id, scope_type, user_id, project_id, skill_id, version_number, source, source_commit, installed_at, ${audit})
    VALUES ('ws', '${scope}', ${user}, ${project}, 'skill-creator', 1, 'mine', ${commit}, ${now}, ${actor})`
  const userInstall = install('user', "'member'", 'NULL')
  const projectId = "(SELECT id FROM projects WHERE workspace_id = 'ws' AND name = '团队项目')"
  const projectInstall = install('project', 'NULL', projectId)
  return {
    setup: `INSERT INTO workspaces (workspace_id) VALUES ('ws');
      INSERT INTO users (user_id, display_name) VALUES ('member', '成员');
      INSERT INTO workspace_memberships (workspace_id, user_id) VALUES ('ws', 'member');
      INSERT INTO projects (workspace_id, name, owner_user_id) VALUES ('ws', '团队项目', 'member');
      INSERT INTO managed_skill_spaces (workspace_id, user_id, user_path, ${audit})
        VALUES ('ws', 'member', 'user', ${actor});
      INSERT INTO managed_skills (workspace_id, skill_id, owner_user_id, name, summary, ${audit})
        VALUES ('ws', 'skill-creator', 'member', '评审', '检查记录', ${actor});
      INSERT INTO managed_skill_installable_versions (skill_id, version_number, draft_commit, name, summary,
        scenario, trial_result, confirmed_by, confirmed_at, ${audit})
        VALUES ('skill-creator', 1, ${commit}, '评审', '检查记录', '评审变更', '成功', 'member', ${now}, ${actor});
      ${userInstall}; ${projectInstall};
      DELETE FROM managed_skill_installations WHERE scope_type = 'system' AND skill_id = 'skill-creator';
      ${systemSkillSeedStatements(engine).join('\n')}
      ${systemSkillSeedStatements(engine).join('\n')}`,
    violations: [
      [userInstall, '23505', /UNIQUE constraint/],
      [projectInstall, '23505', /UNIQUE constraint/],
      [`INSERT INTO managed_skill_installations (scope_type, skill_id, source, installed_at, ${audit})
        VALUES ('system', 'skill-creator', 'system', ${now}, ${actor})`, '23505', /UNIQUE constraint/],
      ["UPDATE managed_skill_installations SET workspace_id = 'ws' WHERE scope_type = 'system'", '23514', /CHECK constraint/],
      ["UPDATE managed_skill_installations SET source = 'mine' WHERE scope_type = 'system'", '23514', /CHECK constraint/],
      ["UPDATE managed_skill_installations SET version_number = 1 WHERE scope_type = 'system'", '23514', /CHECK constraint/],
      ["UPDATE managed_skill_installations SET source = 'system' WHERE scope_type = 'user'", '23514', /CHECK constraint/],
      ["UPDATE managed_skill_installations SET source_commit = NULL WHERE scope_type = 'project'", '23514', /CHECK constraint/],
      ["UPDATE managed_skill_installations SET workspace_id = NULL WHERE scope_type = 'user'", '23514', /CHECK constraint/],
      [install('project', 'NULL', 'NULL'), '23514', /CHECK constraint/],
      [install('workspace', 'NULL', 'NULL'), '23514', /CHECK constraint/],
      [`UPDATE managed_skill_installations SET project_id = ${projectId} WHERE scope_type = 'user'`, '23514', /CHECK constraint/],
      ["UPDATE managed_skill_installations SET scope_type = 'user' WHERE scope_type = 'project'", '23514', /CHECK constraint/],
      [install('user', "'missing'", 'NULL'), '23503', /FOREIGN KEY constraint/],
      [install('project', 'NULL', '9999'), '23503', /FOREIGN KEY constraint/],
    ],
  }
}

const deleteProject = "DELETE FROM projects WHERE workspace_id = 'ws' AND name = '团队项目'"
const remaining = 'SELECT scope_type, user_id, skill_id FROM managed_skill_installations ORDER BY scope_type, skill_id'
const expected = [
  { scope_type: 'system', user_id: null, skill_id: 'skill-creator' },
  { scope_type: 'system', user_id: null, skill_id: 'skill-installer' },
  { scope_type: 'user', user_id: 'member', skill_id: 'skill-creator' },
]

test('PostgreSQL enforces skill installation ownership, scoped uniqueness and project deletion', async () => {
  const db = new PGlite()
  try {
    const { setup, violations } = fixtures('postgres')
    await db.exec(renderDatabaseSchema('postgres') + setup)
    for (const [sql, code] of violations) await rejects(db.exec(sql), { code }, sql)
    await db.exec(deleteProject)
    deepStrictEqual((await db.query(remaining)).rows, expected)
  } finally {
    await db.close()
  }
})

test('SQLite enforces the same skill installation ownership, uniqueness and cascade', () => {
  const { setup, violations } = fixtures('sqlite')
  const schema = renderDatabaseSchema('sqlite')
  const execute = sql => execFileSync('sqlite3', ['-json', ':memory:'], {
    input: '.bail on\n' + schema + setup + sql + ';', encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'],
  })
  for (const [sql, , error] of violations) throws(() => execute(sql), error, sql)
  deepStrictEqual(JSON.parse(execute(deleteProject + ';' + remaining)), expected)
})
