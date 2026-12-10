import { spawn } from 'node:child_process'
import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { authConfig, codexRuntimeConfig } from '../src/auth-config.js'
import { ContainerCodexProvider, dockerCommand } from '../src/adapters/providers/codex/container.js'
import type { SpawnCodex } from '../src/adapters/providers/codex/connection.js'

const managed = { AGENT_AUTH_MODE: 'managed', AGENT_PUBLIC_ORIGIN: 'https://agent.example' }
const image = 'registry.example/agent/codex@sha256:' + 'a'.repeat(64)
const config = { image, network: 'models-only', gatewayUrl: 'https://gateway.example/v1', gatewayToken: 'fixture-gateway-token', model: 'team-model' }
const env = {
  ...managed, AGENT_CODEX_CONTAINER_IMAGE: image, AGENT_CODEX_CONTAINER_NETWORK: config.network,
  AGENT_CODEX_GATEWAY_URL: config.gatewayUrl, AGENT_CODEX_GATEWAY_TOKEN: config.gatewayToken, AGENT_CODEX_MODEL: config.model,
}
const workspaceId = '76655413-8e84-42e2-8d82-2e32f340bd6c'
const userId = 'f79ea7ec-d39c-4575-9f5e-f5f34cd0dec1'
const projectId = '10001'
const conversationId = '63e78979-8e88-4f5a-8ea4-eb90e38de871'
const chat = { scope: { workspaceId, userId, username: 'zhang.san', projectId, projectName: '报告, 归档' }, conversationId }
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { while (cleanups.length) await cleanups.pop()!() })

test('managed uses the configured real gateway for all authorized users and fails closed without runtime settings', () => {
  expect(codexRuntimeConfig(authConfig(env), env)).toEqual({ mode: 'codex', container: config })
  expect(() => codexRuntimeConfig(authConfig(managed), managed)).toThrow()
  expect(() => codexRuntimeConfig(authConfig(managed), { ...managed, AGENT_PROVIDER: 'mock' })).toThrow()
  const localMock = { ...managed, AGENT_PUBLIC_ORIGIN: 'http://localhost:5173', AGENT_ALLOW_LOOPBACK_HTTP: '1', AGENT_PROVIDER: 'mock' }
  expect(codexRuntimeConfig(authConfig(localMock), localMock)).toEqual({ mode: 'mock' })
  expect(codexRuntimeConfig(authConfig({}), {})).toEqual({ mode: 'codex' })
})

test.each([
  { AGENT_CODEX_CONTAINER_IMAGE: 'codex:latest' },
  { AGENT_CODEX_CONTAINER_NETWORK: 'host' },
  { AGENT_CODEX_GATEWAY_URL: 'http://gateway.example/v1' },
  { AGENT_CODEX_GATEWAY_URL: 'https://user:password@gateway.example/v1' },
  { AGENT_CODEX_GATEWAY_TOKEN: '' },
  { AGENT_LOCAL_CODEX_USER_ID: userId },
])('rejects ambiguous or incomplete managed configuration (%#)', (change) => {
  expect(() => codexRuntimeConfig(authConfig(env), { ...env, ...change })).toThrow()
})

test('docker mounts exactly the requested workspace and private Codex state; only the gateway credential is forwarded', () => {
  const run = dockerCommand(config, '/data/project', '/state/project', ['app-server'], { uid: 1000, gid: 1000 }, chat)
  expect(run.args.filter(value => value.startsWith('type=bind,'))).toEqual([
    'type=bind,src=/data/project,dst=/workspace,readonly,bind-recursive=disabled', 'type=bind,src=/state/project,dst=/codex-state,bind-recursive=disabled',
  ])
  for (const flag of ['--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--user=1000:1000', '--network=models-only', image, 'app-server']) {
    expect(run.args).toContain(flag)
  }
  expect(run.args.join(' ')).not.toContain(config.gatewayToken)
  expect(Object.keys(run.env).sort()).toEqual(['AGENT_CODEX_GATEWAY_TOKEN', 'PATH'])
  expect(run.env.AGENT_CODEX_GATEWAY_TOKEN).toBe(config.gatewayToken)
  const comma = dockerCommand(config, '/data/with,comma', '/state/with,comma', [], { uid: 1000, gid: 1000 }, chat)
  expect(comma.args.filter(value => value.startsWith('type=bind,'))).toEqual([
    'type=bind,"src=/data/with,comma",dst=/workspace,readonly,bind-recursive=disabled',
    'type=bind,"src=/state/with,comma",dst=/codex-state,bind-recursive=disabled',
  ])
  expect(() => new ContainerCodexProvider('/data', config, { identity: { uid: 0, gid: 0 } })).toThrow()
  expect(run.args.slice(0, 2)).toEqual(['--host=unix:///var/run/docker.sock', 'run'])
  expect(run.args).toContain('--entrypoint=/usr/bin/timeout')
  expect(run.args.slice(run.args.indexOf(image) + 1, run.args.indexOf('app-server'))).toEqual(['--kill-after=10s', '10m', 'codex'])
  expect(run.args).toContain('features.shell_snapshot=false')
  expect(run.args).toContain('features.skip_host_skill_discovery=true')
  expect(run.args).toContain('model_provider="agent_gateway"')
  expect(run.args).toContain('model_providers.agent_gateway.base_url="https://gateway.example/v1"')
})

test('two owners of identically named private projects use separate containers and conversation state', async () => {
  const root = await mkdtemp(join(tmpdir(), 'managed-scope-'))
  cleanups.push(() => rm(root, { force: true, recursive: true }))
  const work = join(root, 'work')
  await mkdir(work, { mode: 0o700 })
  const launched: string[][] = []
  const reserved = new Set<string>()
  const fakeCodex = `
    const readline = require('node:readline').createInterface({input:process.stdin});
    readline.on('line', line => {
      const {id, method, params} = JSON.parse(line);
      if (!id) return;
      const thread = {id: params.threadId || 'thread', cwd:'/workspace', status:{type:'idle'}};
      const results = {initialize:{}, 'config/read':{config:{}}, 'thread/read':{thread}, 'thread/start':{thread},
        'thread/resume':{thread}, 'thread/turns/list':{data:[{id:'turn',status:['failed','interrupted'].includes(params.threadId) ? params.threadId : 'completed',items:[{type:'agentMessage',text:'previous reply'}]}]}, 'turn/start':{turn:{id:'turn',status:'completed',items:[]}}};
      process.stdout.write(JSON.stringify({id,result:results[method]})+'\\n');
    });
  `
  const start: SpawnCodex = (cmd, args, opts) => {
    expect(cmd).toBe('docker')
    expect(opts.cwd).toBe(work)
    const name = args.find(arg => arg.startsWith('--name='))
    if (name && reserved.has(name)) throw new Error('Container name already in use')
    launched.push(args)
    if (name) reserved.add(name)
    const cli = spawn(process.execPath, ['-e', fakeCodex], opts)
    // docker run --rm waits for engine removal on normal EOF. A killed CLI can leave the old name reserved.
    cli.once('exit', code => { if (name && code === 0) reserved.delete(name) })
    return cli
  }
  const namedRoot = join(root, 'named')
  const provider = new ContainerCodexProvider(work, config, { start, namedWorkspaceRoot: namedRoot, identity: { uid: 1000, gid: 1000 } })
  cleanups.push(() => provider.close())
  expect(await provider.listModels()).toEqual({ models: [{ id: config.model, name: config.model }], defaultModelId: config.model })
  const first = { ...chat.scope, userDisplayName: '张三' }
  const next = {
    ...first, userId: '4514ad72-bce1-47fb-ada6-ce9c961c63fa', username: 'li.si', userDisplayName: '李四',
    projectId: '10002',
  }
  const invoke = (scope: typeof first, threadId: string | null, chat = conversationId) => provider.run({
    scope, threadId, conversationId: chat, text: 'message', instruction: null, clientUserMessageId: 'attempt',
    signal: new AbortController().signal, beforeDispatch: vi.fn(), bindThread: vi.fn(), bindTurn: vi.fn(), replace: vi.fn(), delta: vi.fn(),
  })
  await Promise.all([invoke(first, null), invoke(next, null)])
  const scopePath = join(workspaceId, first.username, first.projectId)
  const workPath = await realpath(work)
  expect(await realpath(join(namedRoot, '张三', '张三', first.projectName))).toBe(join(workPath, scopePath))
  expect(await realpath(join(namedRoot, '李四', '李四', next.projectName)))
    .toBe(join(workPath, workspaceId, next.username, next.projectId))
  await invoke(first, 'thread')
  await invoke(first, null, 'db1bf048-fba4-4bce-8dce-eb6acf789ab8')
  const replace = vi.fn()
  await provider.reconcile({ scope: first, conversationId, threadId: 'thread', providerTurnId: 'turn',
    clientUserMessageId: 'attempt', bindTurn: vi.fn(), replace })
  expect(replace).toHaveBeenCalledWith('previous reply')
  expect(launched).toHaveLength(5)
  const mounts = launched.map(args => args.filter(arg => arg.startsWith('type=bind,')))
  expect(mounts[0]).not.toEqual(mounts[1])
  expect(mounts.slice(0, 2)).toContainEqual(mounts[2])
  expect(mounts[3]![0]).toEqual(mounts[2]![0])
  expect(mounts[3]![1]).not.toEqual(mounts[2]![1])
  expect(mounts[4]).toEqual(mounts[2])
  expect(mounts[2]).toEqual([
    `type=bind,src=${join(workPath, scopePath)},dst=/workspace,readonly,bind-recursive=disabled`,
    `type=bind,src=${join(workPath + '.codex-state', scopePath, 'conversations', conversationId)},dst=/codex-state,bind-recursive=disabled`,
  ])
  for (const mount of mounts) {
    expect(mount).toHaveLength(2)
    expect(mount[0]).toContain(work)
    expect(mount[1]).toContain(work + '.codex-state')
  }
  const names = launched.map(args => args.find(arg => arg.startsWith('--name='))!)
  expect(names[0]).toMatch(/^--name=agent-codex-[0-9a-f]+$/)
  expect(names[0]).not.toEqual(names[1])
  expect(names[2]).not.toEqual(names[3])
  expect(names[2]).toEqual(names[4])
  // Simulate a disconnected client whose engine-side container is still alive.
  reserved.add(names[2]!)
  await expect(invoke(first, 'thread')).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' })
  const recovering = { scope: first, conversationId, threadId: 'thread', providerTurnId: 'turn', clientUserMessageId: 'attempt',
    bindTurn: vi.fn(), replace: vi.fn() }
  await expect(provider.reconcile(recovering)).rejects.toMatchObject({ code: 'PROVIDER_OUTCOME_UNKNOWN', outcome: 'unknown' })
  await expect(provider.reconcile({ ...recovering, conversationId: 'invalid' })).rejects.toMatchObject({ code: 'PROVIDER_OUTCOME_UNKNOWN', outcome: 'unknown' })
  expect(launched).toHaveLength(5)
  reserved.clear()
  for (const [threadId, code] of [['failed', 'PROVIDER_TURN_FAILED'], ['interrupted', 'TURN_STOPPED']] as const) {
    await expect(provider.reconcile({ ...recovering, threadId })).rejects.toMatchObject({ code, outcome: 'known' })
  }
  await provider.close()
  await expect(provider.reconcile(recovering)).rejects.toMatchObject({ code: 'PROVIDER_OUTCOME_UNKNOWN', outcome: 'unknown' })
  await expect(invoke(first, null)).rejects.toThrow()
})
