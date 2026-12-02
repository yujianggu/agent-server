import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'vitest'
import { setTimeout as delay } from 'node:timers/promises'
import type { Attachment, Conversation, ConversationDetail, HomeOptions, Submission, Turn } from '@agent-server/protocol'
import { MockProvider } from '../src/adapters/providers/index.js'
import { createAttachmentService } from '../src/adapters/attachments/text-files.js'
import type { ProviderInput, ProviderReconcileInput, TurnProvider } from '../src/modules/turns/ports/turn-provider.js'
import { openStore } from '../src/adapters/persistence/index.js'
import { createAgentServer } from '../src/server.js'

const actor = {
  workspaceId: '33b5b680-362e-44f4-ae5c-99d2a0128f14',
  userId: 'fd33df88-c4f3-4343-9e27-c814e258935a',
}
const project = { id: 'a7c31f7b-73ab-4ae6-94e6-0b23c70fd024', name: '开发项目' }
const api = '/api/v1'

async function start(t: TestContext, options: { provider?: TurnProvider, attachments?: boolean, dataDir?: string } = {}) {
  const store = await openStore({ dataDir: options.dataDir })
  await store.ensureLocalActor(actor, [project])
  const webRoot = await mkdtemp(join(tmpdir(), 'agent-web-'))
  await writeFile(join(webRoot, 'index.html'), '<main>Agent Server</main>')
  const attachments = options.attachments ? createAttachmentService({ root: join(webRoot, 'attachments') }) : undefined
  const app = createAgentServer({ store, provider: options.provider ?? new MockProvider({ delayMs: 35 }), attachments, identity: () => actor, webRoot, pollMs: 20 })
  const origin = await app.start(0)
  t.onTestFinished(async () => {
    try { await app.close() } finally {
      await rm(webRoot, { recursive: true, force: true })
      if (options.dataDir) await rm(options.dataDir, { recursive: true, force: true })
    }
  })
  return Object.assign((path: string, init?: RequestInit) => fetch(origin + path, init), { webRoot })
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

async function waitForFinished(get: Awaited<ReturnType<typeof start>>, path: string) {
  for (let i = 0; i < 80; i++) {
    const detail = await decode<ConversationDetail>(await get(path))
    if (!detail.activeTurn) return detail
    await delay(25)
  }
  throw new Error('Execution did not finish')
}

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
  const web = await get(`/c/${conversationId}`)
  assert.equal(web.status, 200)
  assert.match(await web.text(), /Agent Server/)
  for (const path of ['/library', `/library/spaces/${project.id}`, `/library/sources/${project.id}`, `/library/items/${project.id}`]) {
    assert.equal((await get(path)).status, 200)
  }
  assert.equal((await get('/library/spaces/invalid')).status, 404)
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
  const options = await decode<HomeOptions>(await get(`${api}/home/options`))
  assert.equal(options.capabilities.files, true)
  const expert = options.experts.find(({ name }) => name === '架构设计')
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

test('recovers an already dispatched turn by reading the stored provider mapping without sending again', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'agent-worker-'))
  const previous = await openStore({ dataDir })
  const submission = await (async () => {
    try {
      await previous.ensureLocalActor(actor)
      const submitted = await previous.submit(actor, 'recover-previous', { text: '需要恢复的历史回合', providerId: 'codex' })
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
  const observed: Pick<ProviderReconcileInput, 'threadId' | 'providerTurnId' | 'clientUserMessageId'>[] = []
  const get = await start(t, {
    dataDir,
    provider: {
      async run() { sent++ },
      async reconcile(input) {
        observed.push({ threadId: input.threadId, providerTurnId: input.providerTurnId, clientUserMessageId: input.clientUserMessageId })
        await input.replace('恢复到的回复')
      },
    },
  })
  const detail = await waitForFinished(get, `${api}/conversations/${submission.conversationId}`)
  assert.deepEqual(observed, [{ threadId: 'stored-thread-id', providerTurnId: 'stored-turn-id', clientUserMessageId: submission.turnId }])
  assert.equal(sent, 0)
  assert.equal(detail.messages.at(-1)?.text, '恢复到的回复')
  assert.equal(detail.turns.at(-1)?.status, 'completed')
})
