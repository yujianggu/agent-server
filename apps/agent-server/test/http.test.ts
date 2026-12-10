import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'vitest'
import { setTimeout as delay } from 'node:timers/promises'
import type { Attachment, Conversation, ConversationDetail, ConversationMessagesPage, Home, HomeOptions, Page, Submission, Turn } from '@agent-server/protocol'
import { MockProvider } from '../src/adapters/providers/index.js'
import { createAttachmentService } from '../src/adapters/attachments/text-files.js'
import { ProviderFailure, type ProviderInput, type ProviderReconcileInput, type TurnProvider } from '../src/modules/turns/ports/turn-provider.js'
import type { Actor } from '../src/modules/conversations/ports/conversation-repository.js'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { Store, openStore } from '../src/adapters/persistence/index.js'
import { createAgentServer } from '../src/server.js'
import { createExpertCapabilityCatalog, type ExpertCapabilityCatalog } from '../src/modules/experts/application/capabilities.js'

const actor = {
  workspaceId: '33b5b680-362e-44f4-ae5c-99d2a0128f14',
  userId: 'fd33df88-c4f3-4343-9e27-c814e258935a',
}
const project = { id: '10001', name: '开发项目' }
const api = '/api/v1'

interface ServerFixture {
  provider?: TurnProvider
  attachments?: boolean
  dataDir?: string
  expertCapabilities?: ExpertCapabilityCatalog
  otherActor?: Actor
  projects?: (typeof project)[]
  otherProjects?: (typeof project)[]
}

async function start(t: TestContext, options: ServerFixture = {}) {
  const database = await openDatabase({ dataDir: options.dataDir })
  const store = new Store(database)
  await store.ensureLocalActor(actor, options.projects ?? [project])
  if (options.otherActor) await store.ensureLocalActor(options.otherActor, options.otherProjects)
  const webRoot = await mkdtemp(join(tmpdir(), 'agent-web-'))
  await writeFile(join(webRoot, 'index.html'), '<main>Agent Server</main>')
  const attachments = options.attachments ? createAttachmentService({ root: join(webRoot, 'attachments') }) : undefined
  const app = createAgentServer({ store, provider: options.provider ?? new MockProvider({ delayMs: 35 }), expertCapabilities: options.expertCapabilities, attachments,
    identity: request => request.headers['x-fixture-user'] ? options.otherActor ?? null : actor, webRoot, pollMs: 20 })
  const origin = await app.start(0)
  t.onTestFinished(async () => {
    try { await app.close() } finally {
      await rm(webRoot, { recursive: true, force: true })
      if (options.dataDir) await rm(options.dataDir, { recursive: true, force: true })
    }
  })
  return Object.assign((path: string, init?: RequestInit) => fetch(origin + path, init), { database, webRoot })
}

function submit(body: unknown, key: string): RequestInit {
  return { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key }, body: JSON.stringify(body) }
}

async function decode<T>(response: Response, status = 200): Promise<T> {
  assert.equal(response.status, status, response.status === status ? undefined : await response.text())
  const body = await response.json() as { success: boolean, data: T }
  assert.equal(body.success, true)
  return body.data
}

async function waitForFinished(get: Awaited<ReturnType<typeof start>>, path: string, headers?: Record<string, string>) {
  for (let i = 0; i < 80; i++) {
    const detail = await decode<ConversationDetail>(await get(path, { headers }))
    if (!detail.activeTurn) return detail
    await delay(25)
  }
  throw new Error('Execution did not finish')
}

test('serves numeric chat links and resolves legacy links within the owner scope', async t => {
  const get = await start(t, { otherActor: { ...actor, userId: 'e47050fa-8f58-48dc-92bb-53eeac9eeee9' } })
  const { conversationId } = await decode<Submission>(await get(api + '/conversations', submit({
    text: '旧链接测试', providerId: 'codex',
  }, 'legacy-chat-link')), 201)
  assert.match(conversationId, /^[1-9]\d*$/)

  const legacyId = 'c2e7f987-5d07-4121-83df-71d00c4ba6b1'
  await get.database.transaction(tx => tx.run(`
    INSERT INTO conversation_legacy_ids (workspace_id, legacy_conversation_id, conversation_id) VALUES ($1, $2, $3)
  `, [actor.workspaceId, legacyId, conversationId]))
  const canonical = `${api}/conversations/${conversationId}`
  const legacy = `${api}/conversations/${legacyId}`
  for (const route of [`/c/${conversationId}`, `/c/${legacyId}`]) assert.equal((await get(route)).status, 200)
  assert.equal((await get(legacy, { headers: { 'X-Fixture-User': 'other' } })).status, 404)
  assert.equal((await get(`${api}/conversations/9223372036854775808`)).status, 400)
  const detail = await waitForFinished(get, legacy)
  assert.equal(detail.conversation.id, conversationId)
  const continuation = await decode<Submission>(await get(legacy + '/turns', submit({ text: '沿用旧链接续聊' }, 'legacy-chat-next')), 202)
  assert.equal(continuation.conversationId, conversationId)
  assert.deepEqual(await decode<Submission>(await get(canonical + '/turns', submit({ text: '沿用旧链接续聊' }, 'legacy-chat-next')), 202), continuation)
})

test('only the owner can permanently delete an archived chat through HTTP', async t => {
  const get = await start(t, { otherActor: { ...actor, userId: 'e47050fa-8f58-48dc-92bb-53eeac9eeee9' }, otherProjects: [{ ...project, id: '10002' }] })
  const { conversationId } = await decode<Submission>(await get(api + '/conversations', submit({
    text: '等待永久删除的项目会话', providerId: 'codex', projectId: project.id,
  }, 'delete-project-chat')), 201)
  const path = `${api}/conversations/${conversationId}`
  const search = `${api}/conversations/search?q=${encodeURIComponent('等待永久删除的项目会话')}`
  await waitForFinished(get, path)
  assert.equal((await decode<Page<Conversation>>(await get(search))).items[0]?.id, conversationId)
  assert.equal((await get(path, { method: 'DELETE', headers: { 'X-Fixture-User': 'other' } })).status, 404)
  assert.equal((await get(path, { method: 'DELETE', headers: { Origin: 'https://other.example' } })).status, 403)
  const archive = { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: '{"archived":true}' }
  await decode(await get(path + '/view-state', archive))
  assert.deepEqual(await decode(await get(path, { method: 'DELETE' })), { id: conversationId })
  for (const suffix of ['', '/messages', '/events?after=0']) {
    assert.equal((await get(path + suffix)).status, 404)
  }
  assert.equal((await get(path, { method: 'DELETE' })).status, 404)
  assert.deepEqual((await decode<Page<Conversation>>(await get(search))).items, [])
})

test('serves administration pages as workspace deep links', async t => {
  const get = await start(t)
  for (const path of ['/admin', '/admin/overview', '/admin/skills/overview', '/admin/skills/sources', '/admin/dictionaries', '/admin/work-directories', '/admin/projects']) {
    const response = await get(path)
    assert.equal(response.status, 200)
    assert.match(await response.text(), /Agent Server/)
  }
  assert.equal((await get('/admin/unknown')).status, 404)
  assert.equal((await get(api + '/admin/dictionaries')).status, 403)
})

test('renames only owned conversations and searches the saved title', async t => {
  const get = await start(t, { otherActor: { ...actor, userId: 'e47050fa-8f58-48dc-92bb-53eeac9eeee9' }, otherProjects: [{ ...project, id: '10002' }] })
  const { conversationId } = await decode<Submission>(await get(api + '/conversations', submit({
    text: '原始聊天标题', providerId: 'codex', projectId: project.id,
  }, 'rename-chat')), 201)
  const path = `${api}/conversations/${conversationId}`
  const original = await waitForFinished(get, path)
  const rename = (title: string, headers = {}) => get(path, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ title }),
  })
  assert.equal((await rename(' ')).status, 400)
  assert.equal((await rename('字'.repeat(81))).status, 400)
  assert.equal((await rename('成员改名', { 'X-Fixture-User': 'other' })).status, 404)
  const updated = await decode<Conversation>(await rename('  新的聊天标题  '))
  assert.equal(updated.title, '新的聊天标题')
  assert.equal(updated.updatedAt, original.conversation.updatedAt)
  const saved = await decode<ConversationDetail>(await get(path))
  assert.deepEqual(saved.messages, original.messages)
  assert.equal(saved.conversation.title, updated.title)
  const search = async (q: string) => decode<Page<Conversation>>(await get(`${api}/conversations/search?q=${encodeURIComponent(q)}`))
  assert.deepEqual((await search('原始聊天标题')).items, [])
  assert.deepEqual((await search('新的聊天标题')).items.map(chat => chat.id), [conversationId])
})

test('records feedback only for visible finished replies and returns it in older pages', async t => {
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const mock = new MockProvider({ delayMs: 0 })
  const get = await start(t, {
    otherActor: { ...actor, userId: 'e47050fa-8f58-48dc-92bb-53eeac9eeee9' },
    provider: {
      async run(input) { await held; await mock.run(input) },
      async close() { release(); await mock.close() },
    },
  })
  const { conversationId, turnId } = await decode<Submission>(await get(api + '/conversations', submit({
    text: '请先给出可反馈的回复', providerId: 'codex',
  }, 'feedback-chat')), 201)
  const path = `${api}/conversations/${conversationId}`
  const route = `${path}/turns/${turnId}/feedback`
  const rate = (feedback: unknown, headers = {}) => get(route, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ feedback }),
  })
  try {
    assert.equal((await rate('helpful')).status, 409)
  } finally { release() }
  const first = await waitForFinished(get, path)
  assert.equal(first.turns[0]?.status, 'completed')
  assert.equal((await rate('good')).status, 400)
  assert.equal((await rate('helpful', { 'X-Fixture-User': 'other' })).status, 404)
  assert.deepEqual(await decode(await rate('helpful')), { feedback: 'helpful' })
  const rated = await decode<ConversationDetail>(await get(path))
  assert.equal(rated.turns[0]?.feedback, 'helpful')
  assert.equal(rated.cursor, first.cursor + 1)
  await decode(await rate('helpful'))
  assert.equal((await decode<ConversationDetail>(await get(path))).cursor, rated.cursor)
  assert.deepEqual(await decode(await rate('unhelpful')), { feedback: 'unhelpful' })

  await decode(await get(path + '/turns', submit({ text: '然后发送第二轮' }, 'feedback-next')), 202)
  const second = await waitForFinished(get, path)
  assert.equal(second.turns[1]?.feedback, undefined)
  const tail = await decode<ConversationDetail>(await get(path + '?limit=1'))
  const earlier = await decode<ConversationMessagesPage>(await get(path + '/messages?before=' + tail.nextCursor))
  assert.equal(earlier.turns.find(turn => turn.id === turnId)?.feedback, 'unhelpful')
  assert.equal(earlier.cursor, tail.cursor)
  assert.deepEqual(await decode(await rate(null)), { feedback: null })
  assert.equal((await decode<ConversationDetail>(await get(path))).turns[0]?.feedback, undefined)
})

test('submits idempotently, keeps executing after SSE disconnect, and replays saved events', async t => {
  const get = await start(t)
  const body = { text: '设计首页结构', providerId: 'codex', projectId: project.id }
  const first = await decode<Submission>(await get(`${api}/conversations`, submit(body, 'first-unique')), 201)
  assert.deepEqual(await decode<Submission>(await get(`${api}/conversations`, submit(body, 'first-unique')), 201), first)
  const conflict = await get(`${api}/conversations`, submit({ ...body, text: '另一个请求' }, 'first-unique'))
  assert.equal(conflict.status, 409)
  const conflictBody = await conflict.json() as { error: { code: string } }
  assert.equal(conflictBody.error.code, 'IDEMPOTENCY_CONFLICT')
  const path = `${api}/conversations/${first.conversationId}`

  const ctrl = new AbortController()
  const live = await get(`${path}/events?after=0`, { signal: ctrl.signal })
  assert.match(live.headers.get('content-type') ?? '', /text\/event-stream/)
  ctrl.abort()
  const detail = await waitForFinished(get, path)
  assert.equal(detail.turns.at(-1)?.status, 'completed')
  assert.ok(detail.messages.some(message => message.role === 'assistant' && message.text))

  const replayController = new AbortController()
  const replay = await get(`${path}/events?after=${detail.cursor - 1}`, { signal: replayController.signal })
  const reader = replay.body!.getReader()
  const { value } = await reader.read()
  replayController.abort()
  const chunk = new TextDecoder().decode(value)
  assert.match(chunk, new RegExp(`id: ${detail.cursor}\\n`))
  assert.match(chunk, /event: turn.finished/)
  assert.doesNotMatch(chunk, /event: turn.started/)
})

test('stops only the requested turn and accepts a later continuation', async t => {
  const get = await start(t, { provider: new MockProvider({ delayMs: 100 }) })
  const first = await decode<Submission>(await get(`${api}/conversations`, submit({ text: '需要停止', providerId: 'codex' }, 'flag-stop')), 201)
  const path = `${api}/conversations/${first.conversationId}`
  let working: ConversationDetail | undefined
  for (let i = 0; i < 50 && !working?.messages.some(message => message.role === 'assistant'); i++) {
    working = await decode<ConversationDetail>(await get(path))
    await delay(10)
  }
  assert.equal(working?.activeTurn?.status, 'running')
  const stop = `${path}/turns/${first.turnId}/stop`
  const requested = await decode<Turn>(await get(stop, { method: 'POST' }))
  assert.ok(['stopping', 'stopped'].includes(requested.status))
  const detail = await waitForFinished(get, path)
  assert.equal(detail.turns.at(-1)?.status, 'stopped')
  assert.equal((await decode<Turn>(await get(stop, { method: 'POST' }))).status, 'stopped')
  const second = await decode<Submission>(await get(`${path}/turns`, submit({ text: '继续' }, 'next-turn')), 202)
  assert.notEqual(first.turnId, second.turnId)
  assert.equal((await waitForFinished(get, path)).turns.at(-1)?.status, 'completed')
})

test('validates write intent and inputs, and updates all visible conversation groups on archive', async t => {
  const get = await start(t)
  const request = submit({ text: '需要检索的会话', providerId: 'codex', projectId: project.id }, 'home-archive')
  const crossOrigin = await get(`${api}/conversations`, { ...request, headers: { ...request.headers, Origin: 'https://other.invalid' } })
  assert.equal(crossOrigin.status, 403)
  assert.equal((await get(`${api}/conversations`, submit({ text: '  ', providerId: 'codex' }, 'blank'))).status, 400)
  assert.equal((await get(`${api}/conversations?limit=0`)).status, 400)
  const { conversationId } = await decode<Submission>(await get(`${api}/conversations`, request), 201)
  const path = `${api}/conversations/${conversationId}`
  async function patch(pinnedOrArchived: unknown) {
    return decode<Conversation>(await get(`${path}/view-state`, { ...submit(pinnedOrArchived, 'view-state'), method: 'PATCH' }))
  }
  assert.equal((await patch({ pinned: true })).pinned, true)
  const search = `${api}/conversations/search?q=${encodeURIComponent('检索')}`
  assert.equal((await decode<{ items: Conversation[] }>(await get(search))).items.length, 1)
  assert.equal((await patch({ archived: true })).archived, true)
  const home = await decode<{ recent: Conversation[], pinned: Conversation[] }>(await get(`${api}/home`))
  assert.deepEqual([home.recent.length, home.pinned.length], [0, 0])
  assert.equal((await decode<{ items: Conversation[] }>(await get(search))).items.length, 0)
  assert.equal((await patch({ archived: false })).pinned, true)
  for (const route of ['/', '/chat', `/chat?project=${project.id}`, `/c/${conversationId}`]) {
    const web = await get(route)
    assert.equal(web.status, 200, route)
    assert.match(await web.text(), /Agent Server/)
  }
  const libraryId = 'c2e7f987-5d07-4121-83df-71d00c4ba6b1'
  for (const path of ['/library', `/library/spaces/${libraryId}`, `/library/sources/${libraryId}`, `/library/items/${libraryId}`]) {
    assert.equal((await get(path)).status, 200)
  }
  assert.equal((await get('/library/spaces/invalid')).status, 404)
})

test('returns a separate personal conversation page without narrowing recent conversations', async t => {
  const get = await start(t)
  async function create(title: string, key: string, projectId?: string) {
    const { conversationId } = await decode<Submission>(await get(`${api}/conversations`,
      submit({ text: title, providerId: 'codex', projectId }, key)), 201)
    await waitForFinished(get, `${api}/conversations/${conversationId}`)
    return conversationId
  }

  const earlier = await create('较早的个人会话', 'personal-earlier')
  const latest = await create('最近的个人会话', 'personal-latest')
  const projectChat = await create('项目对话', 'project-chat', project.id)

  const first = await decode<Page<Conversation>>(await get(`${api}/conversations?view=personal&limit=1`))
  assert.deepEqual(first.items.map(({ id }) => id), [latest])
  assert.ok(first.nextCursor)
  const second = await decode<Page<Conversation>>(await get(`${api}/conversations?view=personal&limit=1&cursor=${first.nextCursor}`))
  assert.deepEqual(second.items.map(({ id }) => id), [earlier])
  assert.equal(second.nextCursor, null)

  const { personal, pinned, recent } = await decode<Home>(await get(`${api}/home`))
  assert.deepEqual(personal.items.map(({ id }) => id), [latest, earlier])
  assert.equal(personal.nextCursor, null)
  assert.deepEqual(pinned, [])
  assert.deepEqual(recent.map(({ id }) => id), [projectChat, latest, earlier])
})

test('applies authorized attachments and experts and replays an acceptance after the file is removed', async t => {
  const observed: { text: string; instruction: string | null }[] = []
  class RecordingProvider extends MockProvider {
    override async run(input: ProviderInput) {
      observed.push({ text: input.text, instruction: input.instruction })
      return super.run(input)
    }
  }
  const get = await start(t, { provider: new RecordingProvider(), attachments: true })
  const expertName = '项目依赖专家'
  await decode(await get(api + '/experts', submit({
    name: expertName, code: 'project-dependencies', instruction: 'Respond as a software architect.',
  }, 'create-dependency-expert')), 201)
  const options = await decode<HomeOptions>(await get(`${api}/home/options`))
  assert.equal(options.capabilities.files, true)
  const expert = options.experts.find(({ name }) => name === expertName)
  assert.ok(expert)
  const content = '项目采用 PostgreSQL。'
  const uploaded = await decode<Attachment>(await get(`${api}/attachments`, submit({ name: '方案.md', contentBase64: Buffer.from(content).toString('base64') }, 'upload')), 201)
  const fileRefs = [{ kind: 'attachment', id: uploaded.id }]
  const submission = submit({ text: '梳理项目依赖', providerId: 'codex', defaultExpertId: expert.id, fileRefs }, 'with-file')
  const first = await decode<Submission>(await get(`${api}/conversations`, submission), 201)
  const path = `${api}/conversations/${first.conversationId}`
  const detail = await waitForFinished(get, path)
  assert.deepEqual(detail.messages[0]?.fileRefs, fileRefs)
  assert.equal(detail.messages[0]?.text, '梳理项目依赖')
  assert.ok(observed.some(input => input.text.includes(content) && input.instruction?.includes('software architect')))
  await rm(join(get.webRoot, 'attachments', actor.workspaceId, actor.userId, uploaded.id + '.json'))
  assert.deepEqual(await decode<Submission>(await get(`${api}/conversations`, submission), 201), first)
  const failure = await get(`${path}/turns`, submit({ text: '继续分析', fileRefs }, 'after-removal'))
  assert.equal(failure.status, 422)
  const error = await failure.json() as { error: { code: string } }
  assert.equal(error.error.code, 'ATTACHMENT_NOT_READY')
})

test('dispatches independent chats and continuations with their authenticated owner and saved project', async t => {
  const otherOwner = { ...actor, userId: 'e47050fa-8f58-48dc-92bb-53eeac9eeee9' }
  const second = { id: '10002', name: '第二个项目' }
  const otherProject = { id: '10003', name: project.name }
  const runs: ProviderInput[] = []
  const mock = new MockProvider({ delayMs: 0 })
  const get = await start(t, {
    projects: [project, second], otherActor: otherOwner, otherProjects: [otherProject],
    provider: { async run(input) { runs.push(input); await mock.run(input) } },
  })
  async function turn(key: string, projectId?: string, conversationId?: string, other = false) {
    const base = api + '/conversations'
    const init = submit(conversationId ? { text: key } : { text: key, providerId: 'codex', projectId }, key)
    const headers: Record<string, string> = other ? { 'x-fixture-user': 'other' } : {}
    const result = await decode<Submission>(await get(conversationId ? base + '/' + conversationId + '/turns' : base,
      { ...init, headers: { ...init.headers, ...headers } }), conversationId ? 202 : 201)
    const detail = await waitForFinished(get, base + '/' + result.conversationId, headers)
    assert.equal(detail.turns.at(-1)?.status, 'completed')
    return result
  }
  const first = await turn('scope-first', project.id)
  await turn('scope-new-chat', project.id)
  await turn('scope-continue', undefined, first.conversationId)
  await turn('scope-second-project', second.id)
  await turn('scope-other-owner', otherProject.id, undefined, true)
  const { personalProject } = await decode<Home>(await get(api + '/home'))
  await turn('scope-personal')
  const scopes = runs.map(input => input.scope)
  assert.deepEqual(scopes.map(scope => scope.username), [actor.userId, actor.userId, actor.userId, actor.userId, otherOwner.userId, actor.userId])
  assert.deepEqual(scopes.map(({ workspaceId, userId, projectId }) => ({ workspaceId, userId, projectId })), [
    ...Array.from({ length: 3 }, () => ({ ...actor, projectId: project.id })),
    { ...actor, projectId: second.id }, { ...otherOwner, projectId: otherProject.id }, { ...actor, projectId: personalProject.id },
  ])
  assert.deepEqual(scopes.map(scope => scope.projectName), [
    project.name, project.name, project.name, second.name, otherProject.name, personalProject.name,
  ])
  assert.deepEqual(runs.map(input => input.threadId), [null, null, 'mock-thread-' + first.turnId, null, null, null])
})

test('recovers an already dispatched turn by reading the stored provider mapping without sending again', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'agent-worker-'))
  const previous = await openStore({ dataDir })
  const submission = await (async () => {
    try {
      await previous.ensureLocalActor(actor, [project])
      const submitted = await previous.submit(actor, 'recover-previous', { text: '需要恢复的历史回合', providerId: 'codex', projectId: project.id })
      const oldJob = await previous.claim('previous-worker', 300)
      assert.ok(oldJob)
      await previous.bindThread(oldJob, 'stored-thread-id')
      await previous.beginDispatch(oldJob)
      await previous.bindTurn(oldJob, 'stored-turn-id')
      return submitted
    } finally {
      await previous.close()
    }
  })()
  await delay(320)

  let sent = 0
  const observed: Pick<ProviderReconcileInput, 'scope' | 'threadId' | 'providerTurnId' | 'clientUserMessageId'>[] = []
  const get = await start(t, {
    dataDir,
    provider: {
      async run() { sent++ },
      async reconcile(input) {
        observed.push({ scope: input.scope, threadId: input.threadId, providerTurnId: input.providerTurnId, clientUserMessageId: input.clientUserMessageId })
        await input.replace('恢复到的回复')
      },
    },
  })
  const detail = await waitForFinished(get, `${api}/conversations/${submission.conversationId}`)
  const scope = { ...actor, username: actor.userId, projectId: project.id, userDisplayName: actor.userId, projectName: project.name }
  assert.deepEqual(observed, [{ scope, threadId: 'stored-thread-id', providerTurnId: 'stored-turn-id', clientUserMessageId: submission.turnId }])
  assert.equal(sent, 0)
  assert.equal(detail.messages.at(-1)?.text, '恢复到的回复')
  assert.equal(detail.turns.at(-1)?.status, 'completed')
})

test('manages workspace experts and sends the selected revision for each turn', async t => {
  const instructions: (string | null)[] = []
  const withoutExpert: (boolean | undefined)[] = []
  class RecordingProvider extends MockProvider {
    override async run(input: ProviderInput) {
      instructions.push(input.instruction)
      withoutExpert.push(input.clearExpertInstruction)
      return super.run(input)
    }
  }
  const get = await start(t, { provider: new RecordingProvider({ delayMs: 0 }) })
  const catalog = await decode<{ id: string; builtin: boolean }[]>(await get(api + '/experts'))
  assert.deepEqual(catalog, [])
  assert.deepEqual(await decode(await get(api + '/experts/capabilities')), { skills: [], plugins: [] })
  const fields = { name: '质量工单专家', code: 'quality-ticket', category: '质量安全', instruction: '先收集批次。' }
  const request = submit(fields, 'create-expert')
  const { id } = await decode<{ id: string }>(await get(api + '/experts', request), 201)
  assert.match(id, /^[1-9]\d*$/)
  assert.equal((await get(api + '/experts/7b91183a-8210-4ec1-8a57-ab2d59057b37')).status, 400)
  assert.equal((await decode<{ id: string }>(await get(api + '/experts', request), 201)).id, id)
  const duplicate = await get(api + '/experts', submit(fields, 'duplicate-expert'))
  assert.equal(duplicate.status, 409)
  const expertPath = api + '/experts/' + id
  assert.equal((await get('/experts/' + id)).status, 200)
  const options = await decode<HomeOptions>(await get(api + '/home/options'))
  assert.deepEqual(options.experts.find(expert => expert.id === id), { id, name: fields.name })

  const patch = (value: unknown) => get(expertPath, { ...submit(value, 'edit-expert'), method: 'PATCH' })
  assert.equal((await patch({ code: 'replacement' })).status, 400)
  const started = await decode<Submission>(await get(api + '/conversations', submit({
    text: '整理工单', providerId: 'codex', defaultExpertId: id,
  }, 'expert-conversation')), 201)
  const path = api + '/conversations/' + started.conversationId
  assert.deepEqual((await waitForFinished(get, path)).turns.at(-1)?.expert, { id, name: fields.name, version: 1, source: 'owner' })
  await decode(await patch({ instruction: '同时核对异常时间。' }))
  const { id: replacementId } = await decode<{ id: string }>(await get(api + '/experts', submit({
    name: '交付检查专家', code: 'delivery-check', instruction: '检查交付记录是否完整。',
  }, 'create-replacement-expert')), 201)
  const next = (body: unknown, key: string) => get(path + '/turns', submit(body, key))
  await decode(await next({ text: '临时请另一位专家', expertOverrideId: replacementId }, 'override-expert'), 202)
  assert.equal((await waitForFinished(get, path)).turns.at(-1)?.expert?.id, replacementId)
  await decode(await next({ text: '继续整理工单' }, 'continue-expert'), 202)
  const details = await waitForFinished(get, path)
  assert.equal(details.turns.at(-1)?.expert?.version, 2)
  assert.equal(details.turns[0]?.expert?.version, 1)
  assert.equal(instructions[0], fields.instruction)
  assert.equal(instructions[2], '同时核对异常时间。')

  await decode(await patch({ enabled: false }))
  const after = await decode<HomeOptions>(await get(api + '/home/options'))
  assert.ok(!after.experts.some(expert => expert.id === id))
  assert.equal((await next({ text: '默认专家已停用' }, 'disabled-expert')).status, 422)
  await decode(await next({ text: '请使用有效专家', expertOverrideId: replacementId }, 'replacement-expert'), 202)
  assert.equal((await waitForFinished(get, path)).turns.at(-1)?.expert?.id, replacementId)

  const unassigned = await decode<Submission>(await get(api + '/conversations', submit({
    text: '从无专家开始', providerId: 'codex',
  }, 'unassigned-expert')), 201)
  const unassignedPath = api + '/conversations/' + unassigned.conversationId
  await waitForFinished(get, unassignedPath)
  await decode(await get(unassignedPath + '/turns', submit({ text: '临时专家', expertOverrideId: replacementId }, 'temporary-expert')), 202)
  await waitForFinished(get, unassignedPath)
  await decode(await get(unassignedPath + '/turns', submit({ text: '回到常规对话' }, 'clear-expert')), 202)
  assert.equal((await waitForFinished(get, unassignedPath)).turns.at(-1)?.expert, undefined)
  assert.equal(instructions.at(-1), null)
  assert.equal(withoutExpert.at(-1), true)
})

test('loads managed expert guidance once and pins the executed revision when retrying', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'expert-execution-'))
  t.onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const registry = join(directory, 'capabilities.json')
  const skillPath = 'quality/skills/intake/SKILL.md'
  const manifestPath = 'quality/.codex-plugin/plugin.json'
  const guidance = '收集质量工单的批次、缺陷和时间。'
  const skill = ['---', 'name: intake', 'description: Quality intake', '---', '', guidance].join('\n')
  const manifest = JSON.stringify({ name: 'quality', version: '1.0.0', skills: './skills' })
  const sha256 = (data: string) => createHash('sha256').update(data).digest('hex')
  for (const [path, content] of [[skillPath, skill], [manifestPath, manifest]] as const) {
    await mkdir(dirname(join(directory, path)), { recursive: true })
    await writeFile(join(directory, path), content)
  }
  const standalone = { id: 'intake', name: '受理规范', version: '1.0.0', file: skillPath, sha256: sha256(skill) }
  const plugin = {
    id: 'quality', name: '质量受理', version: '1.0.0', directory: 'quality', manifestSha256: sha256(manifest),
    skills: [{ id: standalone.id, version: standalone.version, file: 'skills/intake/SKILL.md', sha256: standalone.sha256 }],
  }
  const configure = (skillVersion: string) => writeFile(registry, JSON.stringify({
    skills: [{ ...standalone, version: skillVersion }],
    plugins: [{ ...plugin, skills: plugin.skills.map(entry => ({ ...entry, version: skillVersion })) }],
  }))
  await configure('1.0.0')

  const instructions: (string | null)[] = []
  const get = await start(t, {
    expertCapabilities: createExpertCapabilityCatalog(registry),
    provider: {
      async run(input) {
        instructions.push(input.instruction)
        await input.bindThread(input.threadId ?? 'expert-execution-test')
        await input.beforeDispatch()
        if (instructions.length === 1) throw new ProviderFailure('PROVIDER_TURN_REJECTED')
        await input.replace('已整理工单')
      },
    },
  })
  const capabilities = await decode<{ skills: { id: string }[]; plugins: { id: string }[] }>(await get(api + '/experts/capabilities'))
  assert.deepEqual(capabilities.skills.map(skill => skill.id), [standalone.id])
  assert.deepEqual(capabilities.plugins.map(item => item.id), [plugin.id])
  const fields = {
    name: '质量工单专家', code: 'intake', instruction: '根据受理规范生成工单草稿。',
    skillIds: [standalone.id], pluginIds: [plugin.id],
  }
  const unknownBinding = await get(api + '/experts', submit({ ...fields, skillIds: ['unconfigured'] }, 'invalid-binding'))
  assert.equal(unknownBinding.status, 422)
  const { id } = await decode<{ id: string }>(await get(api + '/experts', submit(fields, 'managed-expert')), 201)
  const first = await decode<Submission>(await get(api + '/conversations', submit({
    text: '整理第一张工单', providerId: 'codex', defaultExpertId: id,
  }, 'first-expert-execution')), 201)
  const path = api + '/conversations/' + first.conversationId
  assert.equal((await waitForFinished(get, path)).turns.at(-1)?.status, 'failed')
  assert.equal(instructions[0]?.split(guidance).length, 2)

  const patch = (input: unknown) => get(api + '/experts/' + id, { ...submit(input, 'revise'), method: 'PATCH' })
  await writeFile(registry, JSON.stringify({ skills: [{ ...standalone, version: '1.1.0' }], plugins: [plugin] }))
  assert.equal((await patch({ pluginIds: [plugin.id] })).status, 422)
  await decode(await patch({ enabled: false }))
  assert.equal((await patch({ enabled: true })).status, 422)
  await configure('1.0.0')
  await decode(await patch({ enabled: true, instruction: '新版本指令。' }))
  await configure('1.1.0')
  const changed = await decode<Submission>(await get(path + '/turns', submit({ retryOfTurnId: first.turnId }, 'changed-skill')), 202)
  assert.equal((await waitForFinished(get, path)).turns.at(-1)?.errorCode, 'EXPERT_CAPABILITY_UNAVAILABLE')
  assert.equal(instructions.length, 1)

  await configure('1.0.0')
  await decode(await get(path + '/turns', submit({ retryOfTurnId: changed.turnId }, 'retry-original-skill')), 202)
  const history = await waitForFinished(get, path)
  assert.equal(history.turns.at(-1)?.status, 'completed')
  assert.equal(history.turns.at(-1)?.expert?.version, 1)
  assert.equal(instructions[1], instructions[0])

  await decode(await get(path + '/turns', submit({ text: '全新回合' }, 'send-latest-expert')), 202)
  assert.equal((await waitForFinished(get, path)).turns.at(-1)?.expert?.version, 2)
  assert.ok(instructions[2]?.includes('新版本指令。'))
})

test('rechecks the expert at dispatch if it is disabled after the turn was accepted', async t => {
  let stage!: () => void
  let resume!: () => void
  const staged = new Promise<void>((resolve) => { stage = resolve })
  const ready = new Promise<void>((resolve) => { resume = resolve })
  let dispatched = false
  const get = await start(t, {
    provider: {
      async run(input) {
        await input.bindThread('expert-revocation-test')
        stage()
        await ready
        await input.beforeDispatch()
        dispatched = true
      },
    },
  })
  const { id } = await decode<{ id: string }>(await get(api + '/experts', submit({
    name: '待停用专家', code: 'revoked', instruction: '整理当前记录。',
  }, 'create-revoked')), 201)
  const first = await decode<Submission>(await get(api + '/conversations', submit({
    text: '待发送', providerId: 'codex', defaultExpertId: id,
  }, 'queue-revoked')), 201)
  try {
    await staged
    await decode(await get(api + '/experts/' + id, { ...submit({ enabled: false }, 'disable'), method: 'PATCH' }))
  } finally {
    resume()
  }
  const path = api + '/conversations/' + first.conversationId
  assert.equal((await waitForFinished(get, path)).turns.at(-1)?.errorCode, 'EXPERT_UNAVAILABLE')
  assert.equal(dispatched, false)
})

test('updates personal expert pins through the expert API', async t => {
  const get = await start(t)
  const path = api + '/experts'
  type ExpertPinState = { id: string; pinned: boolean; version: number }
  const expert = await decode<ExpertPinState>(await get(path, submit({
    name: '置顶专家', code: 'pin-example', instruction: '整理本轮问题。',
  }, 'create-pin-expert')), 201)
  const pinPath = path + '/' + expert.id + '/pin'
  const patch = (body: unknown) => ({ ...submit(body, 'pin'), method: 'PATCH' })
  assert.equal((await get(pinPath, patch({ pinned: 'true' }))).status, 400)
  assert.equal((await get(pinPath, patch({ pinned: true, role: 'owner' }))).status, 400)
  assert.equal((await decode<ExpertPinState>(await get(pinPath, patch({ pinned: true })))).pinned, true)
  const pinned = await decode<ExpertPinState>(await get(path + '/' + expert.id))
  assert.equal(pinned.pinned, true)
  assert.equal(pinned.version, expert.version)
  assert.equal((await decode<ExpertPinState[]>(await get(path))).find(({ id }) => id === expert.id)?.pinned, true)
  assert.equal((await decode<ExpertPinState>(await get(pinPath, patch({ pinned: false })))).pinned, false)
})

test('manages shared business categories through the expert API', async t => {
  const get = await start(t)
  const path = api + '/experts'
  type Folder = { id: string; name: string; canManage: boolean; icon: string; description: string }
  type ExpertLocation = { id: string; category: string; folderId: string | null }
  const defaults = await decode<Folder[]>(await get(path + '/folders'))
  assert.deepEqual(defaults.map(({ name }) => name).sort(), ['研发协作', '质量安全'].sort())
  assert.equal(defaults.find(({ name }) => name === '研发协作')?.icon, 'code')
  assert.equal(defaults.find(({ name }) => name === '质量安全')?.icon, 'shield')
  assert.ok(defaults.every(({ description }) => description))
  assert.equal((await get(path + '/folders', submit({ name: '  ' }, 'invalid-folder'))).status, 400)
  const metadata = { icon: 'shield', description: '汇总质检记录。' }
  const folder = await decode<Folder>(await get(path + '/folders', submit({ name: '质检专家', ...metadata }, 'create-folder')), 201)
  assert.match(folder.id, /^[1-9]\d*$/)
  assert.deepEqual(await decode<Folder>(await get(path + '/folders/' + folder.id)), folder)
  assert.deepEqual({ icon: folder.icon, description: folder.description }, metadata)
  assert.equal(folder.canManage, true)
  const expert = await decode<ExpertLocation>(await get(path, submit({
    name: '质量工单专家', code: 'folder-ticket', category: '质量安全', instruction: '先收集批次。', folderId: folder.id,
  }, 'create-in-folder')), 201)
  assert.equal(expert.folderId, folder.id)
  assert.equal(expert.category, folder.name)

  const patch = (body: unknown) => ({ ...submit(body, 'update'), method: 'PATCH' })
  const renamed = await decode<Folder>(await get(path + '/folders/' + folder.id, patch({ name: '每日使用' })))
  assert.equal(renamed.name, '每日使用')
  assert.equal(renamed.icon, metadata.icon)
  assert.equal(renamed.description, metadata.description)
  const edited = await decode<Folder>(await get(path + '/folders/' + folder.id, patch({ icon: 'book', description: '' })))
  assert.deepEqual(edited, { ...renamed, icon: 'book', description: '' })
  assert.deepEqual((await decode<Folder[]>(await get(path + '/folders'))).find(({ id }) => id === folder.id), edited)
  const detail = path + '/' + expert.id
  assert.equal((await decode<ExpertLocation>(await get(detail))).category, renamed.name)
  assert.deepEqual(await decode(await get(path + '/folders/' + folder.id, { method: 'DELETE' })), { id: folder.id })
  const unfiled = await decode<ExpertLocation>(await get(detail))
  assert.equal(unfiled.folderId, null)
  assert.equal(unfiled.category, '')
  assert.deepEqual(await decode<Folder[]>(await get(path + '/folders')), defaults)
  assert.deepEqual(await decode(await get(detail, { method: 'DELETE' })), { id: expert.id })
  assert.equal((await get(detail)).status, 404)
})

test('uses the configured Codex catalog while the mock provider executes the turn', async t => {
  const models = [{ id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol' }]
  let available = true
  const provider = new MockProvider({
    delayMs: 0,
    modelCatalog: {
      async listModels() {
        if (!available) throw new ProviderFailure('PROVIDER_UNAVAILABLE')
        return { models, defaultModelId: 'gpt-6.2-sol' }
      },
      async close() {},
    },
  })
  const get = await start(t, { provider })
  const optionsPath = api + '/home/options'
  const conversationPath = api + '/conversations'
  const options = await decode<HomeOptions>(await get(optionsPath))
  assert.deepEqual(options.models, models)
  assert.equal(options.defaultModelId, 'gpt-6.2-sol')
  assert.equal(options.simulatedExecution, true)

  const body = { text: '验证模型目录', providerId: 'codex' }
  assert.equal((await get(conversationPath, submit({ ...body, modelId: 'mock-fast' }, 'mock-model'))).status, 422)
  const { conversationId } = await decode<Submission>(await get(conversationPath, submit({
    ...body, modelId: 'gpt-6.2-sol',
  }, 'catalog-model')), 201)
  const detail = await waitForFinished(get, conversationPath + '/' + conversationId)
  assert.equal(detail.turns.at(-1)?.status, 'completed')
  assert.equal(detail.turns.at(-1)?.modelId, 'gpt-6.2-sol')
  assert.ok(detail.messages.some(message => message.role === 'assistant' && message.text.includes('本地模拟回复')))

  available = false
  const unavailable = await decode<HomeOptions>(await get(optionsPath))
  assert.equal(unavailable.models, undefined)
  assert.equal(unavailable.simulatedExecution, true)
  assert.equal((await get(conversationPath, submit({ ...body, modelId: 'gpt-6.2-sol' }, 'offline-model'))).status, 503)
})

test('lists backend models, validates supplied IDs, and runs each chat turn with its recorded model', async t => {
  const initialModels = [
    { id: 'mock-standard', name: '标准模拟模型' },
    { id: 'mock-fast', name: '快速模拟模型' },
  ]
  let models = [...initialModels]
  let discoveryFailed = false
  const applied: (string | undefined)[] = []
  const mock = new MockProvider({ delayMs: 0 })
  const get = await start(t, {
    provider: {
      async listModels() {
        if (discoveryFailed) throw new ProviderFailure('PROVIDER_UNAVAILABLE')
        return { models, defaultModelId: 'mock-standard' }
      },
      async run(input) {
        applied.push(input.modelId)
        await mock.run(input)
      },
      close: () => mock.close(),
    },
  })

  const optionsPath = api + '/home/options'
  const options = await decode<HomeOptions>(await get(optionsPath))
  assert.deepEqual(options.models, initialModels)
  assert.equal(options.defaultModelId, 'mock-standard')
  const create = (body: unknown, key: string) => get(api + '/conversations', submit(body, key))
  const firstMessage = { text: '开始整理模型测试记录', providerId: 'codex', modelId: 'mock-standard' }
  const invalid = await create({ ...firstMessage, modelId: 'unlisted-model' }, 'unlisted-model')
  assert.equal(invalid.status, 422)
  assert.equal((await invalid.json() as { error: { code: string } }).error.code, 'MODEL_UNAVAILABLE')
  const createKey = 'first-model-selection'
  const first = await decode<Submission>(await create(firstMessage, createKey), 201)
  const path = api + '/conversations/' + first.conversationId
  const firstResult = await waitForFinished(get, path)
  assert.equal(firstResult.conversation.modelId, 'mock-standard')
  assert.equal(firstResult.turns.at(-1)?.modelId, 'mock-standard')

  const followUp = (body: unknown, key: string) => get(path + '/turns', submit(body, key))
  await decode(await followUp({ text: '切换模型继续', modelId: 'mock-fast' }, 'change-model'), 202)
  const switched = await waitForFinished(get, path)
  assert.equal(switched.conversation.modelId, 'mock-fast')
  assert.equal(switched.turns.at(-1)?.modelId, 'mock-fast')
  assert.deepEqual(applied, ['mock-standard', 'mock-fast'])

  discoveryFailed = true
  assert.equal((await decode<HomeOptions>(await get(optionsPath))).models, undefined)
  const unavailable = await followUp({ text: '重新显式选择', modelId: 'mock-fast' }, 'explicit-during-outage')
  assert.equal(unavailable.status, 503)
  assert.equal((await unavailable.json() as { error: { code: string } }).error.code, 'MODEL_LIST_UNAVAILABLE')
  await decode(await followUp({ text: '沿用已经保存的模型' }, 'implicit-during-outage'), 202)
  assert.equal((await waitForFinished(get, path)).turns.at(-1)?.status, 'completed')
  assert.deepEqual(applied, ['mock-standard', 'mock-fast', 'mock-fast'])

  discoveryFailed = false
  models = initialModels.slice(0, 1)
  await decode(await followUp({ text: '当前绑定的模型已下线' }, 'removed-model'), 202)
  assert.equal((await waitForFinished(get, path)).turns.at(-1)?.errorCode, 'MODEL_UNAVAILABLE')
  assert.equal(applied.length, 3)

  models = []
  assert.deepEqual(await decode<Submission>(await create(firstMessage, createKey), 201), first)
})
