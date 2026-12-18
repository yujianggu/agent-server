import type { Database } from '../src/adapters/persistence/database.js'

// Call under the account's audit context so the managed skill is owned by this user.
export async function seedAdminSkillInstallations(database: Database, userId: string) {
  const installedAt = new Date('2026-12-01T02:00:00.123Z')
  const commit = 'a'.repeat(40)
  await database.transaction(async tx => {
    await tx.run(`INSERT INTO projects (id, name, description, owner_user_id)
      VALUES (9007199254740993, '设备巡检', 'private project details', $1)`, [userId])
    await tx.run(`INSERT INTO managed_packages (package_kind, id, package_code, name, summary)
      VALUES ('skill', 123, 'report-tools', '新草稿名称', 'private draft')`)
    await tx.run(`INSERT INTO managed_package_versions
      (package_kind, package_id, version_number, draft_commit, name, summary, confirmed_by, confirmed_at)
      VALUES ('skill', 123, 2, $1, '报表工具', 'private summary', $2, now()),
             ('skill', 123, 3, $3, '新版本名称', 'private summary', $2, now())`,
    [commit, userId, 'c'.repeat(40)])
    await tx.run(`INSERT INTO managed_package_installations
      (package_kind, id, scope_type, user_id, package_id, package_code, version_number, source, source_commit, installed_at)
      VALUES ('skill', 9007199254740993, 'user', $1, 123, 'report-tools', 2, 'mine', $2, $3)`, [userId, commit, installedAt])

    await tx.run(`INSERT INTO market_sources (source_code, kind, name, git_provider, repo_url, default_branch, enabled)
      VALUES ('reports', 'skill', '已停用仓库', 'github', 'https://github.com/example/reports', 'main', false)`)
    await tx.run(`INSERT INTO market_items (id, source_code, kind, skill_code, title, summary, tags, repo_path, status, published_at)
      VALUES (321, 'reports', 'skill', 'report-tools', '新卡片名称', 'private summary', $1, 'tools', 'unlisted', now())`, [[]])
    const metadata = { sourceName: '数据仓库', sourceCode: 'reports', title: '外部报表工具', authorName: 'Author',
      summary: 'installation summary', contentHash: 'd'.repeat(64) }
    await tx.run(`INSERT INTO managed_package_installations
      (package_kind, id, scope_type, project_id, repository_item_id, package_code, version_number,
       source, source_commit, installed_at, installation_metadata)
      VALUES ('skill', 9007199254740994, 'project', 9007199254740993, 321, 'report-tools', 3, 'repository', $1, $2, $3::jsonb)`,
    ['b'.repeat(40), installedAt, metadata])
  })
}
