import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { resolve } from 'node:path'
import { insertOfficialMarketSources } from '../../apps/agent-server/test/official-market-fixture'
import { expect, type Page } from './fixture'
import { systemSkillMarket } from './system-skill-fixture'

export async function withManagedAdmin(page: Page, run: (fixture: {
  origin: string; member: string; pluginRoot?: string; dropPluginTree?: (path: string) => Promise<void>
  seedInstallations: () => Promise<void>; login: (email: string, target?: Page) => Promise<void>
}) => Promise<void>, useSkillMarket = false) {
  // The shared preview server uses development identity. Use an isolated managed session for this flow.
  const { openDatabase } = await import('../../apps/agent-server/dist/adapters/persistence/database.js')
  const { createDatabaseAccounts } = await import('../../apps/agent-server/dist/adapters/persistence/auth-accounts.js')
  const { createDatabaseSessionAuth } = await import('../../apps/agent-server/dist/adapters/persistence/auth-sessions.js')
  const { Store } = await import('../../apps/agent-server/dist/adapters/persistence/index.js')
  const { MockProvider } = await import('../../apps/agent-server/dist/adapters/providers/index.js')
  const { createManagedAuth } = await import('../../apps/agent-server/dist/transport/http/auth.js')
  const { createDictionaryApi } = await import('../../apps/agent-server/dist/transport/http/dictionaries.js')
  const { createWorkDirectoryApi } = await import('../../apps/agent-server/dist/transport/http/work-directories.js')
  const { createAgentServer } = await import('../../apps/agent-server/dist/server.js')
  const reservation = createServer()
  reservation.listen(0, '127.0.0.1')
  await once(reservation, 'listening')
  const address = reservation.address()
  if (!address || typeof address === 'string') throw new Error('Could not allocate a managed test port')
  await new Promise<void>(done => reservation.close(() => done()))
  const origin = 'http://127.0.0.1:' + address.port
  const database = await openDatabase({})
  const accounts = createDatabaseAccounts(database)
  // Model repositories whose SKILL.md name is the directory name, without accessing upstream Git.
  const market = useSkillMarket ? await systemSkillMarket(database) : undefined
  const store = market?.store ?? new Store(database, undefined, async (_source, input) => input.repoPath.split('/').at(-1)!)
  const app = createAgentServer({
    store, managedSkills: market?.managedSkills, managedPlugins: market?.managedPlugins, provider: new MockProvider(),
    webRoot: process.env.AGENT_E2E_DIR ? resolve(process.env.AGENT_E2E_DIR, 'web') : resolve('apps/web/dist'),
    dictionaries: createDictionaryApi(database),
    workDirectories: createWorkDirectoryApi(database),
    managedAuth: createManagedAuth({ accounts, sessions: createDatabaseSessionAuth(database), publicOrigin: origin, allowLoopbackHttp: true }),
  })
  try {
    await insertOfficialMarketSources(database)
    const administrator = 'platform-admin@example.test'
    const member = 'dictionary-e2e@example.test'
    const password = randomUUID()
    let memberId = ''
    for (const email of [administrator, member]) {
      const invite = await accounts.createInvite({ email })
      const account = await accounts.acceptInvite(invite!.token, password)
      expect(account).toBeTruthy()
      if (email === administrator) expect(await accounts.setPlatformRole(account!.userId, 'admin')).toBe(true)
      else memberId = account!.userId
    }
    await app.start(address.port)

    async function login(email: string, target = page) {
      const login = await target.request.post(origin + '/api/v1/auth/login', {
        headers: { Origin: origin }, data: { email, password },
      })
      expect(login.status()).toBe(200)
    }
    await login(administrator)
    async function seedInstallations() {
      const { withAuditUser } = await import('../../apps/agent-server/dist/audit-actor.js')
      const { seedAdminSkillInstallations } = await import('../../apps/agent-server/test/admin-skill-installations-fixture')
      await withAuditUser(memberId, () => seedAdminSkillInstallations(database, memberId))
    }
    await run({ origin, member, login, seedInstallations, pluginRoot: market?.pluginRoot, dropPluginTree: market?.dropPluginTree })
  } finally {
    await market?.close()
    await app.close()
  }
}

export async function openAdminGroup(page: Page, name: string) {
  const nav = page.getByRole('navigation', { name: '后台管理导航' })
  const restore = page.getByRole('button', { name: '展开二级菜单', exact: true })
  await expect(nav.or(restore).first()).toBeVisible()
  if (!await nav.isVisible()) await restore.click()
  const group = nav.getByRole('region', { name, exact: true })
  const toggle = group.getByRole('button', { name, exact: true })
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
  return group
}
