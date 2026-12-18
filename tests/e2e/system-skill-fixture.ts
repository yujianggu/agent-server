import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { validateManagedPlugin } from '../../apps/agent-server/src/modules/managed-plugins/validate-source'
import { sourceHash } from '../../apps/agent-server/src/modules/managed-skills/skill-source-digest'
import { fixtureGitPath } from '../../apps/agent-server/test/official-market-fixture'
import type { Database } from '../../apps/agent-server/src/adapters/persistence/database'
import { expect, type Page } from './fixture'

const id = 'daily-report'
const markdown = (revision: string) => `---\nname: ${id}\ndescription: Daily report\n---\n\nGenerate report ${revision}.`
const entry = (body: string) => ({ path: 'SKILL.md', content: Buffer.from(body).toString('base64') })

function pluginFiles(version: string) {
  const manifest = { name: id, version, description: '生成日报', skills: './skills/' }
  return {
    directories: ['.codex-plugin', 'skills', 'skills/' + id],
    files: [
      { ...entry(JSON.stringify(manifest)), path: '.codex-plugin/plugin.json' },
      { ...entry(markdown(version)), path: 'skills/' + id + '/SKILL.md' },
    ],
  }
}

function discoveredPlugin(version: string) {
  const commit = createHash('sha1').update(version).digest('hex')
  const files = { ...pluginFiles(version), commit }
  const { packageDigest, packageVersion, pluginSkills } = validateManagedPlugin(id, files, true)
  return { commit, entries: [{
    skillCode: id, title: '团队日报插件', repoPath: 'plugins/' + id, authorName: '团队', summary: '生成日报',
    upstreamVersion: version, contentHash: sourceHash(files), files, plugin: { packageDigest, packageVersion, pluginSkills },
  }] }
}

// Only upstream discovery is synthetic. The market mirror and official installation branch are real local Git repositories.
export async function systemSkillMarket(database: Database) {
  const { createMarketRuntime } = await import('../../apps/agent-server/dist/market-runtime.js')
  const root = await mkdtemp(join(tmpdir(), 'agent-system-skills-'))
  const { PATH, AGENT_MARKET_REPOSITORY_HOSTS } = process.env
  let revision = 0
  const pluginRoot = join(root, 'plugins')
  const runtime = createMarketRuntime(database, join(root, 'mirror'), {
    skill_repo_dir: join(root, 'skills'), plugin_repo_dir: pluginRoot,
  }, async source => {
    if (source.kind === 'plugin') return discoveredPlugin('2.0.' + ++revision)
    const body = markdown(String(++revision))
    const commit = createHash('sha1').update(body).digest('hex')
    const files = { directories: [], commit, files: [entry(body)] }
    return { commit, entries: [{
      skillCode: id, title: '团队日报', repoPath: 'skills/' + id, authorName: '团队', summary: '生成团队日报',
      upstreamVersion: null, contentHash: sourceHash(files), files,
    }] }
  })
  for (const repo of ['skills.git', 'plugins.git']) {
    execFileSync('git', ['init', '--quiet', '--bare', '--template=', join(root, repo)])
  }
  process.env.PATH = fixtureGitPath(root)
  process.env.AGENT_MARKET_REPOSITORY_HOSTS = 'git.example.org'
  return {
    pluginRoot, store: runtime.store,
    async dropPluginTree(path: string) {
      // Only the fixture remote loses this tree. Keep the installation and its receipt intact.
      const git = await runtime.managedPlugins.git()
      await git.removeInstalled(path, undefined, 'plugin')
      await git.refreshInstalledCheckout('plugin')
    },
    managedSkills: runtime.managedSkills,
    managedPlugins: runtime.managedPlugins,
    async close() {
      await runtime.stopInstalledCheckouts()
      process.env.PATH = PATH
      if (AGENT_MARKET_REPOSITORY_HOSTS === undefined) delete process.env.AGENT_MARKET_REPOSITORY_HOSTS
      else process.env.AGENT_MARKET_REPOSITORY_HOSTS = AGENT_MARKET_REPOSITORY_HOSTS
      await rm(root, { recursive: true, force: true })
    },
  }
}

async function sessionHeaders(page: Page, origin: string) {
  const { data: { context } } = await (await page.request.get(origin + '/api/v1/auth/session')).json()
  return { Origin: origin, 'X-Agent-Session-Context': context }
}

export async function publishOfficialSkill(page: Page, origin: string, kind: 'skill' | 'plugin' = 'skill') {
  const plugin = kind === 'plugin'
  const path = origin + '/api/v1/' + kind + 's'
  const session = await sessionHeaders(page, origin)
  const created = await page.request.post(path, { headers: session,
    data: { id, name: plugin ? '官方日报插件' : '官方日报', summary: '生成官方日报' } })
  await expect(created).toBeOK()
  const headers = { ...session, [plugin ? 'X-Plugin-Id' : 'X-Skill-Id']: (await created.json()).data.workId }
  const save = await page.request.put(path + '/' + id + '/sources', { headers,
    data: { baseCommit: null, ...(plugin ? pluginFiles('1.0.0') : { directories: [], files: [entry(markdown('official'))] }) } })
  await expect(save).toBeOK()
  await expect(await page.request.put(path + '/' + id + '/installation', { headers,
    data: { source: 'mine', approval: { commit: (await save.json()).data.commit } } })).toBeOK()
  const publish = path + '/' + id + '/publication-operation'
  const requestId = randomUUID()
  await expect(await page.request.put(publish, { headers,
    data: { version: 1, categoryId: 'office', requestId } })).toBeOK()
  await expect.poll(async () => {
    const result = await page.request.get(publish, { headers })
    await expect(result).toBeOK()
    return (await result.json()).data
  }, { timeout: 20_000 }).toMatchObject({ requestId, status: 'completed' })
  return session
}

export async function syncTeamSkill(page: Page, origin: string, kind: 'skill' | 'plugin' = 'skill') {
  const sources = origin + '/api/v1/admin/market/sources'
  const headers = await sessionHeaders(page, origin)
  await expect(await page.request.post(sources, { headers, data: { kind, sourceType: 'repository',
    sourceCode: 'team', name: '团队来源', enabled: true, gitProvider: 'github',
    repoUrl: 'https://github.com/example/team', defaultBranch: 'main', ...(kind === 'skill' ? { skillsRoot: 'skills' } : { pluginsRoot: 'plugins' }) } })).toBeOK()
  const sync = async () => {
    const endpoint = sources + '/team/sync-tasks'
    const response = await page.request.post(endpoint, { headers, data: {} })
    await expect(response).toBeOK()
    const record = endpoint + '/' + (await response.json()).data.id
    await expect.poll(async () => {
      const result = await page.request.get(record, { headers })
      await expect(result).toBeOK()
      return (await result.json()).data.task.status
    }, { timeout: 20_000 }).toBe('success')
  }
  await sync()
  return sync
}
