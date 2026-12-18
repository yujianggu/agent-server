import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { lstat, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { expect, test, vi, type TestContext } from 'vitest'
import { CodexProvider } from '../src/adapters/providers/codex/adapter.js'
import { prepareWorkingDirectory } from '../src/adapters/providers/codex/working-directory.js'
import { compareSkills, type SkillReference } from '../src/modules/managed-skills/skill-change-plan.js'
import type { ProjectSkillContext } from '../src/modules/managed-skills/skill-change-resolver.js'

import { openDatabase } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { withAuditUser } from '../src/audit-actor.js'
import { createManagedSkills } from '../src/modules/managed-skills/runtime.js'
import { sourceHash } from '../src/modules/managed-skills/skill-source-digest.js'
import { markSkillChange, markSystemSkillChange } from '../src/modules/managed-skills/resource-changes.js'
import { createRunner } from '../src/modules/turns/application/runner.js'
import { fixtureGitPath, insertOfficialMarketSources } from './official-market-fixture.js'
import { seedAdminSkillInstallations } from './admin-skill-installations-fixture.js'

const name = 'scope-probe'
const toolName = 'read_project_skill'
const scope = { userId: randomUUID(), username: 'alice', userDisplayName: '用户甲', projectId: '7', projectName: '测试项目' }
const body = (version: number) => 'BODY_MARKER_' + version + '_END'
const callId = (index: number) => 'call_project_skill_' + index

type Request = {
  input: { type: string; call_id?: string; output?: unknown }[]
  tools: { name?: string }[]
}

function respond(response: ServerResponse, index: number, requestTool: boolean) {
  const id = 'resp_' + index
  const item = requestTool
    ? { type: 'function_call', name: toolName, call_id: callId(index), arguments: JSON.stringify({ name }), id: 'fc_' + index }
    : { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'done' }], id: 'msg_' + index }
  response.writeHead(200, { 'content-type': 'text/event-stream' })
  const send = (type: string, payload: object) => {
    response.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...payload }) + '\n\n')
  }
  send('response.created', { response: { id, status: 'in_progress', output: [] } })
  send('response.output_item.added', { output_index: 0, item })
  send('response.output_item.done', { output_index: 0, item })
  send('response.completed', { response: { id, status: 'completed', output: [item] } })
  response.end()
}

async function mockModel(t: TestContext) {
  const requests: Request[] = []
  let callTool = false
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/responses') return res.writeHead(404).end()
    const size = Number(req.headers['content-length'])
    if (!(size > 0 && size < 16 * 1024 * 1024)) return res.writeHead(400).end()
    try {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk)
      requests.push(JSON.parse(Buffer.concat(chunks).toString()))
      respond(res, requests.length, callTool)
      callTool = false
    } catch { res.writeHead(400).end() }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.onTestFinished(() => { server.close(); server.closeAllConnections() })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing local endpoint')
  const baseUrl = 'http://127.0.0.1:' + address.port + '/v1'
  return { baseUrl, requests, useTool: () => { callTool = true } }
}

async function fixture(t: TestContext) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'codex-local-e2e-')))
  const home = join(base, 'home')
  const codex = join(home, '.codex')
  const cwd = join(base, 'workspaces')
  const root = join(base, 'managed')
  t.onTestFinished(() => rm(base, { recursive: true, force: true }))
  const model = await mockModel(t)
  const env = { HOME: home, CODEX_HOME: codex, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1',
    OPENAI_BASE_URL: model.baseUrl, NO_PROXY: '127.0.0.1', HTTPS_PROXY: 'http://127.0.0.1:1' }
  await Promise.all([cwd, codex, root].map(dir => mkdir(dir, { mode: 0o700, recursive: true })))
  expect(execFileSync('codex', ['--version'], { env, cwd, encoding: 'utf8' }).trim()).toBe('codex-cli 0.172.0')
  const project = await prepareWorkingDirectory(cwd, scope)
  await writeFile(join(codex, 'config.toml'), [
    'model_provider = "localtest"', 'model = "gpt-5.4"', 'check_for_update_on_startup = false',
    '[analytics]', 'enabled = false', '[features]', 'shell_snapshot = false',
    '[model_providers.localtest]', 'name = "Local Test"', 'wire_api = "responses"',
    'base_url = ' + JSON.stringify(model.baseUrl),
  ].join('\n'))
  const calls: unknown[] = []
  const start = () => new CodexProvider({ cwd, env, turnTimeoutMs: 12_000,
    spawn(command, args, options) {
      const child = spawn(command, args, options)
      createInterface({ input: child.stdout }).on('line', line => {
        const event = JSON.parse(line)
        if (event.method === 'item/tool/call') calls.push(event.params)
      })
      return child
    },
  })
  return { model, calls, start, root, base, cwd, link: join(project, '.agents/skills', name) }
}

// The mock pins replace database and Git access. Installation, discovery, App Server and the Responses protocol are real.
async function context(root: string, version: number): Promise<ProjectSkillContext> {
  const target = join(root, scope.username, 'mine', name, 'v' + version)
  const expected: SkillReference[] = []
  const targets = new Map<string, string>()
  if (version) {
    await mkdir(target, { recursive: true, mode: 0o700 })
    await writeFile(join(target, 'SKILL.md'), '---\nname: ' + name + '\ndescription: Local test v' + version + '\n---\n' + body(version))
    expected.push({ skillCode: name, source: 'mine', skillId: '1', version, sourceCommit: String(version).repeat(40) })
    targets.set(name, target)
  }
  const claimedToken = randomUUID()
  const lease = { generation: String(version).repeat(40), release() {} }
  return {
    root, claimedToken, current: async () => claimedToken, check: async () => true, pin: async () => lease,
    async resolve(location, token) {
      const installed = await location.listInstalledSkills(expected)
      return { ...lease, plan: compareSkills(token, expected, installed), targets }
    },
    confirm: async (_, token) => token === claimedToken,
  }
}

// AGENT_TEST_LOCAL_CODEX=1 npx vitest run apps/agent-server/test/codex-local-e2e.test.ts
test.runIf(process.env.AGENT_TEST_LOCAL_CODEX === '1')('local CLI injects, reads, updates and removes linked skills on one thread', async t => {
  const { start, model, calls, root, link } = await fixture(t)
  let provider = start()
  let threadId: string | null = null
  const turn = async (version: number, text: string) => {
    const projectSkills = await context(root, version)
    const initial = model.requests.length
    await provider.run({
      scope, text, instruction: null, threadId, projectSkills, conversationId: '1', clientUserMessageId: randomUUID(),
      signal: AbortSignal.timeout(15_000),
      async bindThread(id) { if (threadId) expect(id).toBe(threadId); threadId = id },
      async bindTurn() {}, async beforeDispatch(token) { expect(token).toBe(projectSkills.claimedToken) },
      async delta() {}, async replace() {},
    })
    return model.requests.slice(initial)
  }
  try {
    const [first] = await turn(1, 'First $' + name)
    expect((await lstat(link)).isSymbolicLink()).toBe(true)
    expect(JSON.stringify(first!.input)).toContain(name + ': Local test v1')
    expect(JSON.stringify(first!.input)).toContain(body(1))
    model.useTool()
    const [read, answer] = await turn(2, 'Read the current project skill')
    expect(JSON.stringify(read!.input)).toContain(name + ': Local test v2')
    expect(JSON.stringify(read!.input)).not.toContain(body(2))
    expect(read!.tools).toContainEqual(expect.objectContaining({ name: toolName }))
    expect(calls).toContainEqual(expect.objectContaining({ tool: toolName, arguments: { name } }))
    const result = answer!.input.find(item => item.type === 'function_call_output' && item.call_id === callId(2))
    expect(JSON.stringify(result?.output)).toContain(body(2))
    await provider.close()
    provider = start()
    const [resumed] = await turn(3, 'Resumed $' + name)
    expect(JSON.stringify(resumed!.input)).toContain(name + ': Local test v3')
    expect(JSON.stringify(resumed!.input)).toContain(body(3))
    expect(resumed!.tools).toContainEqual(expect.objectContaining({ name: toolName }))
    model.useTool()
    const [removed, denied] = await turn(0, 'Removed $' + name)
    await expect(lstat(link)).rejects.toMatchObject({ code: 'ENOENT' })
    const input = JSON.stringify(removed!.input)
    // Earlier turns remain in the conversation history after uninstall.
    expect(input).toContain('Removed $' + name)
    expect(input.slice(input.lastIndexOf('Removed $' + name))).not.toContain('BODY_MARKER_')
    const rejected = denied!.input.find(item => item.type === 'function_call_output' && item.call_id === callId(5))
    expect(calls).toHaveLength(2)
    expect(rejected?.output).toBe('Project skill unavailable.')
    expect(JSON.stringify(rejected?.output)).not.toContain('BODY_MARKER_')
  } finally { await provider.close() }
}, 60_000)

test.runIf(process.env.AGENT_TEST_LOCAL_CODEX === '1')('a claimed chat installs both shared and personal pins from Git for the real CLI', async t => {
  const { model, start, base, root, cwd } = await fixture(t)
  const db = await openDatabase({})
  t.onTestFinished(async () => { vi.unstubAllEnvs(); await db.close() })
  vi.stubEnv('AGENT_MARKET_REPOSITORY_HOSTS', 'git.example.org')
  vi.stubEnv('PATH', fixtureGitPath(base))
  const codex = join(base, 'home', '.codex')
  vi.stubEnv('CODEX_HOME', codex)
  const store = new Store(db)
  const actor = { userId: scope.userId }
  await insertOfficialMarketSources(db)
  await store.ensureLocalActor(actor)
  await withAuditUser(actor.userId, () => seedAdminSkillInstallations(db, actor.userId))
  await db.transaction(async tx => {
    await tx.run("UPDATE users SET username='alice' WHERE user_id=$1", [actor.userId])
    await markSkillChange(tx, actor.userId)
  })
  execFileSync('git', ['init', '--bare', '-q', join(base, 'skills.git')])
  const managed = createManagedSkills(db, root)
  const entry = '---\nname: report-tools\ndescription: Local test\n---\n' + body(2)
  await (await managed.git()).ensureInstalled('alice/mine/report-tools/v2', {
    directories: [], files: [{ path: 'SKILL.md', content: Buffer.from(entry).toString('base64') }],
  })
  const systemEntry = '---\nname: shared-test\ndescription: Shared skill\n---\n' + body(8)
  const systemFiles = { directories: [], files: [{ path: 'SKILL.md', content: Buffer.from(systemEntry).toString('base64') }] }
  await (await managed.git()).ensureInstalled('_system/reports/shared-test/v1', systemFiles)
  await db.transaction(async tx => {
    const pin = { itemId: '322', sourceCode: 'reports', sourceName: 'Reports', sourceType: 'repository',
      title: 'Shared', summary: 'Example', version: 1, commit: 'c'.repeat(40), contentHash: sourceHash(systemFiles),
      pathLayout: 'source', revision: randomUUID() }
    await tx.run(`INSERT INTO managed_package_installations (package_kind, scope_type, source, package_code, installed_at, installation_metadata)
      VALUES ('skill', 'system','system','shared-test',now(),$1::jsonb)`, [pin])
    await markSystemSkillChange(tx)
  })
  const worker = createRunner(store, start(), 30, vi.fn(), undefined, undefined, false, undefined, managed.skillChanges)
  const chat = await store.submit(actor, 'e2e-personal', { text: 'Use $report-tools and $shared-test', providerId: 'codex' })
  worker.start()
  try {
    await vi.waitFor(async () => {
      const detail = await store.detail(actor, chat.conversationId, 10)
      expect(detail.activeTurn).toBeNull()
    }, { timeout: 20_000 })
    const detail = await store.detail(actor, chat.conversationId, 10)
    expect(detail.turns[0]).toMatchObject({ status: 'completed' })
    expect(JSON.stringify(model.requests[0]?.input)).toContain(body(2))
    const target = join(cwd, 'users', 'alice', detail.conversation.projectId, '.agents/skills/report-tools')
    const cache = await realpath(join(root, '.git/agent-server-skills'))
    expect(JSON.stringify(model.requests[0]?.input)).toContain(body(8))
    expect(await realpath(join(codex, 'skills', 'agent-server-shared-test'))).toMatch(cache + '/')
    await expect(lstat(join(target, '..', 'shared-test'))).rejects.toMatchObject({ code: 'ENOENT' })
    const snapshot = await realpath(target)
    expect(snapshot.startsWith(cache + '/')).toBe(true)
    expect(snapshot.slice(cache.length + 1)).toMatch(/^[a-f0-9]{64}$/)
  } finally { await worker.close() }
}, 45_000)

test.runIf(process.env.AGENT_TEST_LOCAL_CODEX === '1')('an invalid native skill does not block an empty personal chat', async t => {
  const { start, model, root, base } = await fixture(t)
  const broken = join(base, 'home/.agents/skills/broken')
  await mkdir(broken, { recursive: true })
  await writeFile(join(broken, 'SKILL.md'), 'Missing metadata')
  const provider = start()
  try {
    await provider.run({
      scope, text: 'A plain question', instruction: null, threadId: null, projectSkills: await context(root, 0),
      conversationId: '1', clientUserMessageId: randomUUID(), signal: AbortSignal.timeout(15_000),
      async bindThread() {}, async bindTurn() {}, async beforeDispatch() {}, async delta() {}, async replace() {},
    })
    expect(JSON.stringify(model.requests[0]?.input)).toContain('A plain question')
  } finally { await provider.close() }
}, 30_000)

test.runIf(process.env.AGENT_TEST_LOCAL_CODEX === '1')('invalid managed skills are isolated from real discovery and recover in the same chat', async t => {
  const { start, model, root, link } = await fixture(t)
  const provider = start()
  const failed = 'broken-test'
  const projectDir = join(link, '..')
  const badLink = join(projectDir, failed)
  const good = { skillCode: name, source: 'mine', skillId: '1', version: 1, sourceCommit: '1'.repeat(40) }
  const notice = vi.fn(async () => {})
  let threadId: string | null = null
  const turn = async (text: string, version: number) => {
    const projectSkills = await context(root, 1)
    const badDir = join(root, 'broken', 'v' + version)
    await mkdir(badDir, { recursive: true, mode: 0o700 })
    await writeFile(join(badDir, 'SKILL.md'), version === 1 ? 'Missing metadata'
      : '---\nname: broken-test\ndescription: Now available\n---\nRECOVERED_BODY')
    const expected = [good, { ...good, skillId: '2', skillCode: failed, version, sourceCommit: '2'.repeat(40) }]
    projectSkills.resolve = async (location, token) => ({
      expected, generation: 'a'.repeat(40), release() {},
      plan: compareSkills(token, expected, await location.listInstalledSkills(expected, { repair: true })),
      targets: new Map([[name, join(root, scope.username, 'mine', name, 'v1')], [failed, badDir]]),
    })
    await provider.run({
      scope, text, userText: text, instruction: null, threadId, projectSkills, skillNotice: notice,
      conversationId: '1', clientUserMessageId: randomUUID(), signal: AbortSignal.timeout(15_000),
      async bindThread(id) { if (threadId) expect(id).toEqual(threadId); threadId = id },
      async bindTurn() {}, async beforeDispatch() {}, async delta() {}, async replace() {},
    })
  }
  try {
    await turn('Use $scope-probe', 1)
    expect(JSON.stringify(model.requests[0]?.input)).toContain(body(1))
    expect(notice).toHaveBeenCalledWith(expect.objectContaining({ state: 'unavailable', skillCode: failed, notify: true }))
    await expect(lstat(badLink)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(turn('Use $broken-test', 1)).rejects.toMatchObject({ code: 'SKILL_EXPLICIT_UNAVAILABLE' })
    expect(model.requests.length).toBe(1)
    await turn('普通消息', 1)
    expect(model.requests.length).toBe(2)
    await turn('Use $broken-test', 2)
    expect(JSON.stringify(model.requests[2]?.input)).toContain('RECOVERED_BODY')
    expect(notice).toHaveBeenCalledWith(expect.objectContaining({ state: 'recovered', skillCode: failed }))
  } finally { await provider.close() }
}, 45_000)
