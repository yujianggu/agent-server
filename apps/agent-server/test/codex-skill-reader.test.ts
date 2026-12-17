import { EventEmitter, once, on } from 'node:events'
import { mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, expect, it } from 'vitest'
import { CodexConnection } from '../src/adapters/providers/codex/connection.js'
import { isSkillLoadCurrent, prepareSkillLoad } from '../src/adapters/providers/codex/skill-loader.js'
import { bindSkillReader, skillReaderTool } from '../src/adapters/providers/codex/skill-reader.js'

const roots: string[] = []
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }) })

async function setup(content: string | Buffer = 'project instructions') {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'reader-')))
  roots.push(root)
  const path = join(root, 'SKILL.md')
  await writeFile(path, content)
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const child = Object.assign(new EventEmitter(), { stdin, stdout, kill() {} })
  const connection = new CodexConnection(child as unknown as ConstructorParameters<typeof CodexConnection>[0], 500)
  const controller = new AbortController()
  const send = (data: object) => stdout.write(JSON.stringify(data) + '\n')
  const targets = new Map([['example', root]])
  const pending = prepareSkillLoad(connection, root, targets, true, root)
  const request = JSON.parse(stdin.read().toString())
  send({ id: request.id, result: { data: [{ cwd: root, errors: [],
    skills: [{ name: 'Example', path, enabled: true, scope: 'repo' }] }] } })
  const loaded = await pending
  const bind = () => bindSkillReader(connection, 'thread', 'turn', loaded, controller.signal)
  const call = async (overrides = {}) => {
    const response = once(stdin, 'data')
    send({ id: '123', method: 'item/tool/call', params: {
      threadId: 'thread', turnId: 'turn', callId: 'call', namespace: null, tool: 'read_project_skill',
      arguments: { name: 'Example' }, ...overrides,
    } })
    const [line] = await response
    return JSON.parse(line.toString())
  }
  return { root, path, connection, bind, send, call, controller, stdin, targets }
}

it('accepts a request immediately following turn/start and invalidates cached skills on global change', async () => {
  const { connection, send, bind, call, stdin } = await setup()
  expect(skillReaderTool).toMatchObject({ name: 'read_project_skill', inputSchema: { additionalProperties: false } })
  expect(connection.skillRevision).toBe(0)
  send({ method: 'skills/changed' })
  expect(connection.skillRevision).toBe(1)
  const ready = connection.request('turn/start', {}).then(bind)
  expect(JSON.parse(stdin.read().toString())).toMatchObject({ method: 'turn/start', id: 2 })
  send({ id: 2, result: { turn: { id: 'turn' } } })
  expect(await call()).toEqual({ id: '123', result: {
    success: true, contentItems: [{ type: 'inputText', text: 'project instructions' }],
  } })
  const release = await ready
  release()
  expect((await call()).result?.success).not.toBe(true)
})

it('refuses other threads, turns, namespaces, tools, unbound names, path parameters and cancelled turns', async () => {
  const { bind, call, controller } = await setup()
  const release = bind()
  for (const params of [
    { threadId: 'other' }, { turnId: 'other' }, { namespace: 'other' }, { tool: 'other' },
    { arguments: { name: '../secret' } }, { arguments: { name: 'Example', path: '/etc/passwd' } },
    { arguments: null },
  ]) {
    const result = await call(params)
    expect(result.result?.success).not.toBe(true)
    expect(JSON.stringify(result)).not.toContain('project instructions')
  }
  controller.abort()
  expect((await call()).result?.success).not.toBe(true)
  release()
})

it('serves parallel authorized requests and rejects duplicate thread bindings', async () => {
  const { connection, bind, send, stdin } = await setup()
  const release = bind()
  expect(() => bind()).toThrow()
  const responses = on(stdin, 'data')
  const params = { threadId: 'thread', turnId: 'turn', tool: 'read_project_skill', arguments: { name: 'Example' } }
  for (const id of [1, 2]) send({ id, method: 'item/tool/call', params: { ...params, callId: String(id) } })
  const results = await Promise.all([responses.next(), responses.next()])
  for (const { value } of results) expect(JSON.parse(value[0].toString()).result.success).toBe(true)
  await responses.return?.()
  release()
  const unbind = connection.bindTool('thread', async () => { throw new Error('no disclosure') })
  release()
  const rejected = once(stdin, 'data')
  send({ id: 3, method: 'item/tool/call', params })
  expect(JSON.parse((await rejected)[0].toString()).result.success).toBe(false)
  unbind()
})

it('invalidates discovery when an authorized regular file is changed in place', async () => {
  const { root, path, bind, call, connection, targets } = await setup()
  const release = bind()
  expect(isSkillLoadCurrent(connection, root, targets)).toBe(true)
  await writeFile(path, 'private instructions')
  const response = await call()
  expect(response.result.success).toBe(false)
  expect(JSON.stringify(response)).not.toContain('private instructions')
  expect(isSkillLoadCurrent(connection, root, targets)).toBe(false)
  release()
})

it('does not return non-text content', async () => {
  for (const content of [Buffer.from([255]), Buffer.from('a\0b')]) {
    const { bind, call } = await setup(content)
    const release = bind()
    expect((await call()).result.success).toBe(false)
    release()
  }
})

it('does not return oversized or redirected files or expose filesystem details', async () => {
  const { root, path, bind, call } = await setup()
  const release = bind()
  await writeFile(path, Buffer.alloc(1024 * 1024 + 1, 'X'))
  expect((await call()).result.success).toBe(false)
  await rm(path)
  await writeFile(join(root, 'hidden'), 'private')
  await symlink(join(root, 'hidden'), path)
  const response = await call()
  expect(response.result.success).toBe(false)
  expect(JSON.stringify(response)).not.toContain(root)
  expect(JSON.stringify(response)).not.toContain('private')
  release()
})
