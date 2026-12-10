import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { skillMarketItemsSchema, type MarketItem, type MarketSource } from '@agent-server/protocol'
import { test, type TestContext } from 'vitest'
import { openDatabase } from '../src/adapters/persistence/database.js'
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

async function start(t: TestContext) {
  const owner = { workspaceId: randomUUID(), userId: randomUUID() }
  const member = { workspaceId: owner.workspaceId, userId: randomUUID() }
  const other = { workspaceId: randomUUID(), userId: owner.userId }
  const identities = { owner, member, other }
  const database = await openDatabase({ databaseUrl: process.env.TEST_DATABASE_URL })
  const store = new Store(database)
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
  return { owner, member, other, database, request(path: string, audience: Audience = 'owner', method = 'GET', body?: unknown) {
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
  return { sourceCode, name, kind, gitProvider, repoUrl: gitProvider === 'gitlab' ? 'https://git.example.org/team/apps/catalog' : 'https://github.com/team/catalog', defaultBranch: 'main' }
}

function item(sourceCode: string, repoPath: string, extras: object = {}) {
  return { sourceCode, kind: 'skill', title: '质量报告', summary: '生成质量报告。', repoPath, ...extras }
}

test('seeding retains canonical card identities when an administrator changes the source path', async t => {
  const { owner, database } = await start(t)
  const market = new MarketQueries(database)
  const first = await seedOpenAiSkills(database, owner.workspaceId)
  assert.ok(first.inserted > 1)
  const { items } = await market.items(owner, { kind: 'skill', sourceCode: first.sourceCode, limit: 2 })
  const [card, migrated] = items
  assert.ok(card && migrated)
  // Recreate the v65 lookup key for one card that predated seed origin paths.
  const hash = createHash('sha256').update(JSON.stringify([
    owner.workspaceId, 'https://github.com/openai/skills/tree/main/skills', migrated.repoPath,
  ])).digest()
  hash[6] = (hash[6]! & 0x0f) | 0x80
  hash[8] = (hash[8]! & 0x3f) | 0x80
  const hex = hash.subarray(0, 16).toString('hex')
  const legacyId = [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
  await database.transaction(async tx => {
    await tx.run('UPDATE market_items SET openai_seed_path = NULL WHERE id = CAST($1 AS BIGINT)', [migrated.id])
    await tx.run(`INSERT INTO market_item_legacy_ids (workspace_id, legacy_id, item_id)
      VALUES ($1, $2, CAST($3 AS BIGINT))`, [owner.workspaceId, legacyId, migrated.id])
  })
  for (const entry of items) {
    await market.updateItem(owner, entry.id, { repoPath: 'retargeted/' + entry.id })
  }
  const second = await seedOpenAiSkills(database, owner.workspaceId)
  assert.equal(second.inserted, 0)
  assert.equal(second.existing, first.inserted)
})

test('a saved UUID cursor retains its ordering across cards with the same publish time', async t => {
  const { owner, database, request } = await start(t)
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
      await tx.run(`INSERT INTO market_item_legacy_ids (workspace_id, legacy_id, item_id)
        VALUES ($1, $2, CAST($3 AS BIGINT))`, [owner.workspaceId, reference, card.id])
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
  const market = new MarketQueries(database)
  const code = `plugin-scope-${randomUUID()}`
  await data(await request('/admin/sources', 'owner', 'POST', source(code, '插件来源', 'github', 'plugin')), 201)
  const card = await data<MarketItem>(await request('/admin/items', 'owner', 'POST', item(code, 'sample', { kind: 'plugin' })), 201)
  const [stored] = await database.transaction(tx => tx.rows<{ id: string | number }>(
    'SELECT id FROM market_items WHERE workspace_id = $1 AND source_code = $2', [owner.workspaceId, code]))
  assert.equal(card.id, String(stored?.id))
  const legacy = randomUUID()
  await database.transaction(tx => tx.run(`INSERT INTO market_item_legacy_ids (workspace_id, legacy_id, item_id)
    VALUES ($1, $2, CAST($3 AS BIGINT))`, [owner.workspaceId, legacy, card.id]))
  assert.equal((await data<MarketItem>(await request(`/admin/items/${legacy.toUpperCase()}`))).id, card.id)
  await error(await request(`/admin/items/${legacy}`, 'other'), 404, 'NOT_FOUND')
  assert.equal((await data<MarketItem>(await request(`/admin/items/${legacy}`, 'owner', 'PATCH', { summary: 'Updated' }))).id, card.id)

  await assert.rejects(market.item(owner, card.id, true, 'skill'), { code: 'NOT_FOUND' })
  await assert.rejects(market.updateItem(owner, card.id, { title: '被拒绝' }, 'skill'), { code: 'NOT_FOUND' })
  await assert.rejects(market.updateSource(owner, code, { enabled: false }, 'skill'), { code: 'NOT_FOUND' })

  const skillCode = `skill-scope-${randomUUID()}`
  await data(await request('/admin/sources', 'owner', 'POST', source(skillCode, '技能来源')), 201)
  await assert.rejects(market.updateSource(owner, skillCode, { kind: 'plugin' }, 'skill'), { code: 'FORBIDDEN' })
  assert.equal((await market.updateSource(owner, skillCode, { enabled: false }, 'skill')).enabled, false)
  assert.equal((await market.item(owner, card.id, true)).title, card.title)
})

test('lists configured sources by market type and rejects cards assigned to the other market', async t => {
  const { request } = await start(t)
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
  await error(await request(`/admin/items/${card.id}`, 'owner', 'PATCH', { sourceCode: plugin }), 400, 'MARKET_SOURCE_KIND_MISMATCH')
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

test('market admin writes preserve workspace ownership and keep hidden entries out of public results', async (t) => {
  const { database, member, request } = await start(t)
  const code = `quality-${randomUUID()}`
  const west = `west-${randomUUID()}`
  await error(await request('/sources', 'anonymous'), 401, 'AUTH_REQUIRED')
  const initial = await data<Sources>(await request('/sources?kind=skill', 'member'))
  assert.equal(initial.canManage, false)
  assert.deepEqual(initial.sources.map(entry => [entry.name, entry.sourceType, entry.repoUrl]), [['官方技能', 'official', null]])
  await error(await request('/admin/sources', 'member', 'POST', source(code, '质量')), 403, 'FORBIDDEN')
  const created = await data<MarketSource>(await request('/admin/sources', 'owner', 'POST', source(code, '质量')), 201)
  assert.equal(created.sourceCode, code)
  await error(await request('/admin/sources', 'other', 'POST', source(code, '西区目录')), 409, 'MARKET_SOURCE_CONFLICT')
  await data(await request('/admin/sources', 'other', 'POST', source(west, '西区目录')), 201)
  await error(await request(`/admin/sources/${west}`, 'owner', 'PATCH', { enabled: false }), 404, 'NOT_FOUND')
  await error(await request('/admin/items', 'owner', 'POST', item(west, 'skills/report')), 404, 'NOT_FOUND')

  const draft = await data<MarketItem>(await request('/admin/items', 'owner', 'POST', item(code, 'skills/report/SKILL.md', {
    repoPathType: 'file', repoRefType: 'branch', repoRef: 'review/quality', iconUrl: 'https://cdn.example.org/art/quality.png',
    category: '效率工具', tags: ['复盘'],
  })), 201)
  assert.equal(draft.status, 'draft')
  assert.equal(draft.publishedAt, null)
  assert.equal(draft.browseUrl, 'https://git.example.org/team/apps/catalog/-/blob/review%2Fquality/skills/report/SKILL.md?ref_type=heads')
  const tagged = await data<MarketItem>(await request(`/admin/items/${draft.id}`, 'owner', 'PATCH', { repoRefType: 'tag' }))
  assert.equal(tagged.browseUrl, 'https://git.example.org/team/apps/catalog/-/blob/review%2Fquality/skills/report/SKILL.md?ref_type=tags')
  await error(await request(`/items/${draft.id}`, 'member'), 404, 'NOT_FOUND')
  assert.deepEqual(await data<MarketPage>(await request('/items?kind=skill', 'member')), { items: [], nextCursor: null, categories: [] })
  assert.equal((await data<MarketPage>(await request('/admin/items?kind=skill&status=draft'))).items[0]?.id, draft.id)
  await error(await request(`/admin/items/${draft.id}`, 'other', 'PATCH', { status: 'published' }), 404, 'NOT_FOUND')
  await error(await request(`/admin/items/${draft.id}`, 'member', 'PATCH', { status: 'published' }), 403, 'FORBIDDEN')
  await error(await request(`/admin/sources/${code}`, 'owner', 'PATCH', { repoUrl: 'https://git.example.org/team/new-catalog' }), 409, 'MARKET_SOURCE_REPOSITORY_LOCKED')

  const published = await data<MarketItem>(await request(`/admin/items/${draft.id}`, 'owner', 'PATCH', { status: 'published' }))
  assert.ok(published.publishedAt)
  const market = await data<MarketPage>(await request(`/items?kind=skill&sourceCode=${code}&q=${encodeURIComponent('复盘')}`, 'member'))
  assert.deepEqual(market.categories, ['效率工具'])
  assert.deepEqual(market.items.map(({ id }) => id), [draft.id])
  assert.equal(market.items[0]?.iconUrl, 'https://cdn.example.org/art/quality.png')
  const visible = await data<Sources>(await request('/sources?kind=skill', 'member'))
  assert.equal(visible.canManage, false)
  assert.deepEqual(new Set(visible.sources), new Set([...initial.sources, created]))
  const otherSources = (await data<Sources>(await request('/sources?kind=skill', 'other'))).sources
  assert.deepEqual(otherSources.filter(entry => entry.sourceType === 'repository').map(entry => entry.sourceCode), [west])
  await data(await request(`/admin/sources/${code}`, 'owner', 'PATCH', { enabled: false }))
  await error(await request(`/items/${draft.id}`, 'member'), 404, 'NOT_FOUND')
  assert.deepEqual(await data<Sources>(await request('/sources?kind=skill', 'member')), initial)
  await data(await request(`/admin/sources/${code}`, 'owner', 'PATCH', { enabled: true }))
  await data(await request(`/admin/items/${draft.id}`, 'owner', 'PATCH', { status: 'unlisted' }))
  await error(await request(`/items/${draft.id}`, 'member'), 404, 'NOT_FOUND')
  const republished = await data<MarketItem>(await request(`/admin/items/${draft.id}`, 'owner', 'PATCH', { status: 'published', title: '质量回顾' }))
  assert.equal(republished.id, draft.id)
  assert.equal(republished.publishedAt, published.publishedAt)
  await database.transaction(tx => tx.run('UPDATE workspace_memberships SET active = false WHERE (workspace_id, user_id) = ($1, $2)', [member.workspaceId, member.userId]))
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
  const tagged = await data<MarketItem>(await request(`/admin/items/${first.id}`, 'owner', 'PATCH', { repoRefType: 'tag', repoRef: 'main' }))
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
    sourceCode: alternative, repoRefType: null, repoRef: null,
  }))
  assert.equal(moved.id, first.id)
  assert.equal(moved.sourceCode, alternative)
  assert.equal(moved.browseUrl, 'https://git.example.org/team/apps/catalog/-/tree/main/Skills/%E8%B5%84%E6%96%99?ref_type=heads')
  await error(await request(`/admin/items/${first.id}`, 'owner', 'PATCH', { repoRef: 'next' }), 400, 'INVALID_INPUT')
  const commit = 'a'.repeat(40)
  const pinned = await data<MarketItem>(await request(`/admin/items/${first.id}`, 'owner', 'PATCH', { repoRefType: 'commit', repoRef: commit }))
  assert.equal(pinned.browseUrl, `https://git.example.org/team/apps/catalog/-/tree/${commit}/Skills/%E8%B5%84%E6%96%99`)
})

test('paginates official and repository skill cards together and protects their distinct write paths', async t => {
  const { owner, member, database, request } = await start(t)
  const managed = new ManagedSkillRepository(database)
  const skillId = 'official-' + randomUUID()
  const code = 'repo-' + randomUUID()
  const commit = 'a'.repeat(40)
  const categoryId = randomUUID()
  const categoryName = '新版分类' + categoryId
  const authorName = '新版作者名' + owner.userId
  await database.transaction(tx => tx.run(`INSERT INTO skill_market_categories (category_id, name, name_key, sort_order, enabled)
    VALUES ($1, $1, $1, 0, TRUE)`, [categoryId]))
  await managed.create(owner, { id: skillId, name: '发布时名称', summary: '官方摘要' })
  await managed.createVersion(owner, skillId, { commit, scenario: '测试', result: '通过' })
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
  await plugins.createVersion(owner, skillId, { commit, scenario: '测试', result: '通过', packageVersion: '1.0', packageDigest: 'b'.repeat(64) })
  await plugins.publish(owner, skillId, { version: 1, category: '插件分类', requestId: randomUUID() }, async () => commit)
  assert.deepEqual((await plugins.catalog(member, { limit: 10 })).items.map(row => row.skill.name), ['同代号插件'])
  assert.deepEqual((await data<MarketPage>(await request('/items?kind=plugin'))).items.map(row => row.id), [plugin.id])
  const sortTime = new Date()
  await database.transaction(async tx => {
    await tx.run('UPDATE market_items SET published_at = $1::timestamptz WHERE workspace_id = $2 AND kind = $3 AND status = $4',
      [sortTime, owner.workspaceId, 'skill', 'published'])
    await tx.run('UPDATE users SET display_name = $1 WHERE user_id = $2', [authorName, owner.userId])
    await tx.run('UPDATE skill_market_categories SET name = $1, name_key = $2 WHERE category_id = $3', [categoryName, categoryName, categoryId])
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
  assert.deepEqual(cards.find(card => card.sourceType === 'repository')?.item, { ...external, publishedAt: sortTime.toISOString() })
  const official = cards.find(card => card.sourceType === 'official')
  assert.ok(official)
  assert.equal(official.item.skill.name, '发布时名称')
  assert.equal(official.item.skill.authorName, authorName)
  assert.equal(official.item.publication.category, categoryName)
  assert.equal(official.item.installation?.commit, installation.commit)
  assert.deepEqual((await get('?q=' + skillId)).items, [official])
  assert.deepEqual((await get('?q=' + authorName + '&category=' + categoryName)).items, [official])
  assert.deepEqual((await get('?sourceCode=' + code + '&q=样例标签')).items.map(card => card.sourceType), ['repository'])
  assert.deepEqual((await get('?sourceCode=' + official.sourceCode)).items, [official])
  assert.deepEqual((await get('', 'other')).items, [])
  await error(await request('/skills?cursor=bad'), 400, 'INVALID_CURSOR')
  await error(await request('/admin/items/' + official.id), 404, 'NOT_FOUND')
  await error(await request('/admin/items/' + official.id, 'owner', 'PATCH', { title: '外部修改', sourceCode: code }), 404, 'NOT_FOUND')
  await error(await request('/items/' + official.id + '/installation', 'member', 'PUT'), 404, 'NOT_FOUND')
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
  const { insertGitOperation } = await import('../src/adapters/persistence/skill-install-git-operations.js')
  await database.transaction(tx => insertGitOperation(tx, {
    workspaceId: owner.workspaceId, ownerUserId: owner.userId, scopeType: 'user', scopeId: owner.userId,
    skillKey: 'repo_' + card.id, kind: 'install', source: 'repository', sourceCommit: 'a'.repeat(40),
    versionNumber: null, releaseRequestId: null, oldPath: null, targetPath: 'pending-path', payload: {},
  }))
  await error(await request('/admin/items/' + card.id, 'owner', 'PATCH', { repoPath: 'another' }), 409, 'MARKET_SKILL_DIRECTORY_INSTALLED')
})
