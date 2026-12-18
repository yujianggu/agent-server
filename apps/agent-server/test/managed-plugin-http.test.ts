import { insertOfficialMarketSources } from './official-market-fixture.js'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { ConversationDetail, Expert, Submission } from '@agent-server/protocol'
import { test } from 'vitest'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { MockProvider } from '../src/adapters/providers/index.js'
import { ManagedPluginRepository } from '../src/modules/managed-plugins/repository.js'
import { GitSkillUnavailable, ManagedSkillGit } from '../src/modules/managed-skills/git-repository.js'
import type { ProviderInput } from '../src/modules/turns/ports/turn-provider.js'
import { createAgentServer } from '../src/server.js'

function file(path: string, source: string) {
  return { path, content: Buffer.from(source).toString('base64') }
}

test('a mixed plugin is published, installed, version-pinned and available to an expert', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'managed-plugin-http-'))
  const remote = join(directory, 'remote.git')
  execFileSync('git', ['init', '--bare', remote], { stdio: 'ignore' })
  const database = await openDatabase({ databaseUrl: process.env.TEST_DATABASE_URL })
  await insertOfficialMarketSources(database)
  const store = new Store(database)
  const owner = { userId: randomUUID() }
  const member = { userId: randomUUID() }
  const stranger = { userId: randomUUID() }
  const identities = { owner, member, stranger }
  const git = new ManagedSkillGit({ remote, workspaceRoot: join(directory, 'workspace') })
  let failAfterPublish = false
  const marketHead = () => execFileSync('git', ['--git-dir', remote, 'rev-parse', 'refs/heads/market/shared'], { encoding: 'utf8' }).trim()
  const receivedInstructions: Array<string | null> = []
  class RecordingProvider extends MockProvider {
    override async run(input: ProviderInput) {
      await super.run(input)
      receivedInstructions.push(input.instruction)
    }
  }
  const app = createAgentServer({ store, provider: new RecordingProvider({ delayMs: 1 }), pollMs: 20, managedPlugins: {
    repository: new ManagedPluginRepository(database),
    git: {
      removeDraft: git.removeDraft.bind(git), read: git.read.bind(git), write: git.write.bind(git), archive: git.archive.bind(git),
      async publish(...args) {
        const result = await git.publish(...args)
        if (failAfterPublish) throw new GitSkillUnavailable()
        return result
      },
    },
  }, identity: request => identities[request.headers.authorization as keyof typeof identities] ?? null })
  t.onTestFinished(async () => {
    try { await app.close() } finally { rmSync(directory, { recursive: true, force: true }) }
  })
  for (const actor of Object.values(identities)) await store.ensureLocalActor(actor)
  const origin = await app.start(0)
  let workId: string | undefined
  const id = `review-${randomUUID()}`
  const path = `/plugins/${id}`

  function request(route: string, actor: keyof typeof identities = 'owner', method = 'GET', body?: unknown) {
    return fetch(`${origin}/api/v1${route}`, { method, headers: { Authorization: actor,
      ...(actor === 'owner' && workId ? { 'X-Plugin-Id': workId } : {}),
      ...(route === '/conversations' || route.endsWith('/turns') ? { 'Idempotency-Key': randomUUID() } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body) })
  }

  async function data<T>(response: Response, status = 200) {
    const body = await response.json() as { success: boolean; data: T }
    assert.equal(response.status, status, JSON.stringify(body))
    assert.equal(body.success, true)
    return body.data
  }

  async function lastFinishedTurn(route: string) {
    for (let attempt = 0; attempt < 100; attempt++) {
      const detail = await data<ConversationDetail>(await request(route, 'member'))
      if (!detail.activeTurn) return detail.turns.at(-1)
      await delay(25)
    }
    throw new Error('Managed plugin test turn did not finish')
  }

  function source(version: string, instructions: string, baseCommit: string | null = null) {
    return { baseCommit, directories: ['skills', 'hooks', 'scripts', 'assets'], files: [
      file('.codex-plugin/plugin.json', JSON.stringify({ name: id, version, skills: './skills/',
        apps: './.app.json', mcpServers: './.mcp.json' })),
      file('.app.json', '{"apps":{"calendar":{}}}'), file('.mcp.json', '{"mcpServers":{"sample":{"command":"private-command"}}}'),
      file('hooks/hooks.json', '{"hooks":{"start":["private-hook"]}}'),
      { ...file('skills/review/scripts/example.py', 'print("private-script")'), executable: true }, file('CHANGELOG.md', '# 更新记录'),
      file('skills/review/SKILL.md', `---\nname: review\ndescription: Weekly review\n---\n${instructions}\n`),
    ] }
  }

  const created = await data<{workId: string}>(await request('/plugins', 'owner', 'POST', { id, name: 'Weekly Review', summary: 'Summarize updates' }), 201)
  workId = created.workId
  assert.ok(workId)
  assert.equal((await request(path + '/sources', 'member')).status, 404)
  const initial = source('1.0.0', 'Summarize version one.')
  assert.equal((await request(path + '/sources', 'owner', 'PUT', { ...initial, operation: 'import', renameFrom: 'review' })).status, 400)
  const invalid = { ...initial, operation: 'import', files: initial.files.map(item =>
    item.path === '.mcp.json' ? file(item.path, '{"mcpServers":[]}') : item) }
  const preview = await data<{commit: string}>(await request(path + '/sources', 'owner', 'PUT', invalid))
  assert.equal((await request(path + '/versions', 'owner', 'POST', { commit: preview.commit })).status, 422)
  const v1 = await data<{ commit: string }>(await request(path + '/sources', 'owner', 'PUT', { ...initial, baseCommit: preview.commit }))
  const trial = await request(`${path}/trial-package?commit=${v1.commit}`)
  assert.equal(trial.status, 200)
  assert.equal(trial.headers.get('content-type'), 'application/zip')
  await trial.arrayBuffer()
  const approved = await data<{ version: number; packageVersion: string; packageDigest: string }>(await request(path + '/versions', 'owner', 'POST',
    { commit: v1.commit }), 201)
  assert.equal('scenario' in approved || 'result' in approved, false)
  assert.equal(approved.packageVersion, '1.0.0')
  assert.match(approved.packageDigest, /^[a-f0-9]{64}$/)
  const release = { version: 1, requestId: randomUUID(), categoryId: 'office' }
  assert.equal((await request(path + '/publication', 'owner', 'PUT', release)).status, 409)
  await data(await request(path + '/installation', 'owner', 'PUT', { source: 'mine', version: 1 }))
  await data(await request(path + '/publication', 'owner', 'PUT', release))
  await data(await request(path + '/publication', 'owner', 'PUT', release))
  assert.equal((await data<{ items: unknown[] }>(await request('/plugins/market', 'stranger'))).items.length, 1)
  await data(await request(path + '/installation', 'member', 'PUT', { source: 'market', version: 1 }))
  const location = await store.projectManagement.create(member, randomUUID(), { name: '插件测试', description: '', icon: 'folder' })
  const query = '?projectId=' + location.id
  await data(await request(path + '/installation' + query, 'member', 'PUT', { source: 'market', version: 1 }))
  assert.equal((await request('/plugins/installations' + query, 'stranger')).status, 403)
  assert.equal((await data<{items: {scope:string}[]}>(await request('/plugins/installations' + query + '&scope=effective', 'member'))).items[0]?.scope, 'project')
  await data(await request(path + '/installation' + query, 'member', 'DELETE'))
  const project = '?projectId=' + randomUUID()
  assert.equal((await request('/plugins/installations' + project, 'member')).status, 400)
  assert.equal((await request(path + '/installation' + project, 'member', 'DELETE')).status, 400)
  const capabilities = await data<{ plugins: Array<{ id: string; version: string }> }>(await request('/experts/capabilities', 'member'))
  const capabilityId = `managed-plugin/${workId}/${id}`
  assert.deepEqual(capabilities.plugins.map(({ id, version }) => [id, version]), [[capabilityId, '1.0.0']])
  const expertInput = { code: 'weekly-review', name: 'Review expert', instruction: 'Report status.', pluginIds: [capabilityId] }
  assert.equal((await request('/experts', 'stranger', 'POST', expertInput)).status, 422)
  const expert = await data<Expert>(await request('/experts', 'member', 'POST', expertInput), 201)

  const second = await data<{ commit: string }>(await request(path + '/sources', 'owner', 'PUT', source('1.1.0', 'Summarize version two.', v1.commit)))
  await data(await request(path + '/versions', 'owner', 'POST', { commit: second.commit }), 201)
  await data(await request(path + '/installation', 'owner', 'PUT', { source: 'mine', version: 2 }))
  const nextRelease = { ...release, version: 2, requestId: randomUUID() }
  failAfterPublish = true
  assert.equal((await request(path + '/publication', 'owner', 'PUT', nextRelease)).status, 503)
  const interruptedCommit = marketHead()
  const listed = await data<{ items: Array<{ publication: { version: number } }> }>(await request('/plugins/market', 'member'))
  assert.equal(listed.items[0]?.publication.version, 1)
  failAfterPublish = false
  await data(await request(path + '/publication', 'owner', 'PUT', nextRelease))
  assert.equal(marketHead(), interruptedCommit)
  const installed = await data<{ files: (ReturnType<typeof file> & { executable?: boolean })[] }>(await request(path + '/sources?view=installed', 'member'))
  for (const expected of initial.files.filter(item => item.path.endsWith('.py') || item.path.endsWith('.json'))) {
    const stored = installed.files.find(item => item.path === expected.path)
    assert.equal(stored?.content, expected.content)
    if ('executable' in expected) assert.equal(stored?.executable, true)
  }
  const skill = installed.files.find(entry => entry.path.endsWith('/SKILL.md'))
  assert.match(Buffer.from(skill!.content, 'base64').toString(), /version one/)
  const submission = await data<Submission>(await request('/conversations', 'member', 'POST', {
    text: 'Review the weekly status.', providerId: 'codex', defaultExpertId: expert.id,
  }), 201)
  const conversation = '/conversations/' + submission.conversationId
  assert.equal((await lastFinishedTurn(conversation))?.status, 'completed')
  assert.match(receivedInstructions[0] ?? '', /Summarize version one/)
  assert.doesNotMatch(receivedInstructions[0] ?? '', /private-(command|hook|script)/)
  await data(await request(path + '/installation', 'member', 'PUT', { source: 'market', version: 2 }))
  await data(await request(conversation + '/turns', 'member', 'POST', { text: 'Use the updated plugin.' }), 202)
  assert.equal((await lastFinishedTurn(conversation))?.status, 'completed')
  assert.match(receivedInstructions[1] ?? '', /Summarize version two/)
  await data(await request(path + '/publication', 'owner', 'DELETE'))
  assert.equal((await request(path + '/installation', 'stranger', 'PUT', { source: 'market', version: 2 })).status, 404)
  assert.equal((await request(path + '/installation', 'member', 'PUT', { source: 'market', version: 1 })).status, 404)
  await data(await request(path + '/installation', 'member', 'DELETE'))
  assert.deepEqual((await data<{ plugins: unknown[] }>(await request('/experts/capabilities', 'member'))).plugins, [])
  await data(await request(conversation + '/turns', 'member', 'POST', { text: 'The plugin has been removed.' }), 202)
  assert.equal((await lastFinishedTurn(conversation))?.errorCode, 'EXPERT_PLUGIN_INSTALLATION_UNAVAILABLE')
  assert.equal(receivedInstructions.length, 2)
}, 60_000)
