import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { openDatabase } from '../../apps/agent-server/dist/adapters/persistence/database.js'
import { fixtureGitPath, insertOfficialMarketSources } from '../../apps/agent-server/test/official-market-fixture.ts'
import { configureProjectRoot } from '../../apps/agent-server/dist/configure-project-root.js'

// Keep the work directories seeded from the service account's home inside this test run.
process.env.HOME = process.env.USERPROFILE = process.env.AGENT_E2E_DIR

// Exercise the official HTTPS bindings without contacting a real Git host or using personal credentials.
const remotes = join(process.env.AGENT_E2E_DIR, 'fixture-remotes')
for (const kind of ['skills', 'plugins']) {
  execFileSync('git', ['init', '--bare', '--quiet', '--template=', join(remotes, kind + '.git')])
}
process.env.AGENT_MARKET_REPOSITORY_HOSTS = 'git.example.org,git.example.test'
const realFetch = globalThis.fetch
const fixtureGitLab = 'https://git.example.test/api/v4/projects/supply%2Fcatalog/repository/'
const fixtureGitHub = 'https://api.github.com/repos/example/catalog/'
const commit = 'a'.repeat(40)
globalThis.fetch = (url, options) => {
  if (String(url) === fixtureGitHub + 'commits/heads%2Fmain?per_page=1') {
    return Promise.resolve(Response.json({ sha: commit, commit: { tree: { sha: 'b'.repeat(40) } } }))
  }
  if (String(url) === fixtureGitHub + 'contents/.codex-plugin/plugin.json?ref=' + commit ||
    String(url) === fixtureGitLab + 'files/plugins%2Ftickets%2F.codex-plugin%2Fplugin.json/raw?ref=' + commit) {
    return Promise.resolve(Response.json({ name: 'tickets', version: '1.0.0', skills: './skills/' }))
  }
  if (String(url).startsWith(fixtureGitHub)) return Promise.resolve(new Response(null, { status: 404 }))
  if (String(url) === fixtureGitLab + 'branches/main') return Promise.resolve(Response.json({ commit: { id: 'a'.repeat(40) } }))
  const entry = fixtureGitLab + 'files/skills%2Freport%2FSKILL.md/raw?ref='
  if (String(url) === entry + 'main' || String(url) === entry + 'a'.repeat(40)) {
    return Promise.resolve(new Response('---\nname: report\ndescription: Quality report\n---\nGenerate the report.'))
  }
  if (String(url).startsWith(fixtureGitLab)) return Promise.resolve(new Response(null, { status: 404 }))
  return realFetch(url, options)
}
process.env.PATH = fixtureGitPath(remotes)

await configureProjectRoot(join(process.env.AGENT_E2E_DIR, 'workspace'), process.env)
const database = await openDatabase({ dataDir: process.env.AGENT_DATA_DIR })
try { await insertOfficialMarketSources(database) } finally { await database.close() }
await import('../../apps/agent-server/dist/main.js')
