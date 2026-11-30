import assert from 'node:assert/strict'
import { once } from 'node:events'
import { get } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createServer } from '../http.js'

async function fixture(t, run) {
  const directory = await mkdtemp(join(tmpdir(), 'agent-test-'))
  async function start() {
    const server = createServer({
      directory,
      providers: { codex: { label: 'Codex App Server', available: true, run }, claude: { label: 'Claude Agent SDK', available: false } },
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => {
      server.close()
      server.closeAllConnections()
    })
    const url = 'http://127.0.0.1:' + server.address().port
    return Object.assign(
      (path, method = 'GET', data, headers) => fetch(url + path, {
        method, headers: { 'Content-Type': 'application/json', ...headers },
        body: data === undefined ? undefined : JSON.stringify(data),
      }),
      { url },
    )
  }
  t.after(() => rm(directory, { recursive: true, force: true }))
  return { request: await start(), start }
}

async function create(request) {
  const response = await request('/api/chats', 'POST', { provider: 'codex' })
  assert.equal(response.status, 201)
  return (await response.json()).id
}

test('streams a turn, persists history, and restores the provider session after restart', async t => {
  const turns = []
  const { request, start } = await fixture(t, async options => {
    turns.push(options)
    options.onDelta('一')
    options.onDelta('二')
    return { sessionId: 'provider-session' }
  })
  const providers = await (await request('/api/providers')).json()
  assert.deepEqual(providers.map(({ id, available }) => [id, available]), [['codex', true], ['claude', false]])
  const id = await create(request)
  const streamed = await request('/api/chats/' + id + '/turns', 'POST', { content: '第一个问题' })
  assert.match(streamed.headers.get('content-type'), /text\/event-stream/)
  const body = await streamed.text()
  assert.match(body, /"text":"一"/)
  assert.match(body, /"status":"completed"/)
  assert.doesNotMatch(body, /provider-session/)
  const restarted = await start()
  const detail = await (await restarted('/api/chats/' + id)).json()
  assert.equal(detail.title, '第一个问题')
  assert.deepEqual(detail.messages.map(message => message.content), ['第一个问题', '一二'])
  assert.equal((await (await restarted('/api/chats?q=' + encodeURIComponent('一二'))).json())[0].id, id)
  assert.deepEqual(await (await restarted('/api/chats?q=missing')).json(), [])
  await (await restarted('/api/chats/' + id + '/turns', 'POST', { content: '追问' })).text()
  assert.equal(turns[1].sessionId, 'provider-session')
  assert.deepEqual(turns[1].messages.map(message => message.content), ['第一个问题', '一二', '追问'])
  assert.equal((await restarted('/api/chats/' + id, 'PATCH', { title: '重命名' })).status, 200)
  assert.equal((await (await restarted('/api/chats')).json())[0].title, '重命名')
  assert.equal((await restarted('/api/chats/' + id, 'DELETE')).status, 204)
  assert.equal((await restarted('/api/chats/' + id)).status, 404)
})

test('validates UI boundary, provider readiness, content size, and origin', async t => {
  const { request } = await fixture(t, () => assert.fail('must not call provider'))
  assert.equal((await request('/api/chats', 'POST', { provider: 'constructor' })).status, 400)
  assert.equal((await request('/api/chats', 'POST', { provider: 'claude' })).status, 503)
  assert.equal((await request('/api/chats', 'POST', { provider: 'codex' }, { Origin: 'https://foreign.example' })).status, 403)
  const hostStatus = await new Promise((resolve, reject) => {
    get(request.url + '/api/chats', { headers: { Host: 'foreign.example' } }, response => {
      response.resume()
      resolve(response.statusCode)
    }).on('error', reject)
  })
  assert.equal(hostStatus, 403)
  assert.equal((await request('/api/chats', 'POST', { provider: 'codex' }, { 'Content-Type': 'text/plain' })).status, 415)
  const id = await create(request)
  assert.equal((await request('/api/chats/' + id + '/turns', 'POST', { content: '  ' })).status, 400)
  assert.equal((await request('/api/chats/' + id + '/turns', 'POST', { content: 'x'.repeat(70_000) })).status, 413)
})

test('blocks overlapping turns and persists stopped output without replaying it', async t => {
  let attempts = 0
  const { request } = await fixture(t, async ({ onDelta, signal, messages }) => {
    if (attempts++ > 0) {
      assert.deepEqual(messages.map(message => message.content), ['继续'])
      onDelta('好了')
      return {}
    }
    onDelta('部分回复')
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
    return {}
  })
  const id = await create(request)
  const base = '/api/chats/' + id
  const stream = await request(base + '/turns', 'POST', { content: '先问' })
  const active = await (await request(base)).json()
  const turnId = active.messages.at(-1).id
  assert.equal((await request(base + '/turns', 'POST', { content: '重复' })).status, 409)
  assert.equal((await request(base, 'DELETE')).status, 409)
  assert.deepEqual(await (await request(base + '/stop', 'POST', { turnId: 'old' })).json(), { accepted: false })
  assert.deepEqual(await (await request(base + '/stop', 'POST', { turnId })).json(), { accepted: true })
  assert.match(await stream.text(), /"status":"stopped"/)
  const detail = await (await request(base)).json()
  assert.equal(detail.messages[1].content, '部分回复')
  assert.equal(detail.messages[1].status, 'stopped')
  assert.match(await (await request(base + '/turns', 'POST', { content: '继续' })).text(), /"status":"completed"/)
})

test('provider error is persisted and clients receive a generic message', async t => {
  const { request } = await fixture(t, async () => { throw new Error('secret diagnostic') })
  const id = await create(request)
  const base = '/api/chats/' + id
  const response = await request(base + '/turns', 'POST', { content: '问题' })
  const body = await response.text()
  assert.match(body, /"status":"failed"/)
  assert.doesNotMatch(body, /secret diagnostic/)
  assert.equal((await (await request(base)).json()).messages[1].status, 'failed')
})

test('closing a streaming client aborts the upstream turn and preserves partial output', async t => {
  let notifyAborted
  const aborted = new Promise(resolve => { notifyAborted = resolve })
  const { request } = await fixture(t, async ({ onDelta, signal }) => {
    onDelta('已收到的回复')
    await once(signal, 'abort')
    notifyAborted(signal.reason)
    return {}
  })
  const id = await create(request)
  const base = request.url + '/api/chats/' + id
  const controller = new AbortController()
  const response = await fetch(base + '/turns', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: '问题' }),
    signal: controller.signal,
  })
  await response.body.getReader().read()
  controller.abort()
  assert.equal(await aborted, 'disconnect')
  const detail = await (await fetch(base)).json()
  assert.equal(detail.messages.at(-1).status, 'stopped')
  assert.equal(detail.messages.at(-1).content, '已收到的回复')
})
