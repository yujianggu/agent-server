import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { MarketItem, MarketSource } from '@agent-server/protocol'
import { test, type TestContext } from 'vitest'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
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
    assert.deepEqual(result.sources.map(entry => [entry.sourceCode, entry.kind]), [[code, kind]])
  }
  await error(await request('/sources?kind=other', 'member'), 400, 'INVALID_INPUT')
  await error(await request('/admin/items', 'owner', 'POST', item(plugin, 'skills/report')), 400, 'MARKET_SOURCE_KIND_MISMATCH')
  const card = await data<MarketItem>(await request('/admin/items', 'owner', 'POST', item(skill, 'skills/report')), 201)
  await error(await request(`/admin/items/${card.id}`, 'owner', 'PATCH', { sourceCode: plugin }), 400, 'MARKET_SOURCE_KIND_MISMATCH')
  await error(await request(`/admin/sources/${skill}`, 'owner', 'PATCH', { kind: 'plugin' }), 409, 'MARKET_SOURCE_KIND_LOCKED')
  await data(await request(`/admin/sources/${plugin}`, 'owner', 'PATCH', { enabled: false }))
  assert.deepEqual((await data<Sources>(await request('/sources?kind=plugin', 'member'))).sources, [])
  assert.deepEqual((await data<Sources>(await request('/admin/sources?kind=plugin'))).sources.map(entry => entry.sourceCode), [plugin])
  const reassigned = await data<MarketSource>(await request(`/admin/sources/${plugin}`, 'owner', 'PATCH', { kind: 'skill' }))
  assert.equal(reassigned.kind, 'skill')
  assert.deepEqual((await data<Sources>(await request('/admin/sources?kind=plugin'))).sources, [])
})

test('market admin writes preserve workspace ownership and keep hidden entries out of public results', async (t) => {
  const { database, member, request } = await start(t)
  const code = `quality-${randomUUID()}`
  const west = `west-${randomUUID()}`
  await error(await request('/sources', 'anonymous'), 401, 'AUTH_REQUIRED')
  assert.deepEqual(await data<Sources>(await request('/sources?kind=skill', 'member')), { sources: [], canManage: false })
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
  assert.deepEqual(await data<Sources>(await request('/sources?kind=skill', 'member')), { sources: [created], canManage: false })
  assert.equal((await data<Sources>(await request('/sources?kind=skill', 'other'))).sources[0]?.sourceCode, west)
  await data(await request(`/admin/sources/${code}`, 'owner', 'PATCH', { enabled: false }))
  await error(await request(`/items/${draft.id}`, 'member'), 404, 'NOT_FOUND')
  assert.deepEqual((await data<Sources>(await request('/sources?kind=skill', 'member'))).sources, [])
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
