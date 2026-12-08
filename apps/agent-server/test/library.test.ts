import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { test } from 'vitest'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import type { VendorConnector } from '../src/adapters/library/vendor.js'
import { MockProvider } from '../src/adapters/providers/index.js'
import type { Actor } from '../src/modules/conversations/ports/conversation-repository.js'
import { createLibraryService, type LibraryBlobStore } from '../src/modules/library/service.js'
import { createAgentServer } from '../src/server.js'
import { ServiceError } from '../src/service-error.js'

test('a shared space has an isolated overview and versioned uploads with live membership', async (t) => {
  const db = await openDatabase({ databaseUrl: process.env.TEST_DATABASE_URL })
  t.onTestFinished(() => db.close())
  const workspaceId = randomUUID()
  const owner = { workspaceId, userId: randomUUID() }
  const member = { workspaceId, userId: randomUUID() }
  const third = { workspaceId, userId: randomUUID() }
  const outside = { workspaceId: randomUUID(), userId: randomUUID() }
  await db.transaction(async (tx) => {
    for (const actor of [owner, member, third, outside]) {
      await tx.rows('INSERT INTO workspaces (workspace_id) VALUES ($1) ON CONFLICT DO NOTHING', [actor.workspaceId])
      await tx.rows('INSERT INTO users (user_id, display_name) VALUES ($1, $1)', [actor.userId])
      await tx.rows('INSERT INTO workspace_memberships (workspace_id,user_id) VALUES ($1,$2)', [actor.workspaceId, actor.userId])
    }
  })
  const bytes = new Map<string, Uint8Array>()
  const blobs: LibraryBlobStore = {
    async put(id, data) { bytes.set(id, data) },
    async get(id) { return bytes.get(id) },
    async remove(id) { bytes.delete(id) },
  }
  const library = createLibraryService(db, { blobs })
  const sources = await library.sources(owner)
  assert.deepEqual(sources.map(({ kind }) => kind), ['model', 'feishu', 'bos'])
  const model = sources[0]!
  const space = await library.createSpace(owner, randomUUID(), { sourceId: model.id, name: '质量安全', memberIds: [member.userId] })
  assert.equal((await library.space(member, space.id)).role, 'member')
  assert.equal((await library.sources(outside)).flatMap(({ spaces }) => spaces).length, 0)
  await assert.rejects(library.space(outside, space.id), { code: 'NOT_FOUND' })
  await assert.rejects(library.updateOverview(member, space.id, { markdown: '抢改', revision: 0 }), { code: 'FORBIDDEN' })
  const changed = await library.updateOverview(owner, space.id, { markdown: '# 质量巡检', revision: space.overview.revision })
  assert.equal(changed.overview.markdown, '# 质量巡检')
  await assert.rejects(library.updateOverview(owner, space.id, { markdown: '旧稿', revision: space.overview.revision }), { code: 'LIBRARY_REVISION_CONFLICT' })

  const key = randomUUID()
  const input = { kind: 'upload', sourceId: model.id, spaceId: space.id, name: '巡检报告.md', contentBase64: Buffer.from('隐患清单').toString('base64') } as const
  const file = await library.addItem(owner, key, input)
  assert.ok(file.versionId)
  assert.deepEqual(await library.addItem(owner, key, input), file)
  assert.equal(bytes.size, 1)
  await assert.rejects(library.addItem(owner, key, { ...input, name: '重复提交.md' }), { code: 'IDEMPOTENCY_CONFLICT' })
  assert.equal(bytes.size, 1)
  assert.equal((await library.files(member, { view: 'all', spaceId: space.id })).items[0]?.id, file.id)
  assert.equal((await library.files(member, { view: 'mine' })).items.length, 0)
  const otherSpace = await library.createSpace(member, randomUUID(), {
    sourceId: model.id, name: '另一个空间', memberIds: [third.userId],
  })
  await assert.rejects(library.move(member, file.id, otherSpace.id), { code: 'FORBIDDEN' })
  assert.deepEqual(await library.files(third, { view: 'all', spaceId: otherSpace.id }), { items: [], nextCursor: null })
  await assert.rejects(library.preview(third, file.id), { code: 'NOT_FOUND' })
  assert.deepEqual(await library.preview(member, file.id), { name: '巡检报告.md', text: '隐患清单' })
  assert.equal((await library.files(member, { view: 'recent' })).items[0]?.id, file.id)
  assert.deepEqual(await library.resolveVersions(member, [file.versionId], space.id), [{ name: '巡检报告.md', text: '隐患清单' }])
  await library.removeMember(owner, space.id, member.userId)
  await assert.rejects(library.resolveVersions(member, [file.versionId], space.id), { code: 'NOT_FOUND' })
  assert.equal((await library.files(member, { view: 'recent' })).items.length, 0)
})

test('revalidates the reader at the source and resolves exact versions after source revisions change', async (t) => {
  const db = await openDatabase({ databaseUrl: process.env.TEST_DATABASE_URL })
  t.onTestFinished(() => db.close())
  const workspaceId = randomUUID()
  const owner = { workspaceId, userId: randomUUID() }
  const member = { workspaceId, userId: randomUUID() }
  await db.transaction(async (tx) => {
    await tx.rows('INSERT INTO workspaces (workspace_id) VALUES ($1)', [workspaceId])
    for (const actor of [owner, member]) {
      await tx.rows('INSERT INTO users (user_id, display_name) VALUES ($1, $1)', [actor.userId])
      await tx.rows('INSERT INTO workspace_memberships (workspace_id,user_id) VALUES ($1,$2)', [workspaceId, actor.userId])
    }
  })
  let revision = 'v1'
  const allowed = new Set<string>([owner.userId])
  function checkAccess(actor: Actor) {
    if (!allowed.has(actor.userId)) throw new ServiceError('FORBIDDEN', 403)
  }
  const connector: VendorConnector = {
    kind: 'feishu',
    async checkAccess(actor) { checkAccess(actor) },
    async inspect(actor, locator) {
      checkAccess(actor)
      return locator.endsWith('/base')
        ? { locator, name: '供应商登记', type: 'base', revision: null, canRead: false, sourceUrl: locator }
        : { locator, name: '保密巡检记录', type: 'document', revision, canRead: true, sourceUrl: locator }
    },
    async read(actor, _locator, expected) {
      checkAccess(actor)
      if (expected.revision !== revision) throw new ServiceError('LIBRARY_VERSION_CHANGED', 409)
      return { name: '当前标题', text: '当前正文' }
    },
  }
  const library = createLibraryService(db, { connectors: [connector] })
  const source = (await library.sources(owner)).find(({ kind }) => kind === 'feishu')!
  const space = await library.createSpace(owner, randomUUID(), {
    sourceId: source.id, name: '巡检', memberIds: [member.userId],
  })
  const file = await library.addItem(owner, randomUUID(), {
    kind: 'link', sourceId: source.id, spaceId: space.id, url: 'https://example.feishu.cn/docx/draft',
  })
  assert.ok(file.versionId)
  assert.deepEqual(await library.files(member, { view: 'all', spaceId: space.id }), { items: [], nextCursor: null })
  await assert.rejects(library.item(member, file.id), { code: 'NOT_FOUND' })
  await assert.rejects(library.prepareRefs(member, [{ kind: 'library-version', id: file.versionId }], space.id), { code: 'NOT_FOUND' })
  allowed.add(member.userId)
  assert.equal((await library.files(member, { view: 'all', spaceId: space.id, q: '巡检' })).items[0]?.id, file.id)
  assert.equal((await library.preview(member, file.id)).name, '保密巡检记录')
  allowed.delete(member.userId)
  assert.equal((await library.files(member, { view: 'recent' })).items.length, 0)

  revision = 'v2'
  await library.prepareRefs(owner, [{ kind: 'library-version', id: file.versionId }], space.id)
  await assert.rejects(library.preview(owner, file.id, file.versionId), { code: 'LIBRARY_VERSION_CHANGED' })
  const refreshed = await library.item(owner, file.id)
  assert.notEqual(refreshed.versionId, file.versionId)
  assert.deepEqual(await library.preview(owner, file.id, refreshed.versionId!), { name: '保密巡检记录', text: '当前正文' })
  const base = await library.addItem(owner, randomUUID(), {
    kind: 'link', sourceId: source.id, spaceId: space.id, url: 'https://example.feishu.cn/base',
  })
  assert.equal(base.type, 'base')
  assert.equal(base.versionId, null)
  assert.equal(base.canUseInChat, false)
  assert.equal((await library.files(owner, { view: 'all', type: 'base' })).items[0]?.id, base.id)
  await library.recordOpen(owner, base.id)
  assert.equal((await library.files(owner, { view: 'recent' })).items[0]?.id, base.id)
  await assert.rejects(library.preview(owner, base.id, refreshed.versionId!), { code: 'NOT_FOUND' })
})

test('routes catalog search, attachment downloads and membership changes through the authenticated HTTP boundary', async (t) => {
  const db = await openDatabase({ databaseUrl: process.env.TEST_DATABASE_URL })
  const workspaceId = randomUUID()
  const owner = { workspaceId, userId: randomUUID() }
  const member = { workspaceId, userId: randomUUID() }
  const store = new Store(db)
  await store.ensureLocalActor(owner)
  await store.ensureLocalActor(member)
  const values = new Map<string, Uint8Array>()
  const library = createLibraryService(db, { blobs: {
    async put(id, bytes) { values.set(id, bytes) },
    async get(id) { return values.get(id) },
    async remove(id) { values.delete(id) },
  } })
  const app = createAgentServer({
    store, library, provider: new MockProvider(),
    identity(request) {
      return [owner, member].find(({ userId }) => userId === request.headers['x-actor']) ?? null
    },
  })
  t.onTestFinished(() => app.close())
  const origin = await app.start(0)
  function call(path: string, actor: Actor = owner, method = 'GET', input?: object) {
    return fetch(origin + '/api/v1/library' + path, {
      method, headers: { 'x-actor': actor.userId, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
      ...(input ? { body: JSON.stringify(input) } : {}),
    })
  }
  async function data<T>(request: Promise<Response>, status = 200) {
    const response = await request
    assert.equal(response.status, status, response.status === status ? undefined : await response.text())
    return (await response.json() as { data: T }).data
  }
  const sources = await data<{ id: string; kind: string }[]>(call('/sources'))
  const sourceId = sources.find(({ kind }) => kind === 'model')!.id
  const space = await data<{ id: string }>(call('/spaces', owner, 'POST', { sourceId, name: '演示', memberIds: [member.userId] }), 201)
  const name = '周报 #A\'.md'
  const file = await data<{ id: string }>(call('/files', owner, 'POST', {
    kind: 'upload', sourceId, spaceId: space.id, name, contentBase64: Buffer.from('<script>文本</script>').toString('base64'),
  }), 201)
  const list = await data<{ items: { id: string }[] }>(call(`/files?view=all&spaceId=${space.id}&type=markdown`, member))
  assert.deepEqual(list.items.map(({ id }) => id), [file.id])
  const downloaded = await call(`/files/${file.id}/download`, member)
  assert.equal(downloaded.status, 200)
  assert.equal(downloaded.headers.get('content-type'), 'application/octet-stream')
  assert.match(downloaded.headers.get('content-disposition') ?? '', /^attachment; filename\*=UTF-8''%E5/)
  assert.match(downloaded.headers.get('content-disposition') ?? '', /%23A%27\.md$/)
  assert.equal(await downloaded.text(), '<script>文本</script>')

  const csv = Buffer.from('序号,类别\n'.repeat(14_000))
  const uploadedCsv = await data<{ id: string; type: string; canUseInChat: boolean }>(call('/files', owner, 'POST', {
    kind: 'upload', sourceId, name: '批量统计.csv', contentBase64: csv.toString('base64'),
  }), 201)
  assert.equal(uploadedCsv.type, 'spreadsheet')
  assert.equal(uploadedCsv.canUseInChat, false)
  const csvDownload = await call(`/files/${uploadedCsv.id}/download`, owner)
  assert.deepEqual(Buffer.from(await csvDownload.arrayBuffer()), csv)
  assert.equal((await call(`/files/${uploadedCsv.id}/download`, member)).status, 404)
  for (const [name, status] of [['伪装图像.png', 400], ['过长的文本.md', 413]] as const) {
    assert.equal((await call('/files', owner, 'POST', {
      kind: 'upload', sourceId, name, contentBase64: csv.toString('base64'),
    })).status, status)
  }

  assert.equal((await call(`/spaces/${space.id}`, member, 'PATCH', { name: '无权更新' })).status, 403)
  await data(call(`/spaces/${space.id}`, owner, 'PATCH', { name: '质量资料' }))
  assert.equal((await call('/spaces', owner, 'POST', { sourceId, name: '质量资料' })).status, 409)
  const feishuSource = sources.find(({ kind }) => kind === 'feishu')!
  const other = await data<{ id: string }>(call('/spaces', owner, 'POST', { sourceId: feishuSource.id, name: '其他存储' }), 201)
  assert.equal((await call(`/files/${file.id}/space`, owner, 'PATCH', { spaceId: other.id, fromSpaceId: space.id })).status, 400)
  assert.equal((await data<{ items: { id: string }[] }>(call(`/files?view=all&spaceId=${space.id}`, member))).items[0]?.id, file.id)
  const second = await data<{ id: string }>(call('/files', owner, 'POST', {
    kind: 'upload', sourceId, name: '第二份周报.txt', contentBase64: Buffer.from('第二份').toString('base64'),
  }), 201)
  const page = await data<{ items: { id: string }[]; nextCursor: string }>(call('/files?view=mine&q=周报&limit=1'))
  assert.deepEqual(page.items.map(({ id }) => id), [second.id])
  assert.doesNotMatch(Buffer.from(page.nextCursor, 'base64url').toString(), new RegExp(second.id))
  assert.deepEqual((await data<{ items: { id: string }[] }>(call('/files?view=mine&q=周报&limit=1&cursor=' + page.nextCursor))).items.map(({ id }) => id), [file.id])
  assert.equal((await call('/files?view=mine&q=周报&cursor=' + page.nextCursor, member)).status, 400)
  assert.equal((await call('/files?view=all&q=周报&cursor=' + page.nextCursor)).status, 400)
  const filtered = '/files?view=mine&q=周报&limit=1'
  const matching = await data<{ items: { id: string }[]; nextCursor: string }>(call(filtered + '&type=text&type=markdown'))
  assert.deepEqual(matching.items.map(({ id }) => id), [second.id])
  const continuation = '&cursor=' + matching.nextCursor
  const next = await data<{ items: { id: string }[] }>(call(filtered + '&type=markdown&type=text' + continuation))
  assert.deepEqual(next.items.map(({ id }) => id), [file.id])
  assert.equal((await call(filtered + '&type=markdown' + continuation)).status, 400)
  assert.equal((await call(filtered + '&type=markdown&type=invalid')).status, 400)
  await data(call(`/spaces/${space.id}/members?userId=${member.userId}`, owner, 'DELETE'))
  assert.equal((await call(`/files/${file.id}`, member)).status, 404)
  assert.equal((await call(`/files/${file.id}/open`, member, 'POST')).status, 404)
  assert.deepEqual(await data(call('/files?view=recent', member)), { items: [], nextCursor: null })
  await data(call(`/spaces/${space.id}`, owner, 'DELETE'))
  assert.equal((await call(`/spaces/${space.id}`)).status, 404)
  assert.equal((await call(`/files/${file.id}`)).status, 200)
  assert.equal((await call('/files?view=all&cursor=not-a-cursor')).status, 400)
})
