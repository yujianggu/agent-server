import { insertOfficialMarketSources } from './official-market-fixture.js'
import { publishInternalVersion } from './synced-skill-fixture.js'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { createMarketItemSchema, createProjectSchema, marketItemPageSchema, repositorySkillInstallationSchema,
  skillMarketItemsSchema, type MarketItem, type MarketSource } from '@agent-server/protocol'
import { SkillInstallSync, type InstalledProjectionGit } from '../src/modules/managed-skills/install-sync.js'
import { test, type TestContext } from 'vitest'
import { openDatabase, type Database } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { MarketQueries } from '../src/adapters/persistence/market.js'
import { seedOpenAiSkills } from '../src/adapters/persistence/seed-openai-skills.js'
import { ManagedPluginRepository } from '../src/modules/managed-plugins/repository.js'
import { ManagedSkillRepository } from '../src/modules/managed-skills/repository.js'
import { MockProvider } from '../src/adapters/providers/index.js'
import { createAgentServer } from '../src/server.js'

type Audience = 'owner' | 'member' | 'other' | 'anonymous'
type MarketPage = { items: MarketItem[]; categories: string[]; nextCursor: string | null }
type Sources = { sources: MarketSource[]; canManage: boolean }

const codeForPath = async (_source: unknown, input: { repoPath: string; status?: string }) =>
  createHash('sha256').update(input.repoPath).digest('hex')

async function start(t: TestContext, loadCode = codeForPath, read?: InstalledProjectionGit['read'], pluginGit?: InstalledProjectionGit) {
  const owner = { userId: randomUUID() }
  const member = { userId: randomUUID() }
  const other = { userId: randomUUID() }
  const identities = { owner, member, other }
  const database = await openDatabase({ databaseUrl: process.env.TEST_DATABASE_URL })
  const sync = new SkillInstallSync(database, {
    read: read ?? (async () => { throw new Error('Unexpected Git read') }),
    ensureInstalled: async () => undefined, removeInstalled: async () => undefined,
  })
  const pluginSync = pluginGit && new SkillInstallSync(database, pluginGit, 'plugin')
  const store = new Store(database, sync, loadCode, undefined, pluginSync)
  const app = createAgentServer({
    store, provider: new MockProvider(), marketAdminUserIds: [owner.userId],
    identity(request) {
      const key = request.headers.authorization
      return typeof key === 'string' && Object.hasOwn(identities, key) ? identities[key as keyof typeof identities] : null
    },
  })
  t.onTestFinished(() => app.close())
  for (const actor of Object.values(identities)) await store.ensureLocalActor(actor)
  const origin = await app.start(0)
  return { origin, owner, member, other, database, store, request(path: string, audience: Audience = 'owner', method = 'GET', body?: unknown) {
    return fetch(`${origin}/api/v1/market${path}`, {
      method, headers: { Authorization: audience, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  } }
}

async function data<T>(response: Response, status = 200): Promise<T> {
  const body = await response.json() as { success: boolean; data: T }
  assert.equal(response.status, status, JSON.stringify(body))
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal(body.success, true)
  return body.data
}

async function error(response: Response, status: number, code: string) {
  const body = await response.json() as { success: boolean; error?: { code: string } }
  assert.equal(response.status, status, JSON.stringify(body))
  assert.equal(body.success, false)
  assert.equal(body.error?.code, code)
}

function source(sourceCode: string, name: string, gitProvider = 'gitlab', kind = 'skill') {
  return { sourceCode, name, kind, enabled: true, gitProvider, repoUrl: gitProvider === 'gitlab' ? 'https://git.example.org/team/apps/catalog' : 'https://github.com/team/catalog', defaultBranch: 'main' }
}

function item(sourceCode: string, repoPath: string, extras: object = {}) {
  return { sourceCode, kind: 'skill', title: '质量报告', summary: '生成质量报告。', repoPath, ...extras }
}

function reviewed(card: MarketItem) {
  const { sourceCode, skillCode, title, status, repoPath, repoPathType, repoRefType, repoRef } = card
  assert.ok(skillCode)
  return { sourceCode, skillCode, title, status, repoPath, repoPathType, repoRefType, repoRef, expectedVersion: card.version ?? null }
}

function excludedSkills(database: Database, sourceCode: string) {
  return database.transaction(tx => tx.rows(`SELECT e.skill_code FROM market_source_item_exclusions e
    JOIN market_sources s ON e.source_id = s.id WHERE s.source_code = $1`, [sourceCode]))
}

test('only an admin can remove a withdrawn external skill after all installations and Git operations finish', async t => {
  const code = 'repo-' + randomUUID()
  const commit = 'a'.repeat(40)
  const content = Buffer.from('---\nname: report\ndescription: Example\n---\nExample').toString('base64')
  const snapshot = { commit, directories: [], files: [{ path: 'SKILL.md', content }] }
  const { owner, member, database, store, request } = await start(t, async () => 'report', async (branch, path, revision) => {
    assert.deepEqual([branch, path, revision], ['external/' + code, 'skills/report', commit])
    return snapshot
  })
  const market = store.market
  const project = await store.projectManagement.create(member, randomUUID(),
    createProjectSchema.parse({ name: 'Project', description: 'Test project', icon: 'folder' }))
  await data(await request('/admin/sources', 'owner', 'POST', source(code, code)), 201)
  const card = await data<MarketItem>(await request('/admin/items', 'owner', 'POST', item(code, 'report', { status: 'published' })), 201)
  const legacy = randomUUID()
  await database.transaction(tx => tx.run('INSERT INTO market_item_legacy_ids (legacy_id, item_id) VALUES ($1, CAST($2 AS BIGINT))', [legacy, card.id]))
  await error(await request('/admin/items/' + card.id, 'owner', 'DELETE', reviewed(card)), 404, 'NOT_FOUND')
  await assert.rejects(market.deleteItem(owner, card.id, reviewed(card)), { code: 'FORBIDDEN' })
  const page = () => market.skillItemsPage(owner, { page: 1, limit: 20, sourceCode: code })
  await assert.rejects(page(), { code: 'FORBIDDEN' })
  async function checkRestrictions(blocker: MarketItem['deletionBlocker'], count = 0) {
    const [current] = marketItemPageSchema.parse(await page()).items
    assert.equal(current?.id, card.id)
    assert.equal(current.deletionBlocker, blocker)
    assert.equal(current.installationCount, count)
  }
  await database.transaction(tx => tx.run("UPDATE users SET platform_role = 'admin' WHERE user_id = $1", [owner.userId]))
  await assert.rejects(market.deleteItem(owner, card.id, reviewed(card)), { code: 'MARKET_ITEM_PUBLISHED' })
  const installs = market.skillInstallations
  await assert.rejects(installs.install(member, card.id), { code: 'MARKET_SKILL_NOT_SYNCED' })
  await database.transaction(tx => publishInternalVersion(tx, card.id, commit, 1, snapshot))
  const installPath = '/items/' + card.id + '/installation'
  await data(await request(installPath, 'member', 'PUT'))
  const projectInstall = repositorySkillInstallationSchema.parse(await data(await request(installPath + '?projectId=' + project.id, 'member', 'PUT')))
  assert.equal(projectInstall.skillCode, card.skillCode)
  assert.equal(projectInstall.projectName, project.name)
  assert.equal(projectInstall.pluginCode, undefined)
  await checkRestrictions('published', 2)
  for (const path of ['/items?kind=skill', '/admin/items?kind=skill']) {
    const [listed] = (await data<MarketPage>(await request(path + '&sourceCode=' + code))).items
    assert.ok(listed && !('deletionBlocker' in listed) && !('installationCount' in listed))
  }
  const installed = await database.transaction(tx => tx.rows(`SELECT scope_type, version_number, source_commit, installation_metadata
    FROM managed_package_installations WHERE package_kind='skill' AND repository_item_id=CAST($1 AS BIGINT) ORDER BY scope_type`, [card.id]))
  assert.deepEqual(installed.map(row => row.scope_type), ['project', 'user'])
  for (const row of installed) {
    assert.equal(row.version_number, 1)
    assert.equal(row.source_commit, commit)
    assert.equal((row.installation_metadata as { sourceCode: string }).sourceCode, code)
  }
  const withdrawn = await market.updateItem(owner, card.id, { status: 'unlisted', expected: reviewed(await market.item(owner, card.id)) })
  const remove = () => market.deleteItem(owner, card.id, reviewed(withdrawn))
  await checkRestrictions('installed', 2)
  await assert.rejects(remove(), { code: 'MARKET_ITEM_IN_USE' })
  await installs.uninstall(member, card.id)
  await checkRestrictions('installed', 1)
  await assert.rejects(remove(), { code: 'MARKET_ITEM_IN_USE' })
  await installs.uninstall(member, card.id, project.id)
  const { insertGitOperation, finishGitOperation } = await import('../src/adapters/persistence/skill-install-git-operations.js')
  const path = (key: string) => `users/${member.userId}/repo_${key}/${'a'.repeat(40)}/repo_${key}`
  for (const operation of [
    { skillKey: 'repo_' + legacy, oldPath: 'pending-path' },
    { skillKey: 'repo_' + card.id, oldPath: 'pending-path' },
    { skillKey: '7', oldPath: path(legacy) },
    { skillKey: '7', oldPath: null, targetPath: path(card.id) },
    { skillKey: '7', oldPath: null, targetPath: 'pending-path', payload: { oldSkillKey: 'repo_' + legacy } },
  ]) {
    const targetPath = operation.targetPath ?? null
    const id = await database.transaction(tx => insertGitOperation(tx, {
      ownerUserId: member.userId, scopeType: 'user', scopeId: member.userId,
      skillKey: operation.skillKey, skillCode: 'report', kind: targetPath ? 'install' : 'cleanup',
      source: operation.skillKey === '7' ? 'mine' : 'repository', sourceCommit: targetPath ? 'a'.repeat(40) : null,
      versionNumber: null, releaseRequestId: null, targetPath, payload: operation.payload ?? {}, oldPath: operation.oldPath,
    }))
    await checkRestrictions('pending')
    await assert.rejects(remove(), { code: 'MARKET_ITEM_IN_USE' })
    await database.transaction(tx => finishGitOperation(tx, id))
  }
  assert.deepEqual(await excludedSkills(database, code), [])
  await checkRestrictions(null)
  for (const expectedVersion of [null, 2]) {
    await assert.rejects(market.deleteItem(owner, card.id, { ...reviewed(withdrawn), expectedVersion }), { code: 'MARKET_ITEM_CHANGED' })
  }
  assert.deepEqual(await excludedSkills(database, code), [])
  assert.equal(await market.deleteItem(owner, card.id, { ...reviewed(withdrawn), expectedVersion: 1 }), card.id)
  assert.deepEqual(await excludedSkills(database, code), [{ skill_code: 'report' }])
  assert.deepEqual(await database.transaction(tx => tx.rows('SELECT 1 FROM market_item_legacy_ids WHERE legacy_id = $1', [legacy])), [])
  const replacement = await data<MarketItem>(await request('/admin/items', 'owner', 'POST', item(code, 'report')), 201)
  assert.notEqual(replacement.id, card.id)
  await assert.rejects(remove(), { code: 'NOT_FOUND' })
})

test.for(['report', '报表_100%'])('pending path references protect only the exact external card across layouts (%s)', async (skillCode, t) => {
  const { owner, member, database, request } = await start(t, async () => skillCode)
  const segment = skillCode === 'report' ? skillCode : '~' + createHash('sha256').update(skillCode).digest('hex')
  const market = new MarketQueries(database)
  const code = 'repo-' + randomUUID()
  await data(await request('/admin/sources', 'owner', 'POST', source(code, code)), 201)
  const card = await data<MarketItem>(await request('/admin/items', 'owner', 'POST', item(code, 'report')), 201)
  const legacy = randomUUID()
  await database.transaction(async tx => {
    await tx.run("UPDATE users SET platform_role = 'admin' WHERE user_id = $1", [owner.userId])
    await tx.run('INSERT INTO market_item_legacy_ids (legacy_id, item_id) VALUES ($1, CAST($2 AS BIGINT))', [legacy, card.id])
  })
  const remove = () => market.deleteItem(owner, card.id, reviewed(card))
  const blocker = async () => (await market.skillItemsPage(owner, { page: 1, limit: 1, sourceCode: code })).items[0]?.deletionBlocker
  const { insertGitOperation, finishGitOperation } = await import('../src/adapters/persistence/skill-install-git-operations.js')
  const queue = (oldPath: string | null, targetPath: string | null = null) => database.transaction(tx => insertGitOperation(tx, {
    ownerUserId: member.userId, scopeType: 'user', scopeId: member.userId, skillKey: '7',
    skillCode, kind: targetPath ? 'install' : 'cleanup', source: 'mine', sourceCommit: targetPath ? 'b'.repeat(64) : null,
    versionNumber: null, releaseRequestId: null, targetPath, payload: {}, oldPath,
  }))
  const sha = 'a'.repeat(40)
  for (const { oldPath, targetPath } of [
    { oldPath: `a.b/${code}/${segment}/v1` },
    { oldPath: null, targetPath: `a.b/${code}/${segment}/v123` },
    { oldPath: `users/a.b/repo_${card.id}/${sha}/repo_${card.id}` },
    { oldPath: `a.b/repo-${code}/report--${card.id}/sha-${sha}` },
    { oldPath: null, targetPath: `a.b/repo-${code}/skill--${legacy}/sha-${'b'.repeat(64)}` },
  ]) {
    const id = await queue(oldPath, targetPath)
    assert.equal(await blocker(), 'pending')
    await assert.rejects(remove(), { code: 'MARKET_ITEM_IN_USE' })
    await database.transaction(tx => finishGitOperation(tx, id))
  }
  const unrelated = [
    await queue(`a.b/${code}-other/${segment}/v1`),
    await queue(`a.b/${code}/report-two/v1`),
    await queue(null, `a.b/other-${code}/${segment}/v123`),
    await queue(`a.b/official/report--${card.id}/v1`),
    await queue(`a.b/repo-${code}/report--${card.id}0/sha-${sha}`),
    await queue(`a.b/repo-${code}/report--9${card.id}/sha-${sha}`),
  ]
  assert.equal(await blocker(), null)
  assert.equal(await remove(), card.id)
  assert.deepEqual(await excludedSkills(database, code), [])
  for (const id of unrelated) await database.transaction(tx => finishGitOperation(tx, id))
})

test('reserves normalized skill codes per source, including drafts and unlisted cards', async t => {
  const { request } = await start(t, async (_, input) => input.repoPath === 'other' ? 'other' : '  RePoRt  ')
  for (const code of ['one', 'two']) await data(await request('/admin/sources', 'owner', 'POST', source(code, code)), 201)
  const create = (code: string, path: string, extra = {}) => request('/admin/items', 'owner', 'POST', item(code, path, extra))
  const patch = (id: string, extra: object) => request('/admin/items/' + id, 'owner', 'PATCH', extra)
  await error(await create('one', 'fake', { skillCode: 'forged' }), 400, 'INVALID_INPUT')
  const draft = await data<MarketItem>(await create('one', 'a'), 201)
  assert.equal(draft.skillCode, 'report')
  await error(await create('one', 'b'), 409, 'MARKET_SKILL_CODE_CONFLICT')
  const other = await data<MarketItem>(await create('one', 'other'), 201)
  await error(await patch(other.id, { repoPath: 'c', expectedRevision: other.revision }), 409, 'MARKET_SKILL_CODE_CONFLICT')
  const second = await data<MarketItem>(await create('two', 'b', { status: 'published' }), 201)
  await error(await patch(second.id, { sourceCode: 'one', expectedRevision: second.revision }), 409, 'MARKET_SKILL_CODE_CONFLICT')
  const published = await data<MarketItem>(await patch(draft.id, { status: 'published', expectedRevision: draft.revision }))
  assert.equal(skillMarketItemsSchema.parse(await data(await request('/skills?q=REPORT'))).items.length, 2)
  await data(await patch(draft.id, { status: 'unlisted', expected: reviewed(published) }))
  await error(await create('one', 'b'), 409, 'MARKET_SKILL_CODE_CONFLICT')
  assert.equal((await data<MarketPage>(await request('/admin/items?kind=skill&q=report'))).items.length, 2)
})

test('rejects a changed source after loading metadata outside the transaction', async t => {
  const { request } = await start(t, async () => {
    await data(await request('/admin/sources/race', 'owner', 'PATCH', { defaultBranch: 'other' }))
    return 'report'
  })
  await data(await request('/admin/sources', 'owner', 'POST', source('race', 'race')), 201)
  await error(await request('/admin/items', 'owner', 'POST', item('race', 'a')), 409, 'MARKET_ITEM_CHANGED')
})

test('source creation and rename enforce uniqueness on the saved name', async t => {
  const { request } = await start(t)
  const first = 'catalog-upper'
  const second = 'catalog-lower'
  await data(await request('/admin/sources', 'owner', 'POST', source(first, 'Team Catalog')), 201)
  await error(await request('/admin/sources', 'owner', 'POST', source(second, 'Team Catalog', 'github', 'plugin')),
    409, 'MARKET_SOURCE_CONFLICT')
  await data(await request('/admin/sources', 'owner', 'POST', source(second, 'team catalog', 'github', 'plugin')), 201)
  await error(await request(`/admin/sources/${second}`, 'owner', 'PATCH', { name: 'Team Catalog' }), 409, 'MARKET_SOURCE_CONFLICT')
  const renamed = await data<MarketSource>(await request(`/admin/sources/${second}`, 'owner', 'PATCH', { name: 'Team catalog' }))
  assert.equal(renamed.name, 'Team catalog')
})

test('seeding retains canonical card identities when an administrator changes the source path', async t => {
  const { owner, database } = await start(t)
  const market = new MarketQueries(database, undefined, codeForPath)
  const first = await seedOpenAiSkills(database)
  assert.ok(first.inserted > 1)
  const { items } = await market.items(owner, { kind: 'skill', sourceCode: first.sourceCode, limit: 2 })
  assert.equal(items.length, 2)
  for (const entry of items) {
    await market.updateItem(owner, entry.id, { repoPath: 'retargeted/' + entry.id, expectedRevision: entry.revision! })
  }
  const second = await seedOpenAiSkills(database)
  assert.equal(second.inserted, 0)
  assert.equal(second.existing, first.inserted)
})

test('a saved UUID cursor retains its ordering across cards with the same publish time', async t => {
  const { database, request } = await start(t)
  const code = `cursor-${randomUUID()}`
  await data(await request('/admin/sources', 'owner', 'POST', source(code, '分页来源')), 201)
  const timestamp = new Date('2026-11-02T07:30:00.123Z')
  const references = ['f1000000-0000-4000-8000-000000000001', '01000000-0000-4000-8000-000000000002',
    '61000000-0000-4000-8000-000000000003']
  const cards: MarketItem[] = []
  for (const [index, reference] of references.entries()) {
    const card = await data<MarketItem>(await request('/admin/items', 'owner', 'POST',
      item(code, `path-${index}`, { status: 'published' })), 201)
    cards.push(card)
    await database.transaction(async tx => {
      await tx.run('UPDATE market_items SET published_at = $2 WHERE id = CAST($1 AS BIGINT)', [card.id, timestamp])
      await tx.run(`INSERT INTO market_item_legacy_ids (legacy_id, item_id)
        VALUES ($1, CAST($2 AS BIGINT))`, [reference, card.id])
    })
  }
  const cursor = Buffer.from(JSON.stringify([timestamp.toISOString(), references[0]])).toString('base64url')
  const route = `/items?kind=skill&sourceCode=${code}&limit=1&cursor=`
  const second = await data<MarketPage>(await request(route + cursor))
  assert.deepEqual(second.items.map(card => card.id), [cards[2]!.id])
  assert.ok(second.nextCursor)
  const third = await data<MarketPage>(await request(route + second.nextCursor))
  assert.deepEqual(third.items.map(card => card.id), [cards[1]!.id])
  assert.equal(third.nextCursor, null)
})

test('repository scopes admin item reads and locked writes to an explicit market kind', async t => {
  const { owner, database, request } = await start(t)
  const market = new MarketQueries(database, undefined, codeForPath)
  const code = `plugin-scope-${randomUUID()}`
  await data(await request('/admin/sources', 'owner', 'POST', source(code, '插件来源', 'github', 'plugin')), 201)
  const card = await data<MarketItem>(await request('/admin/items', 'owner', 'POST', item(code, 'sample', { kind: 'plugin' })), 201)
  const [stored] = await database.transaction(tx => tx.rows<{ id: string | number }>(
    'SELECT id FROM market_items WHERE source_code = $1', [code]))
  assert.equal(card.id, String(stored?.id))
  const legacy = randomUUID()
  await database.transaction(tx => tx.run(`INSERT INTO market_item_legacy_ids (legacy_id, item_id)
    VALUES ($1, CAST($2 AS BIGINT))`, [legacy, card.id]))
  assert.equal((await data<MarketItem>(await request(`/admin/items/${legacy.toUpperCase()}`))).id, card.id)
  await error(await request(`/admin/items/${legacy}`, 'other'), 403, 'FORBIDDEN')
  assert.equal((await data<MarketItem>(await request(`/admin/items/${legacy}`, 'owner', 'PATCH', { summary: 'Updated', expectedRevision: card.revision }))).id, card.id)

  await assert.rejects(market.item(owner, card.id, true, 'skill'), { code: 'NOT_FOUND' })
  await assert.rejects(market.updateItem(owner, card.id, { title: '被拒绝', expectedRevision: card.revision! }, 'skill'), { code: 'NOT_FOUND' })
  await assert.rejects(market.updateSource(owner, code, { enabled: false }, 'skill'), { code: 'NOT_FOUND' })

  const skillCode = `skill-scope-${randomUUID()}`
  await data(await request('/admin/sources', 'owner', 'POST', source(skillCode, '技能来源')), 201)
  await assert.rejects(market.updateSource(owner, skillCode, { kind: 'plugin' }, 'skill'), { code: 'FORBIDDEN' })
  assert.equal((await market.updateSource(owner, skillCode, { enabled: false }, 'skill')).enabled, false)
  assert.equal((await market.item(owner, card.id, true)).title, card.title)
})

test('lists configured sources by market type and rejects cards assigned to the other market', async t => {
  const { database, request } = await start(t)
  await insertOfficialMarketSources(database)
  const plugin = `plugin-${randomUUID()}`
  const skill = `skill-${randomUUID()}`
  const pluginConfig = { ...source(plugin, '公开插件'), kind: 'plugin' }
  const skillConfig = { ...source(skill, '公开技能'), kind: 'skill' }
  await error(await request('/admin/sources', 'owner', 'POST', { ...skillConfig, kind: undefined }), 400, 'INVALID_INPUT')
  await data(await request('/admin/sources', 'owner', 'POST', pluginConfig), 201)
  await data(await request('/admin/sources', 'owner', 'POST', skillConfig), 201)
  for (const [kind, code] of [['plugin', plugin], ['skill', skill]] as const) {
    const result = await data<Sources>(await request(`/sources?kind=${kind}`, 'member'))
    assert.ok(result.sources.every(entry => entry.kind === kind))
    assert.deepEqual(result.sources.filter(entry => entry.sourceType === 'repository').map(entry => entry.sourceCode), [code])
    assert.deepEqual(result.sources.filter(entry => entry.sourceType === 'official').map(entry => entry.name),
      [kind === 'skill' ? '官方技能' : '官方插件'])
  }
  await error(await request('/sources?kind=other', 'member'), 400, 'INVALID_INPUT')
  await error(await request('/admin/items', 'owner', 'POST', item(plugin, 'skills/report')), 400, 'MARKET_SOURCE_KIND_MISMATCH')
  const card = await data<MarketItem>(await request('/admin/items', 'owner', 'POST', item(skill, 'skills/report')), 201)
  await error(await request(`/admin/items/${card.id}`, 'owner', 'PATCH', { sourceCode: plugin, expectedRevision: card.revision }), 400, 'MARKET_SOURCE_KIND_MISMATCH')
  await error(await request(`/admin/sources/${skill}`, 'owner', 'PATCH', { kind: 'plugin' }), 409, 'MARKET_SOURCE_KIND_LOCKED')
  await data(await request(`/admin/sources/${plugin}`, 'owner', 'PATCH', { enabled: false }))
  const publicPlugins = (await data<Sources>(await request('/sources?kind=plugin', 'member'))).sources
  assert.deepEqual(publicPlugins.map(entry => entry.sourceType), ['official'])
  const adminPlugins = (await data<Sources>(await request('/admin/sources?kind=plugin'))).sources
  assert.deepEqual(adminPlugins.filter(entry => entry.sourceType === 'official'), publicPlugins)
  assert.deepEqual(adminPlugins.filter(entry => entry.sourceType === 'repository').map(entry => entry.sourceCode), [plugin])
  const reassigned = await data<MarketSource>(await request(`/admin/sources/${plugin}`, 'owner', 'PATCH', { kind: 'skill' }))
  assert.equal(reassigned.kind, 'skill')
  assert.deepEqual((await data<Sources>(await request('/admin/sources?kind=plugin'))).sources, publicPlugins)
})

test('market uses shared sources and keeps management and unpublished cards restricted', async (t) => {
  const { database, member, request } = await start(t)
  const code = `quality-${randomUUID()}`
  await error(await request('/sources', 'anonymous'), 401, 'AUTH_REQUIRED')
  await insertOfficialMarketSources(database)
  const officialRepo = 'https://git.example.org/fixtures/skills'
  const initial = await data<Sources>(await request('/sources?kind=skill', 'member'))
  assert.equal(initial.canManage, false)
  assert.deepEqual(initial.sources.map(entry => [entry.name, entry.sourceType, entry.gitProvider, entry.repoUrl]),
    [['官方技能', 'official', 'gitlab', officialRepo]])
  await error(await request('/admin/sources/official-skill', 'owner', 'PATCH', { enabled: false }), 409, 'MARKET_SOURCE_OFFICIAL')
  await error(await request('/admin/sources', 'member', 'POST', source(code, '质量')), 403, 'FORBIDDEN')
  const created = await data<MarketSource>(await request('/admin/sources', 'owner', 'POST', source(code, '质量')), 201)
  assert.equal(created.sourceCode, code)
  await error(await request('/admin/sources', 'other', 'POST', source(code, '其他目录')), 403, 'FORBIDDEN')
  await error(await request('/admin/sources', 'owner', 'POST', source(code, '重复编码')), 409, 'MARKET_SOURCE_CONFLICT')

  const draft = await data<MarketItem>(await request('/admin/items', 'owner', 'POST', item(code, 'skills/report/SKILL.md', {
    repoPathType: 'file', repoRefType: 'branch', repoRef: 'review/quality', iconUrl: 'https://cdn.example.org/art/quality.png',
    category: '效率工具', tags: ['复盘'],
  })), 201)
  assert.equal(draft.status, 'draft')
  assert.equal(draft.publishedAt, null)
  assert.equal(draft.browseUrl, 'https://git.example.org/team/apps/catalog/-/blob/review%2Fquality/skills/report/SKILL.md?ref_type=heads')
  const tagged = await data<MarketItem>(await request(`/admin/items/${draft.id}`, 'owner', 'PATCH', { repoRefType: 'tag', expectedRevision: draft.revision }))
  assert.equal(tagged.browseUrl, 'https://git.example.org/team/apps/catalog/-/blob/review%2Fquality/skills/report/SKILL.md?ref_type=tags')
  await error(await request(`/items/${draft.id}`, 'member'), 404, 'NOT_FOUND')
  assert.deepEqual(await data<MarketPage>(await request('/items?kind=skill', 'member')), { items: [], nextCursor: null, categories: [] })
  assert.equal((await data<MarketPage>(await request('/admin/items?kind=skill&status=draft'))).items[0]?.id, draft.id)
  await error(await request(`/admin/items/${draft.id}`, 'other', 'PATCH', { status: 'published' }), 403, 'FORBIDDEN')
  await error(await request(`/admin/items/${draft.id}`, 'member', 'PATCH', { status: 'published' }), 403, 'FORBIDDEN')
  await error(await request(`/admin/sources/${code}`, 'owner', 'PATCH', { repoUrl: 'https://git.example.org/team/new-catalog' }), 409, 'MARKET_SOURCE_REPOSITORY_LOCKED')

  const published = await data<MarketItem>(await request(`/admin/items/${draft.id}`, 'owner', 'PATCH', { status: 'published', expectedRevision: tagged.revision }))
  assert.ok(published.publishedAt)
  const market = await data<MarketPage>(await request(`/items?kind=skill&sourceCode=${code}&q=${encodeURIComponent('复盘')}`, 'member'))
  assert.deepEqual(market.categories, ['效率工具'])
  assert.deepEqual(market.items.map(({ id }) => id), [draft.id])
  assert.equal(market.items[0]?.iconUrl, 'https://cdn.example.org/art/quality.png')
  const visible = await data<Sources>(await request('/sources?kind=skill', 'member'))
  assert.equal(visible.canManage, false)
  assert.deepEqual(new Set(visible.sources), new Set([...initial.sources, created]))
  const otherSources = (await data<Sources>(await request('/sources?kind=skill', 'other'))).sources
  assert.deepEqual(otherSources, visible.sources)
  await data(await request(`/admin/sources/${code}`, 'owner', 'PATCH', { enabled: false }))
  await error(await request(`/items/${draft.id}`, 'member'), 404, 'NOT_FOUND')
  assert.deepEqual(await data<Sources>(await request('/sources?kind=skill', 'member')), initial)
  await data(await request(`/admin/sources/${code}`, 'owner', 'PATCH', { enabled: true }))
  const withdrawn = await data<MarketItem>(await request(`/admin/items/${draft.id}`, 'owner', 'PATCH', { status: 'unlisted', expected: reviewed(published) }))
  await error(await request(`/items/${draft.id}`, 'member'), 404, 'NOT_FOUND')
  const republished = await data<MarketItem>(await request(`/admin/items/${draft.id}`, 'owner', 'PATCH', { status: 'published', title: '质量回顾', expectedRevision: withdrawn.revision }))
  assert.equal(republished.id, draft.id)
  assert.equal(republished.publishedAt, published.publishedAt)
  await database.transaction(tx => tx.run('UPDATE users SET active = false WHERE user_id = $1', [member.userId]))
  await error(await request('/sources?kind=skill', 'member'), 403, 'FORBIDDEN')
})

test('market item paths and URLs are validated and list pagination is stable across related cards', async (t) => {
  const { request } = await start(t)
  const code = `external-${randomUUID()}`
  const alternative = `managed-${randomUUID()}`
  const plugins = `plugin-${randomUUID()}`
  await error(await request('/admin/sources', 'owner', 'POST', {
    ...source(code, '来源'), repoUrl: 'https://git.example.org/org/project/-/blob/main/SKILL.md',
  }), 400, 'INVALID_INPUT')
  await error(await request('/admin/sources', 'owner', 'POST', {
    ...source(code, '来源'), repoUrl: 'https://git.example.org/org/path/../project',
  }), 400, 'INVALID_INPUT')
  await data(await request('/admin/sources', 'owner', 'POST', source(code, '公网', 'github')), 201)
  await data(await request('/admin/sources', 'owner', 'POST', source(alternative, '内部')), 201)
  await data(await request('/admin/sources', 'owner', 'POST', source(plugins, '插件来源', 'github', 'plugin')), 201)
  await error(await request('/admin/items', 'owner', 'POST', item(code, 'skills/../private')), 400, 'INVALID_INPUT')
  await error(await request('/admin/items', 'owner', 'POST', item(code, '', { repoPathType: 'file' })), 400, 'INVALID_INPUT')
  await error(await request('/admin/items', 'owner', 'POST', item(code, 'skills/x', { iconUrl: 'javascript:alert(1)' })), 400, 'INVALID_INPUT')
  const first = await data<MarketItem>(await request('/admin/items', 'owner', 'POST', item(code, 'Skills/资料', { status: 'published', category: '效率' })), 201)
  assert.equal(first.browseUrl, 'https://github.com/team/catalog/tree/refs/heads/main/Skills/%E8%B5%84%E6%96%99')
  const tagged = await data<MarketItem>(await request(`/admin/items/${first.id}`, 'owner', 'PATCH', { repoRefType: 'tag', repoRef: 'main', expectedRevision: first.revision }))
  assert.equal(tagged.browseUrl, 'https://github.com/team/catalog/tree/refs/tags/main/Skills/%E8%B5%84%E6%96%99')
  await error(await request('/admin/items', 'owner', 'POST', item(code, 'Skills/资料')), 409, 'MARKET_ITEM_CONFLICT')
  const second = await data<MarketItem>(await request('/admin/items', 'owner', 'POST', item(code, 'skills/资料', { status: 'published', category: '办公' })), 201)
  await data(await request('/admin/items', 'owner', 'POST', item(plugins, 'skills/资料', { kind: 'plugin', status: 'published' })), 201)
  const page = await data<MarketPage>(await request('/items?kind=skill&limit=1'))
  assert.equal(page.items.length, 1)
  assert.deepEqual([...page.categories].sort(), ['办公', '效率'].sort())
  assert.ok(page.nextCursor)
  const tail = await data<MarketPage>(await request(`/items?kind=skill&limit=1&cursor=${encodeURIComponent(page.nextCursor)}`))
  assert.deepEqual(new Set([...page.items, ...tail.items].map(({ id }) => id)), new Set([first.id, second.id]))
  assert.equal(tail.nextCursor, null)
  await error(await request('/items?kind=skill&cursor=bad'), 400, 'INVALID_CURSOR')
  const moved = await data<MarketItem>(await request(`/admin/items/${first.id}`, 'owner', 'PATCH', {
    sourceCode: alternative, repoRefType: null, repoRef: null, expectedRevision: tagged.revision,
  }))
  assert.equal(moved.id, first.id)
  assert.equal(moved.sourceCode, alternative)
  assert.equal(moved.browseUrl, 'https://git.example.org/team/apps/catalog/-/tree/main/Skills/%E8%B5%84%E6%96%99?ref_type=heads')
  await error(await request(`/admin/items/${first.id}`, 'owner', 'PATCH', { repoRef: 'next', expectedRevision: moved.revision }), 400, 'INVALID_INPUT')
  const commit = 'a'.repeat(40)
  const pinned = await data<MarketItem>(await request(`/admin/items/${first.id}`, 'owner', 'PATCH', { repoRefType: 'commit', repoRef: commit, expectedRevision: moved.revision }))
  assert.equal(pinned.browseUrl, `https://git.example.org/team/apps/catalog/-/tree/${commit}/Skills/%E8%B5%84%E6%96%99`)
})

test('paginates official and repository skill cards together and protects their distinct write paths', async t => {
  const { owner, member, database, request } = await start(t)
  await insertOfficialMarketSources(database)
  const managed = new ManagedSkillRepository(database)
  const skillId = 'official-' + randomUUID()
  const code = 'repo-' + randomUUID()
  const commit = 'a'.repeat(40)
  const categoryId = randomUUID()
  const categoryName = '新版分类' + categoryId
  const authorName = '新版作者名' + owner.userId
  await database.transaction(tx => tx.run(`INSERT INTO market_categories (category_id, name, name_key, sort_order, enabled)
    VALUES ($1, $1, $1, 0, TRUE)`, [categoryId]))
  await managed.create(owner, { id: skillId, name: '发布时名称', summary: '官方摘要' })
  await managed.createVersion(owner, skillId, { commit })
  await managed.install(owner, skillId, { source: 'mine', version: 1 })
  await managed.publish(owner, skillId, { version: 1, categoryId, requestId: randomUUID(), commit })
  const installation = await managed.install(member, skillId, { source: 'market', version: 1 })
  await data(await request('/admin/sources', 'owner', 'POST', source(code, '外部来源')), 201)
  const external = await data<MarketItem>(await request('/admin/items', 'owner', 'POST',
    item(code, 'sample', { status: 'published', category: '样例分类', tags: ['样例标签'] })), 201)
  const pluginCode = 'plugin-' + randomUUID()
  await data(await request('/admin/sources', 'owner', 'POST', source(pluginCode, '外部插件来源', 'github', 'plugin')), 201)
  const plugin = await data<MarketItem>(await request('/admin/items', 'owner', 'POST',
    item(pluginCode, 'sample', { kind: 'plugin', status: 'published', category: '插件分类' })), 201)
  const plugins = new ManagedPluginRepository(database)
  await plugins.create(owner, { id: skillId, name: '同代号插件', summary: '官方插件' })
  await plugins.createVersion(owner, skillId, { commit, packageVersion: '1.0', packageDigest: 'b'.repeat(64) })
  await plugins.install(owner, skillId, { source: 'mine', version: 1 })
  await plugins.publish(owner, skillId, { version: 1, categoryId, requestId: randomUUID() }, async () => commit)
  const publishedPlugins = skillMarketItemsSchema.parse(await data(await request('/plugins?limit=1', 'member')))
  assert.ok(publishedPlugins.nextCursor)
  const morePlugins = skillMarketItemsSchema.parse(await data(await request('/plugins?limit=1&cursor=' + publishedPlugins.nextCursor, 'member')))
  const pluginCards = [...publishedPlugins.items, ...morePlugins.items]
  assert.equal(pluginCards.length, 2)
  assert.equal(pluginCards.find(card => card.sourceType === 'official')?.item.skill.id, skillId)
  assert.equal(pluginCards.find(card => card.sourceType === 'repository')?.item.id, plugin.id)
  assert.equal(morePlugins.nextCursor, null)
  assert.deepEqual((await plugins.catalog(member, { limit: 10 })).items.map(row => row.skill.name), ['同代号插件'])
  assert.deepEqual((await data<MarketPage>(await request('/items?kind=plugin'))).items.map(row => row.id), [plugin.id])
  const sortTime = new Date()
  await database.transaction(async tx => {
    await tx.run('UPDATE market_items SET published_at = $1::timestamptz WHERE kind = $2 AND status = $3',
      [sortTime, 'skill', 'published'])
    await tx.run('UPDATE users SET display_name = $1 WHERE user_id = $2', [authorName, owner.userId])
    await tx.run('UPDATE market_categories SET name = $1, name_key = $2 WHERE category_id = $3', [categoryName, categoryName, categoryId])
  })
  const get = async (query: string, audience: Audience = 'member') =>
    skillMarketItemsSchema.parse(await data(await request('/skills' + query, audience)))
  const first = await get('?limit=1')
  assert.deepEqual(new Set(first.categories), new Set([categoryName, '样例分类']))
  assert.ok(first.nextCursor)
  const next = await get('?limit=1&cursor=' + first.nextCursor)
  assert.equal(next.nextCursor, null)
  const cards = [...first.items, ...next.items]
  const ids = cards.map(card => card.sourceType === 'official' ? card.id : card.item.id)
  assert.deepEqual(ids, [...ids].sort().reverse())
  const current = await data<MarketItem>(await request('/admin/items/' + external.id))
  assert.deepEqual(cards.find(card => card.sourceType === 'repository')?.item, { ...external, revision: current.revision, publishedAt: sortTime.toISOString() })
  const official = cards.find(card => card.sourceType === 'official')
  assert.ok(official)
  await database.transaction(tx => tx.run("UPDATE users SET platform_role = 'admin' WHERE user_id = $1", [owner.userId]))
  const market = new MarketQueries(database)
  for (const id of [official.id, plugin.id]) {
    await assert.rejects(market.deleteItem(owner, id, reviewed(external)), { code: 'NOT_FOUND' })
  }
  assert.equal(official.item.skill.name, '发布时名称')
  assert.equal(official.item.skill.authorName, authorName)
  assert.equal(official.item.publication.category, categoryName)
  assert.equal(official.item.installation?.commit, installation.commit)
  assert.deepEqual((await get('?q=' + skillId)).items, [official])
  assert.deepEqual((await get('?q=' + authorName + '&category=' + categoryName)).items, [official])
  assert.deepEqual((await get('?sourceCode=' + code + '&q=样例标签')).items.map(card => card.sourceType), ['repository'])
  assert.deepEqual((await get('?sourceCode=' + official.sourceCode)).items, [official])
  const publicCards = (await get('', 'other')).items
  assert.equal(publicCards.length, cards.length)
  assert.equal(publicCards.find(card => card.sourceType === 'official')?.item.installation, null)
  await error(await request('/skills?cursor=bad'), 400, 'INVALID_CURSOR')
  await error(await request('/admin/items/' + official.id), 404, 'NOT_FOUND')
  await error(await request('/admin/items/' + official.id, 'owner', 'PATCH', { title: '外部修改', sourceCode: code, expectedRevision: 'a'.repeat(64) }), 404, 'NOT_FOUND')
  await error(await request('/items/' + official.id + '/installation', 'member', 'PUT'), 404, 'NOT_FOUND')
  const setEnabled = (enabled: boolean) => database.transaction(tx => tx.run(
    'UPDATE market_sources SET enabled = $1 WHERE source_code = $2', [enabled, official.sourceCode]))
  await setEnabled(false)
  assert.deepEqual((await get('')).items.map(card => card.sourceType), ['repository'])
  assert.deepEqual((await managed.catalog(member, { limit: 5 })).items, [])
  await assert.rejects(managed.market(member, skillId), { code: 'NOT_FOUND' })
  await assert.rejects(managed.install(member, skillId, { source: 'market', version: 1 }), { code: 'NOT_FOUND' })
  assert.ok(await managed.publication(owner, skillId))
  await setEnabled(true)
  await managed.unlist(owner, skillId)
  assert.deepEqual((await get('')).items.map(card => card.sourceType), ['repository'])
  await data(await request('/admin/sources/' + code, 'owner', 'PATCH', { enabled: false }))
  assert.deepEqual(await get(''), { items: [], nextCursor: null, categories: [] })
})

test('keeps the repository directory pinned while its first Git installation is pending', async t => {
  const { owner, database, request } = await start(t)
  const code = 'pending-' + randomUUID()
  await data(await request('/admin/sources', 'owner', 'POST', source(code, '待安装目录', 'github')), 201)
  const card = await data<MarketItem>(await request('/admin/items', 'owner', 'POST', item(code, 'original')), 201)
  const { cancelGitOperation, insertGitOperation } = await import('../src/adapters/persistence/skill-install-git-operations.js')
  const pending = await database.transaction(tx => insertGitOperation(tx, {
    ownerUserId: owner.userId, scopeType: 'user', scopeId: owner.userId,
    skillKey: 'repo_' + card.id, kind: 'install', source: 'repository', sourceCommit: 'a'.repeat(40),
    versionNumber: null, releaseRequestId: null, oldPath: null, targetPath: 'pending-path', payload: {},
  }))
  const edit = () => request('/admin/items/' + card.id, 'owner', 'PATCH', { repoPath: 'another', expectedRevision: card.revision })
  await error(await edit(), 409, 'MARKET_SKILL_DIRECTORY_INSTALLED')
  await database.transaction(tx => cancelGitOperation(tx, pending))
  await error(await edit(), 409, 'MARKET_SKILL_DIRECTORY_INSTALLED')
})

test('plugin catalogs search by manifest name and keep roots, codes and replacements separate from skills', async t => {
  const { request, owner, database, store } = await start(t, async () => 'release-check')
  const repo = { ...source('plugin-catalog', '共享插件', 'github', 'plugin'), pluginsRoot: 'plugins' }
  const pluginSource = await data<MarketSource>(await request('/admin/sources', 'owner', 'POST', repo), 201)
  assert.equal(pluginSource.pluginsRoot, 'plugins')
  await error(await request('/admin/sources/plugin-catalog', 'owner', 'PATCH', { skillsRoot: 'conflicting' }), 400, 'INVALID_INPUT')
  const row = item(repo.sourceCode, 'plugins/release', { kind: 'plugin', status: 'published' })
  const published = await data<MarketItem>(await request('/admin/items', 'owner', 'POST', row), 201)
  assert.equal(published.pluginCode, 'release-check')
  assert.equal(published.skillCode, null)
  await error(await request('/admin/items', 'owner', 'POST', { ...row, repoPath: 'plugins/second' }), 409, 'MARKET_PLUGIN_CODE_CONFLICT')
  const catalog = skillMarketItemsSchema.parse(await data(await request('/plugins?q=release-check', 'member')))
  assert.deepEqual(catalog.items, [{ sourceType: 'repository', item: published }])
  assert.deepEqual((await data<MarketPage>(await request('/skills?q=release-check', 'member'))).items, [])
  assert.deepEqual(await data(await request('/plugin-installations', 'member')), { items: [] })
  await database.transaction(tx => tx.run("UPDATE users SET platform_role = 'admin' WHERE user_id = $1", [owner.userId]))
  const { title, repoPath, sourceCode, repoPathType, repoRefType, repoRef, status } = published
  const expected = { title, repoPath, sourceCode, repoPathType, repoRefType, repoRef, status, pluginCode: 'release-check', expectedVersion: null }
  const card = await store.market.updateItem(owner, published.id, { status: 'unlisted', expected }, 'plugin')
  const review = { ...expected, status: card.status }
  await assert.rejects(store.market.deleteItem(owner, published.id, { ...review, pluginCode: 'old-name' }), { code: 'MARKET_ITEM_CHANGED' })
  assert.equal(await store.market.deleteItem(owner, published.id, review), published.id)
  assert.deepEqual((await data<MarketPage>(await request('/plugins', 'member'))).items, [])
  const changed = await store.market.updateSource(owner, repo.sourceCode, { kind: 'skill', skillsRoot: 'skills' }, 'allSources')
  assert.equal(changed.pluginsRoot, undefined)
  assert.equal(changed.skillsRoot, 'skills')
  await assert.rejects(store.market.updateSource(owner, repo.sourceCode, { pluginsRoot: '../unsafe' }, 'allSources'),
    { code: 'INVALID_INPUT' })
})

async function externalPluginFixture(t: TestContext) {
  const original = '1'.repeat(40)
  const latest = '2'.repeat(40)
  const unsupported = '3'.repeat(40)
  const projections: string[] = []
  const snapshot = (commit: string) => {
    const manifest = JSON.stringify({ name: 'report', version: commit === latest ? '2.0.0' : '1.0.0', skills: './skills/' })
    const entry = '---\nname: review\ndescription: Review notes\n---\nSummary ' + commit
    const files = [
      { path: '.codex-plugin/plugin.json', content: Buffer.from(manifest).toString('base64') },
      { path: 'skills/review/SKILL.md', content: Buffer.from(entry).toString('base64') },
    ]
    const mcp = commit === unsupported ? '{"mcpServers":[]}' : '{"mcpServers":{"test":{}}}'
    files.push({ path: '.mcp.json', content: Buffer.from(mcp).toString('base64') })
    return { directories: [], files, commit }
  }
  let changed = false
  const { owner, member, store, database, request } = await start(t, async () => 'report', undefined, {
    read: async (branch, path, commit) => {
      assert.equal(branch, 'external/team-plugins')
      assert.equal(path, 'plugins/report')
      assert.ok(commit)
      const result = snapshot(commit)
      if (changed) result.files.push({ path: 'extra.txt', content: 'YQ==' })
      return result
    },
    ensureInstalled: async path => { projections.push(path) },
    removeInstalled: async () => undefined,
  })
  const queries = store.market
  await queries.createSource(owner, { ...source('team-plugins', 'Team plugins'), gitProvider: 'github', kind: 'plugin',
    repoUrl: 'https://github.com/example/plugins', enabled: true, sortOrder: 0 })
  const input = createMarketItemSchema.parse(item('team-plugins', 'plugins/report', { kind: 'plugin', status: 'published' }))
  const card = await queries.createItem(owner, input)
  const publish = (commit: string, version: number) => database.transaction(tx => publishInternalVersion(tx, card.id, commit, version, snapshot(commit)))
  await publish(original, 1)
  const installs = queries.pluginInstallations
  return { owner, member, store, database, request, queries, input, card, publish, installs, projections, original, latest,
    unsupported, changeMirror: () => { changed = true } }
}

test('installed skill sources and downloads reject different bytes at the same commit', async t => {
  const commit = 'a'.repeat(40)
  const content = Buffer.from('---\nname: report\ndescription: Example\n---\nExample').toString('base64')
  const snapshot = { commit, directories: [], files: [{ path: 'SKILL.md', content }] }
  let changed = false
  const { request, database } = await start(t, async () => 'report', async () => changed
    ? { ...snapshot, files: [...snapshot.files, { path: 'extra.txt', content: 'YQ==' }] }
    : snapshot)
  const code = 'repo-' + randomUUID()
  await data(await request('/admin/sources', 'owner', 'POST', source(code, code)), 201)
  const card = await data<MarketItem>(await request('/admin/items', 'owner', 'POST', item(code, 'report', { status: 'published' })), 201)
  await database.transaction(tx => publishInternalVersion(tx, card.id, commit, 1, snapshot))
  const path = '/items/' + card.id + '/installation'
  await data(await request(path, 'member', 'PUT'))
  changed = true
  for (const action of ['sources', 'download']) {
    await error(await request(path + '/' + action, 'member'), 422, 'SKILL_SOURCE_INVALID')
  }
  changed = false
  assert.deepEqual(await data(await request(path + '/sources', 'member')), snapshot)
  assert.equal((await request(path + '/download', 'member')).status, 200)
})

test('installed plugin sources and downloads reject different bytes at the same commit', async t => {
  const { member, card, installs, request, changeMirror } = await externalPluginFixture(t)
  await installs.install(member, card.id)
  changeMirror()
  for (const action of ['sources', 'download']) {
    await error(await request('/items/' + card.id + '/installation/' + action, 'member'), 422, 'PLUGIN_SOURCE_INVALID')
  }
})

test('installed plugin reads check the recorded package digest independently of the content hash', async t => {
  const { member, card, installs, database, request } = await externalPluginFixture(t)
  await installs.install(member, card.id)
  await database.transaction(async tx => {
    const [row] = await tx.rows<{ installation_metadata: Record<string, unknown> }>(
      "SELECT installation_metadata FROM managed_package_installations WHERE package_kind='plugin' AND user_id=$1", [member.userId])
    await tx.run("UPDATE managed_package_installations SET installation_metadata=$2::jsonb WHERE package_kind='plugin' AND user_id=$1",
      [member.userId, JSON.stringify({ ...row!.installation_metadata, packageDigest: '0'.repeat(64) })])
  })
  await error(await request('/items/' + card.id + '/installation/download', 'member'), 422, 'PLUGIN_SOURCE_INVALID')
})

test('external plugins install as one validated package, isolated from same-code skills and pinned across updates', async t => {
  const { owner, member, store, database, request, queries, input, card, publish, installs, projections, original, latest,
    unsupported } = await externalPluginFixture(t)
  assert.equal(await queries.installationKind(member, card.id), 'plugin')
  await assert.rejects(store.market.skillInstallations.install(member, card.id), { code: 'NOT_FOUND' })
  const path = '/items/' + card.id + '/installation'
  await error(await request(path, 'member', 'PUT', { expectedVersion: '1' }), 400, 'INVALID_INPUT')
  await error(await request(path, 'member', 'PUT', { expectedVersion: 2 }), 409, 'MARKET_ITEM_CHANGED')
  assert.equal(projections.length, 0)
  const installed = await data<Awaited<ReturnType<typeof installs.install>>>(await request(path, 'member', 'PUT', { expectedVersion: 1 }))
  assert.equal(installed.commit, original)
  assert.deepEqual(installed.pluginSkills, [{ id: 'review', path: 'skills/review/SKILL.md' }])
  assert.ok(projections[0]?.endsWith('/team-plugins/report/v1'))
  const project = await store.projectManagement.create(member, randomUUID(),
    createProjectSchema.parse({ name: 'Project', description: 'Private project', icon: 'folder' }))
  const installedProject = repositorySkillInstallationSchema.parse(await data(await request(path + '?projectId=' + project.id, 'member', 'PUT')))
  assert.equal(installedProject.projectName, project.name)
  assert.equal(installedProject.pluginCode, 'report')
  assert.equal(installedProject.skillCode, undefined)
  assert.deepEqual((await installs.list(member, 'project'))[0], installedProject)
  await assert.rejects(installs.install(owner, card.id, project.id), { code: 'FORBIDDEN' })
  await database.transaction(tx => tx.run("UPDATE users SET platform_role = 'admin' WHERE user_id = $1", [owner.userId]))
  const adminCard = async () => (await queries.skillItemsPage(owner, { page: 1, limit: 1, sourceCode: input.sourceCode }, 'plugin')).items[0]!
  assert.equal((await adminCard()).installationCount, 2)
  const publicCard = (await data<MarketPage>(await request('/items?kind=plugin&sourceCode=' + input.sourceCode, 'member'))).items[0]!
  assert.ok(!('deletionBlocker' in publicCard) && !('installationCount' in publicCard))
  await publish(latest, 2)
  assert.equal((await installs.install(member, card.id)).commit, original)
  await error(await request(path, 'member', 'PUT', { expectedVersion: 2 }), 409, 'MARKET_ITEM_CHANGED')
  await error(await request(path + '/refresh', 'member', 'POST', { expectedVersion: 1 }), 409, 'MARKET_ITEM_CHANGED')
  assert.equal((await installs.sources(member, card.id)).commit, original)
  const refreshed = await data<{ commit: string }>(await request(path + '/refresh', 'member', 'POST', { expectedVersion: 2 }))
  assert.equal(refreshed.commit, latest)
  const audit = await store.adminPluginInstallations.list({ keyword: 'report', page: 1, pageSize: 10, source: 'repository' })
  assert.equal(audit.total, 2)
  assert.equal(audit.items.find(row => row.scope === 'project')?.packageVersion, '1.0.0')
  assert.equal(audit.items.find(row => row.scope === 'user')?.packageVersion, '2.0.0')
  assert.ok(audit.items.every(row => row.skillCount === 1))
  assert.equal((await installs.list(member, 'project'))[0]?.commit, original)
  assert.equal((await installs.sources(member, card.id, project.id)).commit, original)
  const archive = await request(path + '/download?projectId=' + project.id + '&commit=' + original, 'member')
  assert.equal(archive.status, 200)
  assert.equal(archive.headers.get('content-disposition'), 'attachment; filename="plugin-' + card.id + '.zip"')
  assert.ok((await archive.arrayBuffer()).byteLength > 0)
  assert.deepEqual(await store.market.skillInstallations.list(member, 'user'), [])
  await publish(unsupported, 3)
  await assert.rejects(installs.refresh(member, card.id), { code: 'PLUGIN_PACKAGE_INVALID' })
  assert.equal((await installs.list(member, 'user'))[0]?.commit, latest)
  await error(await request(path, 'member', 'DELETE', { expectedCommit: original }), 409, 'MARKET_INSTALLATION_CHANGED')
  assert.equal((await installs.sources(member, card.id)).commit, latest)
  await data(await request(path, 'member', 'DELETE', { expectedCommit: latest }))
  assert.deepEqual(await installs.list(member, 'user'), [])
  assert.equal((await adminCard()).installationCount, 1)
  await installs.uninstall(member, card.id, project.id)
  assert.deepEqual(await installs.list(member, 'project'), [])
  assert.equal((await adminCard()).installationCount, 0)
})

test('market maintainers create disabled repository sources unless explicitly enabled', async t => {
  const { request } = await start(t)
  const body = { ...source('preview', 'Preview'), enabled: undefined }
  const created = await data<MarketSource>(await request('/admin/sources', 'owner', 'POST', body), 201)
  assert.equal(created.enabled, false)
  const listed = await data<Sources>(await request('/sources?kind=skill', 'member'))
  assert.ok(!listed.sources.some(row => row.sourceCode === created.sourceCode))
})

test('legacy writes require reviewed revisions, including same-version edits and withdrawals', async t => {
  const { request, database } = await start(t, async () => 'report')
  const code = 'external'
  await data(await request('/admin/sources', 'owner', 'POST', source(code, code)), 201)
  const first = await data<MarketItem>(await request('/admin/items', 'owner', 'POST', item(code, 'report', { status: 'published' })), 201)
  const patch = (body: object) => request('/admin/items/' + first.id, 'owner', 'PATCH', body)
  await error(await patch({ status: 'unlisted' }), 400, 'INVALID_INPUT')
  await error(await patch({ summary: 'new' }), 400, 'INVALID_INPUT')
  await error(await patch({ expectedRevision: first.revision }), 400, 'INVALID_INPUT')
  const second = await data<MarketItem>(await patch({ summary: 'new', expectedRevision: first.revision }))
  assert.notEqual(first.revision, second.revision)
  await error(await patch({ category: 'office', expectedRevision: first.revision }), 409, 'MARKET_ITEM_CHANGED')
  await database.transaction(tx => publishInternalVersion(tx, first.id, 'a'.repeat(40), 1))
  await error(await patch({ category: 'office', expectedRevision: second.revision }), 409, 'MARKET_ITEM_CHANGED')
  await error(await patch({ status: 'unlisted', expected: reviewed(second) }), 409, 'MARKET_ITEM_CHANGED')
  const latest = await data<MarketItem>(await request('/admin/items/' + first.id))
  assert.equal(latest.summary, 'new')
  assert.equal(latest.category, null)
  const withdrawn = await data<MarketItem>(await patch({ status: 'unlisted', expected: reviewed(latest) }))
  assert.equal(withdrawn.status, 'unlisted')
})

test.for(['plugin', 'skill'])('cannot create a published excluded %s but can publish after inclusion', async (kind, t) => {
  const { request, owner, store, database } = await start(t, async () => 'REPORT')
  await database.transaction(tx => tx.run("UPDATE users SET platform_role='admin' WHERE user_id=$1", [owner.userId]))
  await data(await request('/admin/sources', 'owner', 'POST', source('repo', 'repo', 'github', kind)), 201)
  await store.market.sourceSync.exclude(owner, 'repo', 'report')
  const create = () => request('/admin/items', 'owner', 'POST', item('repo', 'report', { kind, status: 'published' }))
  await error(await create(), 409, 'MARKET_SKILL_EXCLUDED')
  assert.equal((await data<MarketPage>(await request('/admin/items?kind=' + kind))).items.length, 0)
  const draft = await data<MarketItem>(await request('/admin/items', 'owner', 'POST', item('repo', 'report', { kind })), 201)
  const publish = () => request('/admin/items/' + draft.id, 'owner', 'PATCH', { status: 'published', expectedRevision: draft.revision })
  await error(await publish(), 409, 'MARKET_SKILL_EXCLUDED')
  await store.market.sourceSync.include(owner, 'repo', 'report')
  assert.equal((await data<MarketItem>(await publish())).status, 'published')
})

test('rejects a concurrent card edit while reading the publication manifest', async t => {
  let draft: MarketItem
  const { request } = await start(t, async (_, input) => {
    if (input.status === 'published') {
      await data(await request('/admin/items/' + draft.id, 'owner', 'PATCH', {
        summary: 'second editor', expectedRevision: draft.revision,
      }))
    }
    return 'report'
  })
  await data(await request('/admin/sources', 'owner', 'POST', source('repo', 'repo', 'github', 'plugin')), 201)
  draft = await data<MarketItem>(await request('/admin/items', 'owner', 'POST', item('repo', 'report', { kind: 'plugin' })), 201)
  const path = '/admin/items/' + draft.id
  await error(await request(path, 'owner', 'PATCH', { status: 'published', expectedRevision: draft.revision }), 409, 'MARKET_ITEM_CHANGED')
  const latest = await data<MarketItem>(await request(path))
  assert.equal(latest.status, 'draft')
  assert.equal(latest.summary, 'second editor')
})

test('market categories remain readable without a managed Git runtime for either package kind', async t => {
  const { origin, database } = await start(t)
  const expected = await database.transaction(tx => tx.rows(
    'SELECT category_id AS id, name FROM market_categories WHERE enabled ORDER BY sort_order, category_id'))
  assert.ok(expected.length > 0)
  for (const collection of ['skills', 'plugins']) {
    const url = origin + '/api/v1/' + collection + '/market/categories'
    assert.equal((await fetch(url)).status, 401)
    const result = await data(await fetch(url, { headers: { Authorization: 'member' } }))
    assert.deepEqual(result, { items: expected })
  }
})
