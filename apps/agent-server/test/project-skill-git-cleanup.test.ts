import { publishInternalVersion } from './synced-skill-fixture.js'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { isBuiltin } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMarketItemSchema, createMarketSourceSchema } from '@agent-server/protocol'
import { test } from 'vitest'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { MarketQueries } from '../src/adapters/persistence/market.js'
import { ProjectQueries } from '../src/adapters/persistence/projects.js'
import { lockInstallCatalog } from '../src/adapters/persistence/skill-install-git-operations.js'
import { installedSkillPath, ManagedSkillGit } from '../src/modules/managed-skills/git-repository.js'
import { SkillInstallSync } from '../src/modules/managed-skills/install-sync.js'
import { sourceHash } from '../src/modules/managed-skills/skill-source-digest.js'

test('project deletion preserves shared installed files and recovers abandoned Git writes', async t => {
  const root = await mkdtemp(join(tmpdir(), 'project-skill-delete-'))
  t.onTestFinished(() => rm(root, { recursive: true, force: true }))
  const remote = join(root, 'skills.git')
  execFileSync('git', ['init', '--bare', '--quiet', remote])
  const filesOnBranch = () => execFileSync('git', ['--git-dir', remote, 'ls-tree', '-r', '--name-only', 'installed/shared'], { encoding: 'utf8' })
    .trim().split('\n').filter(Boolean)
  const db = await openDatabase(isBuiltin('node:sqlite') ? { databaseUrl: 'sqlite::memory:' } : {})
  t.onTestFinished(() => db.close())
  const git = new ManagedSkillGit({ remote, workspaceRoot: join(root, 'workspace') })
  const sync = new SkillInstallSync(db, git)
  const projects = new ProjectQueries(db, sync)
  const market = new MarketQueries(db, sync, async () => 'summary')
  const actor = { userId: randomUUID() }
  await new Store(db).ensureLocalActor(actor)
  const username = 'project.owner'
  await db.transaction(tx => tx.run('UPDATE users SET username=$1 WHERE user_id=$2', [username, actor.userId]))
  const first = await projects.create(actor, randomUUID(), { name: 'first', description: 'A', icon: 'folder' })
  const second = await projects.create(actor, randomUUID(), { name: 'second', description: 'B', icon: 'folder' })
  await market.createSource(actor, createMarketSourceSchema.parse({ enabled: true, sourceCode: 'example', kind: 'skill', name: 'Examples',
    gitProvider: 'github', repoUrl: 'https://github.com/example/skills', defaultBranch: 'main' }))
  const item = await market.createItem(actor, createMarketItemSchema.parse({ sourceCode: 'example', kind: 'skill',
    title: 'Summarize', summary: 'Summarize source', repoPath: 'summary', status: 'published' }))
  const files = { directories: [], files: [{ path: 'SKILL.md', content: Buffer.from('---\nname: summary\ndescription: summarize\n---\nbody').toString('base64') }] }
  const commit = await git.syncExternal('example', '1', null, [{ skillCode: 'summary', files }])
  assert.ok(commit)
  await db.transaction(tx => publishInternalVersion(tx, item.id, commit, 1, files))
  for (const { id } of [first, second]) await market.skillInstallations.install(actor, item.id, id)
  const key = 'repo_' + item.id
  const effectivePath = `${username}/example/summary/v1`
  assert.deepEqual(filesOnBranch(), [effectivePath + '/SKILL.md'])
  const operations = await db.transaction(tx => tx.rows(`SELECT owner_user_id, scope_id, target_path
    FROM package_install_git_operations WHERE package_kind='skill' AND kind = 'install' ORDER BY id`))
  assert.deepEqual(operations, [first, second].map(project => ({
    owner_user_id: actor.userId, scope_id: project.id, target_path: effectivePath,
  })))

  // Each project migrates separately. Keep the old tree until the second project has switched.
  const previous = `users/${actor.userId}/${key}/${commit}/${key}`
  await git.ensureInstalled(previous, files)
  await git.removeInstalled(effectivePath)
  await db.transaction(tx => tx.run(`UPDATE package_install_git_operations SET target_path=$1
    WHERE package_kind='skill' AND target_path=$2 AND status='complete'`, [previous, effectivePath]))
  assert.equal((await sync.backfill()).enqueued, 2)
  assert.deepEqual(await sync.recover(1), { processed: 1, failed: 0 })
  assert.deepEqual(filesOnBranch(), [effectivePath + '/SKILL.md', previous + '/SKILL.md'])
  assert.deepEqual(await sync.recover(), { processed: 1, failed: 0 })
  assert.deepEqual(filesOnBranch(), [effectivePath + '/SKILL.md'])
  assert.equal((await sync.backfill()).enqueued, 0)

  // A worker committed the new path, then crashed before advancing the effective project install.
  const updated = { directories: [], files: [...files.files, { path: 'extra.md', content: Buffer.from('new').toString('base64') }] }
  const next = await git.syncExternal('example', '2', commit, [{ skillCode: 'summary', files: updated }])
  assert.ok(next)
  assert.notEqual(next, commit)
  await db.transaction(async tx => {
    await lockInstallCatalog(tx)
    await publishInternalVersion(tx, item.id, next, 2, updated)
    await sync.planInstall(tx, { ownerUserId: actor.userId, projectId: first.id, skillKey: key },
      { source: 'repository', version: 2, commit: next }, { metadata: {
        sourceCode: 'example', sourceName: 'Examples', title: item.title, summary: item.summary,
        authorName: item.authorName, contentHash: sourceHash(updated),
      } })
  })
  await git.ensureInstalled(installedSkillPath(username, key, 'v2', 'example', 'summary'), updated)
  await projects.remove(actor, first.id)
  await sync.recover()
  assert.deepEqual(filesOnBranch(), [effectivePath + '/SKILL.md'])
  assert.deepEqual((await market.skillInstallations.list(actor, 'project')).map(row => row.projectId), [second.id])
  // A deployment without Git access can still remove a project and durably defer physical cleanup.
  await new ProjectQueries(db).remove(actor, second.id)
  assert.deepEqual(await market.skillInstallations.list(actor, 'project'), [])
  assert.deepEqual(filesOnBranch(), [effectivePath + '/SKILL.md'])
  await sync.recover()
  assert.deepEqual(filesOnBranch(), [])
})
