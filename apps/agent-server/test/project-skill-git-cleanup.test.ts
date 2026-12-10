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
import { lockInstallWorkspace } from '../src/adapters/persistence/skill-install-git-operations.js'
import { installedSkillPath, ManagedSkillGit } from '../src/modules/managed-skills/git-repository.js'
import { SkillInstallSync } from '../src/modules/managed-skills/install-sync.js'

test('project deletion preserves shared installed files and recovers abandoned Git writes', async t => {
  const root = await mkdtemp(join(tmpdir(), 'project-skill-delete-'))
  t.onTestFinished(() => rm(root, { recursive: true, force: true }))
  const remote = join(root, 'skills.git')
  execFileSync('git', ['init', '--bare', '--quiet', remote])
  const filesOnBranch = () => execFileSync('git', ['--git-dir', remote, 'ls-tree', '-r', '--name-only', 'installed'], { encoding: 'utf8' })
    .trim().split('\n').filter(Boolean)
  const db = await openDatabase(isBuiltin('node:sqlite') ? { databaseUrl: 'sqlite::memory:' } : {})
  t.onTestFinished(() => db.close())
  const git = new ManagedSkillGit({ remote, cacheDirectory: join(root, 'cache') })
  const sync = new SkillInstallSync(db, git)
  const projects = new ProjectQueries(db, sync)
  const market = new MarketQueries(db, sync)
  const actor = { workspaceId: randomUUID(), userId: randomUUID() }
  await new Store(db).ensureLocalActor(actor)
  const first = await projects.create(actor, randomUUID(), { name: 'first', description: 'A', icon: 'folder' })
  const second = await projects.create(actor, randomUUID(), { name: 'second', description: 'B', icon: 'folder' })
  await market.createSource(actor, createMarketSourceSchema.parse({ sourceCode: 'example', kind: 'skill', name: 'Examples',
    gitProvider: 'github', repoUrl: 'https://github.com/example/skills', defaultBranch: 'main' }))
  const item = await market.createItem(actor, createMarketItemSchema.parse({ sourceCode: 'example', kind: 'skill',
    title: 'Summarize', summary: 'Summarize source', repoPath: 'summary', status: 'published' }))
  const commit = 'a'.repeat(40)
  const files = { directories: [], files: [{ path: 'SKILL.md', content: Buffer.from('---\nname: summary\ndescription: summarize\n---\nbody').toString('base64') }] }
  const load = async () => ({ commit, ...files })
  for (const { id } of [first, second]) await market.skillInstallations.install(actor, item.id, id, load)
  const key = 'repo_' + item.id
  const effectivePath = installedSkillPath(actor.workspaceId, actor.userId, key, commit)
  assert.deepEqual(filesOnBranch(), [effectivePath + '/SKILL.md'])

  // A worker committed the new path, then crashed before advancing the effective project install.
  const next = 'b'.repeat(40)
  await db.transaction(async tx => {
    await lockInstallWorkspace(tx, actor.workspaceId)
    await sync.planInstall(tx, { workspaceId: actor.workspaceId, ownerUserId: actor.userId, projectId: first.id, skillKey: key },
      { source: 'repository', version: null, commit: next })
  })
  await git.ensureInstalled(installedSkillPath(actor.workspaceId, actor.userId, key, next), files)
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
