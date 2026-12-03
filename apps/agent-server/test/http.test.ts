import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'vitest'
import { setTimeout as delay } from 'node:timers/promises'
import type { Attachment, Conversation, ConversationDetail, HomeOptions, Submission, Turn } from '@agent-server/protocol'
import { MockProvider } from '../src/adapters/providers/index.js'
import { createAttachmentService } from '../src/adapters/attachments/text-files.js'
import { ProviderFailure, type ProviderInput, type ProviderReconcileInput, type TurnProvider } from '../src/modules/turns/ports/turn-provider.js'
import { openStore } from '../src/adapters/persistence/index.js'
import { createAgentServer } from '../src/server.js'
import { createExpertCapabilityCatalog, type ExpertCapabilityCatalog } from '../src/modules/experts/application/capabilities.js'

const actor = {
  workspaceId: '33b5b680-362e-44f4-ae5c-99d2a0128f14',
  userId: 'fd33df88-c4f3-4343-9e27-c814e258935a',
}
const project = { id: 'a7c31f7b-73ab-4ae6-94e6-0b23c70fd024', name: '开发项目' }
const api = '/api/v1'

async function start(t: TestContext, options: { provider?: TurnProvider, attachments?: boolean, dataDir?: string, expertCapabilities?: ExpertCapabilityCatalog } = {}) {
  const store = await openStore({ dataDir: options.dataDir })
  await store.ensureLocalActor(actor, [project])
  const webRoot = await mkdtemp(join(tmpdir(), 'agent-web-'))
  await writeFile(join(webRoot, 'index.html'), '<main>Agent Server</main>')
  const attachments = options.attachments ? createAttachmentService({ root: join(webRoot, 'attachments') }) : undefined
  const app = createAgentServer({ store, provider: options.provider ?? new MockProvider({ delayMs: 35 }), expertCapabilities: options.expertCapabilities, attachments, identity: () => actor, webRoot, pollMs: 20 })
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
  assert.equal(catalog.length, 3)
  assert.ok(catalog.every(expert => expert.builtin))
  assert.deepEqual(await decode(await get(api + '/experts/capabilities')), { skills: [], plugins: [] })
  const fields = { name: '质量工单专家', code: 'quality-ticket', category: '质量安全', instruction: '先收集批次。' }
  const request = submit(fields, 'create-expert')
  const { id } = await decode<{ id: string }>(await get(api + '/experts', request), 201)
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
  assert.deepEqual((await waitForFinished(get, path)).turns.at(-1)?.expert, { id, name: fields.name, version: 1 })
  await decode(await patch({ instruction: '同时核对异常时间。' }))
  const builtinId = catalog[0]!.id
  const next = (body: unknown, key: string) => get(path + '/turns', submit(body, key))
  await decode(await next({ text: '临时请另一位专家', expertOverrideId: builtinId }, 'override-expert'), 202)
  assert.equal((await waitForFinished(get, path)).turns.at(-1)?.expert?.id, builtinId)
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
  await decode(await next({ text: '请使用有效专家', expertOverrideId: builtinId }, 'replacement-expert'), 202)
  assert.equal((await waitForFinished(get, path)).turns.at(-1)?.expert?.id, builtinId)

  const unassigned = await decode<Submission>(await get(api + '/conversations', submit({
    text: '从无专家开始', providerId: 'codex',
  }, 'unassigned-expert')), 201)
  const unassignedPath = api + '/conversations/' + unassigned.conversationId
  await waitForFinished(get, unassignedPath)
  await decode(await get(unassignedPath + '/turns', submit({ text: '临时专家', expertOverrideId: builtinId }, 'temporary-expert')), 202)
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
  const [expert] = await decode<ExpertPinState[]>(await get(path))
  assert.ok(expert)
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
  type Folder = { id: string; name: string; canManage: boolean }
  type ExpertLocation = { id: string; category: string; folderId: string | null }
  const defaults = await decode<Folder[]>(await get(path + '/folders'))
  assert.deepEqual(defaults.map(({ name }) => name).sort(), ['研发协作', '质量安全'].sort())
  assert.equal((await get(path + '/folders', submit({ name: '  ' }, 'invalid-folder'))).status, 400)
  const folder = await decode<Folder>(await get(path + '/folders', submit({ name: '质检专家' }, 'create-folder')), 201)
  assert.equal(folder.canManage, true)
  const expert = await decode<ExpertLocation>(await get(path, submit({
    name: '质量工单专家', code: 'folder-ticket', category: '质量安全', instruction: '先收集批次。', folderId: folder.id,
  }, 'create-in-folder')), 201)
  assert.equal(expert.folderId, folder.id)
  assert.equal(expert.category, folder.name)

  const patch = (body: unknown) => ({ ...submit(body, 'update'), method: 'PATCH' })
  const renamed = await decode<Folder>(await get(path + '/folders/' + folder.id, patch({ name: '每日使用' })))
  assert.equal(renamed.name, '每日使用')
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
