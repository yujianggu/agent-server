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
  const workId = kind => `(SELECT id FROM managed_packages WHERE package_kind='${kind}' AND created_by_user_id = 'member')`
  const skillId = workId('skill')
  const install = (scope, user, project, kind = 'skill') => `INSERT INTO managed_package_installations
    (package_kind, scope_type, user_id, project_id, package_id, package_code, version_number, source, source_commit, installed_at, ${audit})
    VALUES ('${kind}', '${scope}', ${user}, ${project}, ${workId(kind)}, 'skill-creator', 1, 'mine', ${commit}, ${now}, ${actor})`
  const repository = (scope, user, project, code, version = 1, kind = 'skill') => `INSERT INTO managed_package_installations
    (package_kind, scope_type, user_id, project_id, package_code, repository_item_id, version_number, installation_metadata, source, source_commit, installed_at, ${audit})
    VALUES ('${kind}', '${scope}', ${user}, ${project}, '${code}', (SELECT id FROM market_items WHERE source_code = 'external'),
      ${version}, '{"title":"Example"}', 'repository', ${commit}, ${now}, ${actor})`
  const userInstall = install('user', "'member'", 'NULL')
  const projectId = "(SELECT id FROM projects WHERE name = '团队项目')"
  const projectInstall = install('project', 'NULL', projectId)
  const pluginId = workId('plugin')
  return {
    setup: `INSERT INTO users (user_id, display_name) VALUES ('member', '成员'), ('colleague', '同事');
      INSERT INTO user_resource_changes (user_id, owner_user_id, resource_type, change_token, ${audit})
        VALUES ('member', 'member', 'skill', 'personal', ${actor}), ('_system', NULL, 'skill', 'shared', ${actor});
      INSERT INTO projects (name, owner_user_id) VALUES ('团队项目', 'member');
      INSERT INTO managed_packages (package_kind, package_code, name, summary, ${audit})
        VALUES ('skill', 'skill-creator', '评审', '检查记录', ${actor}),
          ('skill', 'skill-creator', '同事的评审', '另一位作者', ${now}, ${now}, 'colleague', 'colleague');
      INSERT INTO managed_package_versions (package_kind, package_id, version_number, draft_commit, name, summary,
        confirmed_by, confirmed_at, ${audit})
        VALUES ('skill', ${skillId}, 1, ${commit}, '评审', '检查记录', 'member', ${now}, ${actor});
      ${publication(engine, skillId, commit, now, audit, actor)}
      INSERT INTO market_sources (source_code, kind, name, git_provider, repo_url, default_branch, ${audit})
        VALUES ('external', 'skill', '外部', 'gitlab', 'https://git.example.org/team/skills', 'main', ${actor});
      INSERT INTO market_items (source_code, kind, skill_code, title, summary, tags, ${audit})
        VALUES ('external', 'skill', 'skill-creator', '第三方作品', '测试', '${engine === 'sqlite' ? '[]' : '{}'}', ${actor});
      INSERT INTO package_install_git_operations
        (package_kind, owner_user_id, scope_type, scope_id, package_key, kind, source, status, payload, next_attempt_at, ${audit})
        VALUES ('skill', 'member', 'user', 'member', 'repo_1', 'download', 'repository', 'complete', '{}', ${now}, ${actor});
      ${userInstall}; ${projectInstall};
      INSERT INTO managed_package_installations (package_kind, scope_type, package_code, source, installed_at, ${audit})
        VALUES ('skill', 'system', 'skill-creator', 'system', ${now}, ${actor});`,
    accepted: [
      `INSERT INTO user_resource_changes (user_id, owner_user_id, resource_type, change_token, ${audit})
        VALUES ('member', 'member', 'plugin', 'plugins', ${actor}), ('_system', NULL, 'plugin', 'shared-plugins', ${actor})`,
      `UPDATE package_install_git_operations SET package_kind='plugin', scope_type='system', scope_id='_system',
        kind='cleanup', old_path='previous', package_code='skill-creator'`,
      `UPDATE package_install_git_operations SET kind='install', source_commit=${commit}, version_number=1,
        old_path=NULL, target_path='_system/external/skill-creator/v1'`,
      sameCodePlugin({ pluginId, projectId, install, audit, actor, commit, now }),
      repository('project', 'NULL', projectId, '例'.repeat(255)),
    ].join(';'),
    pluginViolations: [
      ["UPDATE managed_package_versions SET package_digest=NULL WHERE package_kind='plugin'", '23514', /CHECK constraint/],
      ["UPDATE managed_package_versions SET plugin_skills=NULL WHERE package_kind='plugin'", '23514', /CHECK constraint/],
      ["UPDATE managed_package_versions SET package_version=NULL WHERE package_kind='plugin'", '23514', /CHECK constraint/],
      [`UPDATE market_items SET skill_id=${pluginId} WHERE source_type='official'`, '23503', /FOREIGN KEY constraint/],
    ],
    violations: installationViolations({ install, repository, projectId, userInstall, projectInstall, audit, now, actor }),
  }
}

function sameCodePlugin({ pluginId, projectId, install, audit, actor, commit, now }) {
  return `INSERT INTO managed_packages (package_kind, package_code, name, summary, ${audit})
      VALUES ('plugin', 'skill-creator', '插件', '同代号', ${actor});
    INSERT INTO managed_package_versions (package_kind, package_id, version_number, draft_commit, name, summary,
      confirmed_by, confirmed_at, package_version, package_digest, plugin_skills, ${audit})
      VALUES ('plugin', ${pluginId}, 1, ${commit}, '插件', '同代号', 'member', ${now}, '1.0', '${'a'.repeat(64)}', '[]', ${actor});
    INSERT INTO managed_package_releases (package_kind, package_id, request_id, version_number, market_commit,
      category_id, category, category_key, published_at, ${audit})
      VALUES ('plugin', ${pluginId}, 'request', 1, ${commit}, 'review', '审核', '审核', ${now}, ${actor});
    INSERT INTO managed_package_installations (package_kind, scope_type, package_code, source, installed_at, ${audit})
      VALUES ('plugin', 'system', 'skill-creator', 'system', ${now}, ${actor});
    ${install('user', "'member'", 'NULL', 'plugin')};
    ${install('project', 'NULL', projectId, 'plugin')}`
}

function publication(engine, skillId, commit, now, audit, actor) {
  return `INSERT INTO market_sources (source_code, kind, source_type, name, ${audit})
      VALUES ('official', 'skill', 'official', '官方', ${actor});
    INSERT INTO managed_package_releases (package_kind, package_id, request_id, version_number, market_commit,
      category_id, category, category_key, published_at, ${audit})
      VALUES ('skill', ${skillId}, 'request', 1, ${commit}, 'review', '审核', '审核', ${now}, ${actor});
    INSERT INTO market_items (source_code, kind, source_type, skill_id, skill_code, request_id, title, summary, tags,
      repo_path, repo_path_type, status, published_at, ${audit})
      VALUES ('official', 'skill', 'official', ${skillId}, 'skill-creator', 'request', '评审', '检查记录',
        '${engine === 'sqlite' ? '[]' : '{}'}', NULL, NULL, 'published', ${now}, ${actor});`
}

function installationViolations({ install, repository, projectId, userInstall, projectInstall, audit, now, actor }) {
  return [
    ["INSERT INTO users (user_id, display_name) VALUES ('_system', 'reserved')", '23514', /CHECK constraint/],
    ["UPDATE user_resource_changes SET owner_user_id='member' WHERE user_id='_system'", '23514', /CHECK constraint/],
    ["UPDATE user_resource_changes SET resource_type='expert' WHERE user_id='_system'", '23514', /CHECK constraint/],
    ["UPDATE user_resource_changes SET owner_user_id=NULL WHERE user_id='member'", '23514', /CHECK constraint/],
    ["UPDATE user_resource_changes SET owner_user_id='colleague' WHERE user_id='member'", '23514', /CHECK constraint/],
    ["UPDATE user_resource_changes SET user_id='missing', owner_user_id='missing' WHERE user_id='member'", '23503', /FOREIGN KEY constraint/],
    ["UPDATE package_install_git_operations SET scope_type='system', scope_id='_system' WHERE kind='download'", '23514', /CHECK constraint/],
    [repository('user', "'member'", 'NULL', 'external', 1, 'plugin'), '23503', /FOREIGN KEY constraint/],
    ["UPDATE managed_package_installations SET package_kind='plugin' WHERE scope_type='user'", '23503', /FOREIGN KEY constraint/],
    ["UPDATE managed_package_releases SET package_kind='plugin'", '23503', /FOREIGN KEY constraint/],
    ["UPDATE managed_package_versions SET plugin_skills='[]'", '23514', /CHECK constraint/],
    ["UPDATE managed_package_installations SET package_kind='unknown' WHERE scope_type='system'", '23514', /CHECK constraint/],
    [`UPDATE package_install_git_operations SET package_kind='plugin', scope_type='system', scope_id='member',
      kind='cleanup', old_path='previous', package_code='skill-creator'`, '23514', /CHECK constraint/],
    ["UPDATE package_install_git_operations SET package_kind='unknown'", '23514', /CHECK constraint/],
    ...['NULL', 0, -1].map(version =>
      [repository('user', "'member'", 'NULL', 'external', version), '23514', /CHECK constraint/]),
    [repository('user', "'member'", 'NULL', 'external') + "; DELETE FROM market_items WHERE source_code = 'external'",
      '23503', /FOREIGN KEY constraint/],
    [repository('user', "'member'", 'NULL', 'skill-creator'), '23505', /UNIQUE constraint/],
    [repository('project', 'NULL', projectId, 'skill-creator'), '23505', /UNIQUE constraint/],
    [repository('user', "'member'", 'NULL', ' '), '23514', /CHECK constraint/],
    [repository('user', "'member'", 'NULL', 'a'.repeat(256)), '23514', /CHECK constraint/],
    ["UPDATE managed_package_installations SET package_code = NULL WHERE scope_type = 'user'", '23502', /NOT NULL constraint/],
    ["UPDATE managed_packages SET created_by_user_id = 'member' WHERE created_by_user_id = 'colleague'", '23505', /UNIQUE constraint/],
    ["UPDATE managed_packages SET package_code = 'Invalid' WHERE created_by_user_id = 'colleague'", '23514', /CHECK constraint/],
    ["UPDATE market_items SET skill_code = 'other' WHERE source_type = 'official'", '23503', /FOREIGN KEY constraint/],
    ["UPDATE managed_package_installations SET package_code = 'other' WHERE scope_type = 'user'", '23503', /FOREIGN KEY constraint/],
    ["UPDATE managed_package_installations SET package_id = NULL WHERE scope_type = 'user'", '23514', /CHECK constraint/],
    ["UPDATE managed_package_installations SET package_id = 1 WHERE scope_type = 'system'", '23514', /CHECK constraint/],
    ...["status = 'pending'", "source = 'mine'", "old_path = 'x'", "target_path = 'y'"].map(set =>
      [`UPDATE package_install_git_operations SET ${set} WHERE kind = 'download'`, '23514', /CHECK constraint/]),
    [userInstall, '23505', /UNIQUE constraint/],
    [projectInstall, '23505', /UNIQUE constraint/],
    [`INSERT INTO managed_package_installations (package_kind, scope_type, package_id, package_code, source, installed_at, ${audit})
      VALUES ('skill', 'system', NULL, 'skill-creator', 'system', ${now}, ${actor})`, '23505', /UNIQUE constraint/],
    ["UPDATE managed_package_installations SET user_id = 'member' WHERE scope_type = 'system'", '23514', /CHECK constraint/],
    ["UPDATE managed_package_installations SET source = 'mine' WHERE scope_type = 'system'", '23514', /CHECK constraint/],
    ["UPDATE managed_package_installations SET version_number = 1 WHERE scope_type = 'system'", '23514', /CHECK constraint/],
    ["UPDATE managed_package_installations SET source = 'system' WHERE scope_type = 'user'", '23514', /CHECK constraint/],
    ["UPDATE managed_package_installations SET source_commit = NULL WHERE scope_type = 'project'", '23514', /CHECK constraint/],
    ["UPDATE managed_package_installations SET user_id = NULL WHERE scope_type = 'user'", '23514', /CHECK constraint/],
    [install('project', 'NULL', 'NULL'), '23514', /CHECK constraint/],
    [install('unsupported', 'NULL', 'NULL'), '23514', /CHECK constraint/],
    [`UPDATE managed_package_installations SET project_id = ${projectId} WHERE scope_type = 'user'`, '23514', /CHECK constraint/],
    ["UPDATE managed_package_installations SET scope_type = 'user' WHERE scope_type = 'project'", '23514', /CHECK constraint/],
    ["UPDATE managed_package_installations SET version_number = 99 WHERE scope_type = 'user'", '23503', /FOREIGN KEY constraint/],
    [install('user', "'missing'", 'NULL'), '23503', /FOREIGN KEY constraint/],
    [install('project', 'NULL', '9999'), '23503', /FOREIGN KEY constraint/],
  ]
}

const deleteProject = "DELETE FROM projects WHERE name = '团队项目'"
const remaining = 'SELECT package_kind, scope_type, user_id, package_code FROM managed_package_installations ORDER BY package_kind, scope_type'
const expected = ['plugin', 'skill'].flatMap(package_kind => [
  { package_kind, scope_type: 'system', user_id: null, package_code: 'skill-creator' },
  { package_kind, scope_type: 'user', user_id: 'member', package_code: 'skill-creator' },
])

for (const engine of ['postgres', 'mysql', 'sqlite']) {
  test(engine + ' leaves package installations empty on creation', () => {
    doesNotMatch(renderDatabaseSchema(engine), /INSERT\s+INTO\s+managed_package_installations/i)
  })
}

test('PostgreSQL isolates same-code skill and plugin installations and enforces project deletion', async () => {
  const db = new PGlite()
  try {
    const { setup, accepted, violations, pluginViolations } = fixtures('postgres')
    await db.exec(renderDatabaseSchema('postgres') + setup)
    for (const [sql, code] of violations) await rejects(db.exec(sql), { code }, sql)
    await db.exec(accepted)
    for (const [sql, code] of pluginViolations) await rejects(db.exec(sql), { code }, sql)
    await db.exec(deleteProject)
    deepStrictEqual((await db.query(remaining)).rows, expected)
  } finally {
    await db.close()
  }
})

test('SQLite enforces package ownership, typed uniqueness and project deletion', () => {
  const { setup, accepted, violations, pluginViolations } = fixtures('sqlite')
  const schema = renderDatabaseSchema('sqlite')
  const execute = sql => execFileSync('sqlite3', ['-json', ':memory:'], {
    input: '.bail on\n' + schema + setup + sql + ';', encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'],
  })
  for (const [sql, , error] of violations) throws(() => execute(sql), error, sql)
  for (const [sql, , error] of pluginViolations) throws(() => execute(accepted + ';' + sql), error, sql)
  deepStrictEqual(JSON.parse(execute(accepted + ';' + deleteProject + ';' + remaining)), expected)
})
