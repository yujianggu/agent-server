import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PassThrough } from 'node:stream'
import { EventEmitter } from 'node:events'
import { codexAdapter } from '../adapters/codex.js'
import { claudeAdapter } from '../adapters/claude.js'
import { deepseekAdapter } from '../adapters/deepseek.js'

function turn(overrides = {}) {
  return {
    cwd: '/tmp',
    prompt: '第二个问题',
    messages: [
      { role: 'user', content: '第一个问题' },
      { role: 'assistant', content: '回答' },
      { role: 'user', content: '第二个问题' },
    ],
    signal: new AbortController().signal,
    onDelta() {},
    ...overrides,
  }
}

function codexProcess({ status = 'completed', stall = false, config = {}, onRequest = () => {} } = {}) {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    kill() {
      this.stdout.end()
      this.emit('close', 0)
    },
  })
  const send = data => child.stdout.write(JSON.stringify(data) + '\n')
  child.stdin.on('data', line => {
    const { id, method, params, error } = JSON.parse(line)
    onRequest(method, params, error)
    if (method === 'initialize') send({ id, result: {} })
    if (method === 'config/read') send({ id, result: { config } })
    if (method === 'thread/resume' || method === 'thread/start') {
      send({ id, result: { thread: { id: 'thread-1' } } })
    }
    if (method === 'turn/start') {
      send({ id: 99, method: 'item/commandExecution/requestApproval', params: {} })
      for (const [turnId, delta] of [['other', 'ignore'], ['turn-1', '你好']]) {
        send({ method: 'item/agentMessage/delta', params: { threadId: 'thread-1', turnId, itemId: 'item-1', delta } })
      }
      send({ id, result: { turn: { id: 'turn-1' } } })
      if (!stall) {
        send({ method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: 'turn-1', status } } })
      }
    }
    if (method === 'turn/interrupt') {
      send({ id, result: {} })
      send({ method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'interrupted' } } })
    }
  })
  return child
}

test('Codex negotiates JSONL, isolates turn events and denies unsupported requests', async () => {
  const requests = []
  const errors = []
  const spawn = () => codexProcess({ onRequest(method, params, error) {
    if (method) requests.push({ method, params })
    if (error) errors.push(error)
  } })
  const chunks = []
  const result = await codexAdapter({ spawn }).run(turn({ sessionId: 'thread-1', onDelta: text => chunks.push(text) }))
  assert.equal(result.sessionId, 'thread-1')
  assert.deepEqual(chunks, ['你好'])
  assert.deepEqual(requests.map(request => request.method), ['initialize', 'initialized', 'config/read', 'thread/resume', 'turn/start'])
  assert.equal(requests[3].params.sandbox, 'read-only')
  assert.equal(requests[3].params.approvalPolicy, 'never')
  assert.equal(requests[4].params.input[0].text, '第二个问题')
  assert.equal(errors.length, 1)
})

test('Codex never starts a thread with configured MCP servers enabled', async () => {
  const methods = []
  const adapter = codexAdapter({ spawn: () => codexProcess({
    config: { mcp_servers: { example: { enabled: true } } },
    onRequest: method => methods.push(method),
  }) })
  await assert.rejects(adapter.run(turn()), /MCP/)
  assert.deepEqual(methods, ['initialize', 'initialized', 'config/read'])
})

test('Codex creates and interrupts a turn, and reports upstream failure', async () => {
  const controller = new AbortController()
  const requests = []
  const adapter = codexAdapter({ spawn: () => codexProcess({ stall: true, onRequest: method => requests.push(method) }) })
  const result = await adapter.run(turn({ signal: controller.signal, onDelta: () => controller.abort() }))
  assert.equal(result.status, 'stopped')
  assert(requests.includes('thread/start'))
  assert(requests.includes('turn/interrupt'))
  await assert.rejects(codexAdapter({ spawn: () => codexProcess({ status: 'failed' }) }).run(turn()), /Codex/)
})

test('Claude resumes an SDK session and emits streamed text once', async () => {
  const query = async function* ({ prompt, options }) {
    assert.equal(prompt, '第二个问题')
    assert.equal(options.resume, 'session-1')
    assert.deepEqual(options.tools, [])
    assert.equal(options.strictMcpConfig, true)
    assert.equal(options.verbatimPrompts, true)
    yield { type: 'system', subtype: 'init', session_id: 'session-1' }
    yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '你好' } } }
    yield { type: 'assistant', message: { content: [{ type: 'text', text: '你好' }] } }
    yield { type: 'result', subtype: 'success', session_id: 'session-1', result: '你好' }
  }
  const chunks = []
  const adapter = claudeAdapter({ apiKey: 'fixture', query })
  assert.deepEqual(await adapter.run(turn({ sessionId: 'session-1', onDelta: text => chunks.push(text) })), { sessionId: 'session-1' })
  assert.deepEqual(chunks, ['你好'])
})

test('Claude falls back to final text and rejects a failed or incomplete result', async () => {
  const chunks = []
  const query = async function* () {
    yield { type: 'result', subtype: 'success', session_id: 'new-session', result: '完成' }
  }
  await claudeAdapter({ query }).run(turn({ onDelta: text => chunks.push(text) }))
  assert.deepEqual(chunks, ['完成'])
  for (const events of [[], [{ type: 'result', subtype: 'error_during_execution' }]]) {
    const query = async function* () { yield* events }
    await assert.rejects(claudeAdapter({ query }).run(turn()), /Claude/)
  }
})

test('DeepSeek streams across UTF-8 and SSE boundaries and replays chat history', async () => {
  const data = Buffer.from(': keep-alive\r\n\r\ndata: {"choices":[{"delta":{"content":"你好"}}]}\r\n\r\ndata: [DONE]\n\n')
  const fetch = async (url, options) => {
    assert.equal(url, 'https://api.deepseek.com/chat/completions')
    assert.equal(options.headers.Authorization, 'Bearer fixture')
    const body = JSON.parse(options.body)
    assert.equal(body.model, 'deepseek-flash')
    assert.deepEqual(body.messages, turn().messages)
    return new Response(new ReadableStream({
      start(controller) {
        for (const byte of data) controller.enqueue(Uint8Array.of(byte))
        controller.close()
      },
    }))
  }
  const chunks = []
  await deepseekAdapter({ apiKey: 'fixture', fetch }).run(turn({ onDelta: text => chunks.push(text) }))
  assert.deepEqual(chunks, ['你好'])
})

test('DeepSeek distinguishes HTTP errors, provider errors and a cut-off stream', async () => {
  for (const response of [
    new Response('secret diagnostic', { status: 429 }),
    new Response('data: {"error":{"message":"secret diagnostic"}}\n\n'),
    new Response('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n'),
  ]) {
    await assert.rejects(
      deepseekAdapter({ fetch: async () => response }).run(turn()),
      error => error.message.includes('DeepSeek') && !error.message.includes('secret diagnostic'),
    )
  }
})
