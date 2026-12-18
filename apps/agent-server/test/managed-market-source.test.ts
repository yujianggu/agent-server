import { randomBytes } from 'node:crypto'
import { isBuiltin } from 'node:module'
import { afterEach, beforeEach, describe, expect, test, vi, type TestContext } from 'vitest'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { managedMarketSource, managedMarketSourceInTransaction } from '../src/adapters/persistence/managed-market-source.js'
import { insertGitOperation, lockInstallCatalog } from '../src/adapters/persistence/skill-install-git-operations.js'
import { ManagedSkillRepository } from '../src/modules/managed-skills/repository.js'

const actor = { userId: 'package-author' }
const credential = { username: 'service-user', token: randomBytes(28).toString('hex') }
const required = { code: 'MARKET_GIT_CREDENTIAL_REQUIRED', status: 409 }
beforeEach(() => { vi.stubEnv('AGENT_MARKET_TOKEN_KEY', randomBytes(32).toString('base64url')) })
afterEach(() => vi.unstubAllEnvs())

const source = { sourceCode: 'team-skills', sourceType: 'official', kind: 'skill', name: '官方技能', enabled: true,
  sortOrder: 0, defaultBranch: null, gitProvider: 'gitlab', repoUrl: 'https://git.example.org/team/skills' } as const
const plugin = { ...source, kind: 'plugin', sourceCode: 'team-plugins', name: '官方插件', repoUrl: 'https://git.example.org/team/plugins' } as const
const missing = { code: 'MARKET_OFFICIAL_SOURCE_UNCONFIGURED', status: 409 }
const cannotDelete = { code: 'MARKET_OFFICIAL_SOURCE_DELETE_FORBIDDEN', status: 409 }
const locked = { code: 'MARKET_SOURCE_REPOSITORY_LOCKED', status: 409 }
const engines = [
  { engine: 'postgres', databaseUrl: undefined },
  ...(isBuiltin('node:sqlite') ? [{ engine: 'sqlite', databaseUrl: 'sqlite::memory:' }] : []),
]

describe.each(engines)('official package storage on $engine', ({ databaseUrl }) => {
  async function fixture(t: TestContext) {
    const database = await openDatabase({ databaseUrl })
    const store = new Store(database)
    t.onTestFinished(() => store.close())
    await store.ensureLocalActor(actor)
    await database.transaction(tx => tx.run("UPDATE users SET platform_role = 'admin' WHERE user_id = $1", [actor.userId]))
    return { database, store, market: store.market, skills: new ManagedSkillRepository(database) }
  }

  test('resolves the enabled official source by kind on each use and rejects invalid imported addresses', async t => {
    const { database, market } = await fixture(t)
    await market.createSource(actor, { ...source, sourceType: 'repository', sourceCode: 'external', name: '外部', defaultBranch: 'main' })
    await market.createSource(actor, { ...plugin, credential })
    await expect(managedMarketSource(database, 'skill')).rejects.toMatchObject(missing)
    expect(await managedMarketSource(database, 'plugin')).toEqual({ gitProvider: plugin.gitProvider, repoUrl: plugin.repoUrl, credential })
    await market.createSource(actor, { ...source, credential })
    const binding = { credential, gitProvider: 'github', repoUrl: 'https://github.com/example/skills' } as const
    await market.updateSource(actor, source.sourceCode, binding, 'allSources')
    expect(await database.transaction(tx => managedMarketSourceInTransaction(tx, 'skill'))).toEqual(binding)
    await market.updateSource(actor, source.sourceCode, { enabled: false }, 'allSources')
    await expect(managedMarketSource(database, 'skill')).rejects.toMatchObject({ code: 'MARKET_OFFICIAL_SOURCE_DISABLED', status: 409 })
    await database.transaction(tx => tx.run('UPDATE market_sources SET enabled = true, repo_url = $1 WHERE source_code = $2',
      ['file:///tmp/skills', source.sourceCode]))
    await expect(managedMarketSource(database, 'skill')).rejects.toMatchObject(missing)
  })

  test('rejects a subtree as the official repository and allows repairing an invalid legacy root', async t => {
    const { database, market, skills } = await fixture(t)
    const invalid = { ...source, gitProvider: 'github' as const, repoUrl: 'https://github.com/team/skills/tree/main/example' }
    await expect(market.createSource(actor, invalid)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await market.createSource(actor, { ...source, credential })
    await expect(market.updateSource(actor, source.sourceCode, invalid, 'allSources')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await skills.create(actor, { id: 'daily', name: '日报', summary: '工作日报' })
    await database.transaction(tx => tx.run("UPDATE market_sources SET git_provider = 'github', repo_url = $1", [invalid.repoUrl]))
    await market.updateSource(actor, source.sourceCode, { gitProvider: source.gitProvider, repoUrl: source.repoUrl, credential }, 'allSources')
    expect(await managedMarketSource(database, 'skill')).toMatchObject({ repoUrl: source.repoUrl })
  })

  test('allows completing a legacy configuration but locks the binding as soon as an author creates a skill', async t => {
    const { database, market, skills } = await fixture(t)
    await database.transaction(tx => tx.run(`INSERT INTO market_sources (source_code, kind, source_type, name)
      VALUES ($1, 'skill', 'official', $2)`, [source.sourceCode, source.name]))
    await skills.create(actor, { id: 'daily', name: '日报', summary: '工作日报' })
    const update = (patch: Parameters<typeof market.updateSource>[2]) => market.updateSource(actor, source.sourceCode, patch, 'allSources')
    await expect(managedMarketSource(database, 'skill')).rejects.toMatchObject(missing)
    await update({ gitProvider: source.gitProvider, repoUrl: source.repoUrl, credential })
    await expect(update({ repoUrl: 'https://git.example.org/team/other' })).rejects.toMatchObject(locked)
    await expect(update({ gitProvider: 'github' })).rejects.toMatchObject(locked)
    await expect(update({ kind: 'plugin' })).rejects.toMatchObject({ code: 'MARKET_SOURCE_KIND_LOCKED' })
    await expect(update({ sourceType: 'repository', defaultBranch: 'main' })).rejects.toMatchObject({ code: 'MARKET_SOURCE_IN_USE' })
    expect(await market.sources(actor, 'skill', true, true)).toMatchObject([{ skillCount: 0, deletionBlocker: 'official' }])
    await expect(market.deleteSource(actor, source.sourceCode)).rejects.toMatchObject(cannotDelete)
    await update({ name: '平台自研', enabled: false })
    await market.createSource(actor, { ...plugin, credential })
    await expect(market.deleteSource(actor, plugin.sourceCode)).rejects.toMatchObject(cannotDelete)
    expect(await market.officialCredential(actor, plugin)).toEqual(credential)
  })

  test('stores only encrypted official credentials, rotates them and limits status visibility to platform management', async t => {
    const { database, market, store } = await fixture(t)
    await expect(market.createSource(actor, source)).rejects.toMatchObject(required)
    const created = await market.createSource(actor, { ...source, credential })
    expect(created).toEqual({ ...source, credentialConfigured: true })
    const ciphertext = async () => database.transaction(async tx =>
      (await tx.rows<{ git_credential_ciphertext: string }>('SELECT git_credential_ciphertext FROM market_sources'))[0]!.git_credential_ciphertext)
    const saved = await ciphertext()
    expect(saved).toBeTruthy()
    expect(saved).not.toContain(credential.username)
    expect(saved).not.toContain(credential.token)
    expect(await market.sources(actor, 'skill')).toEqual([source])
    expect(await market.sources(actor, 'skill', true)).toEqual([source])
    expect(await market.sources(actor, undefined, true, true)).toEqual([
      { ...created, skillCount: 0, publishedCount: 0, deletionBlocker: 'official' },
    ])
    await expect(market.officialCredential({ userId: 'other' }, source)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(await market.officialCredential(actor, source)).toEqual(credential)
    expect(await market.officialCredential(actor, { ...source, repoUrl: source.repoUrl + '.git/' })).toEqual(credential)
    const member = { userId: 'ordinary-member' }
    await store.ensureLocalActor(member)
    await expect(market.createSource(member, { ...plugin, credential })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(market.sources(member, undefined, true, true)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(market.officialCredential(member, source)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(market.updateSource(member, source.sourceCode, { credential }, 'allSources')).rejects.toMatchObject({ code: 'FORBIDDEN' })
    const updated = await market.updateSource(actor, source.sourceCode, { name: '新名称' }, 'allSources')
    expect(updated).toEqual({ ...created, name: '新名称' })
    expect(await ciphertext()).toBe(saved)
    const replacement = { username: 'updated-user', token: randomBytes(28).toString('hex') }
    await market.updateSource(actor, source.sourceCode, { credential: replacement }, 'allSources')
    expect(await ciphertext()).not.toBe(saved)
    expect(await market.officialCredential(actor, source)).toEqual(replacement)
    expect(await managedMarketSource(database, 'skill')).toMatchObject({ credential: replacement })
  })

  test('never reuses credentials across source bindings and wipes them on conversion to an external source', async t => {
    const { database, market } = await fixture(t)
    await market.createSource(actor, { ...source, credential })
    const update = (patch: Parameters<typeof market.updateSource>[2]) => market.updateSource(actor, source.sourceCode, patch, 'allSources')
    for (const change of [{ kind: 'plugin' }, { gitProvider: 'github' }, { repoUrl: 'https://git.example.org/team/different' }] as const) {
      await expect(update(change)).rejects.toMatchObject(required)
      await expect(market.officialCredential(actor, { ...source, ...change })).rejects.toMatchObject(required)
    }
    await expect(update({ sourceType: 'repository', defaultBranch: 'main', credential })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await update({ sourceType: 'repository', defaultBranch: 'main' })
    const [stored] = await database.transaction(tx => tx.rows('SELECT git_credential_ciphertext FROM market_sources'))
    expect(stored).toEqual({ git_credential_ciphertext: null })
    await expect(market.officialCredential(actor, source)).rejects.toMatchObject(required)
    await expect(update({ credential })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(update({ sourceType: 'official' })).rejects.toMatchObject(required)
    await update({ sourceType: 'official', credential })
    expect(await market.officialCredential(actor, source)).toEqual(credential)
  })

  test('preserves imported entries without credentials until an administrator provisions them', async t => {
    const { database, market } = await fixture(t)
    await database.transaction(tx => tx.run(`INSERT INTO market_sources (source_code, kind, source_type, name, git_provider, repo_url)
      VALUES ($1, 'skill', 'official', $2, $3, $4)`, [source.sourceCode, source.name, source.gitProvider, source.repoUrl]))
    await expect(market.deleteSource(actor, source.sourceCode)).rejects.toMatchObject(cannotDelete)
    expect(await market.updateSource(actor, source.sourceCode, { name: '旧来源' }, 'allSources')).toMatchObject({ credentialConfigured: false })
    await expect(managedMarketSource(database, 'skill')).rejects.toMatchObject(required)
    await market.updateSource(actor, source.sourceCode, { credential }, 'allSources')
    expect(await market.officialCredential(actor, source)).toEqual(credential)
  })

  test('both external and official system plugin snapshots lock the official plugin binding', async t => {
    const { database, market } = await fixture(t)
    await market.createSource(actor, { ...plugin, credential })
    const rebind = (repoUrl: string) => market.updateSource(actor, plugin.sourceCode, { repoUrl, credential }, 'allSources')
    await database.transaction(tx => tx.run(`INSERT INTO managed_package_installations
      (package_kind, scope_type, package_code, source, installed_at, installation_metadata)
      VALUES ('plugin', 'system', 'example', 'system', $1, $2::jsonb)`, [new Date(), JSON.stringify({ sourceType: 'repository' })]))
    const other = 'https://git.example.org/team/other'
    await expect(rebind(other)).rejects.toMatchObject(locked)
    await database.transaction(tx => tx.run(`UPDATE managed_package_installations SET installation_metadata=$1::jsonb
      WHERE package_kind='plugin' AND source='system'`, [JSON.stringify({ sourceType: 'official' })]))
    await expect(rebind(other)).rejects.toMatchObject(locked)
  })

  test('locks the official skill binding for pending cleanups from both external and managed sources', async t => {
    const { database, market } = await fixture(t)
    await market.createSource(actor, { ...source, credential })
    await database.transaction(async tx => {
      await lockInstallCatalog(tx)
      await insertGitOperation(tx, { ownerUserId: actor.userId, scopeType: 'user', scopeId: actor.userId, skillKey: 'repo_42',
        kind: 'cleanup', source: 'repository', sourceCommit: null, versionNumber: null, releaseRequestId: null,
        oldPath: 'users/author/repo_42/old/repo_42', targetPath: null, payload: {} })
    })
    // Old replacement cleanups stored the incoming source even when removing an official directory.
    const setLegacyPayload = (payload: object) => database.transaction(tx => tx.run(
      "UPDATE package_install_git_operations SET payload = $1::jsonb WHERE package_kind='skill' AND status = 'pending'", [JSON.stringify(payload)]
    ))
    await setLegacyPayload({ oldSkillKey: 'managed_42' })
    expect(await market.sources(actor, 'skill', true, true)).toMatchObject([{ skillCount: 0, deletionBlocker: 'official' }])
    await expect(market.deleteSource(actor, source.sourceCode)).rejects.toMatchObject(cannotDelete)
    const rebind = () => market.updateSource(actor, source.sourceCode,
      { repoUrl: 'https://git.example.org/team/other', credential }, 'allSources')
    await expect(rebind()).rejects.toMatchObject(locked)
    await setLegacyPayload({})
    await expect(rebind()).rejects.toMatchObject(locked)
    await database.transaction(tx => tx.run(
      "UPDATE package_install_git_operations SET status='complete' WHERE package_kind='skill' AND status='pending'"))
    await expect(rebind()).resolves.toMatchObject({ repoUrl: 'https://git.example.org/team/other' })
    expect(await market.sources(actor, 'skill', true, true)).toMatchObject([{ deletionBlocker: 'official' }])
    await expect(market.deleteSource(actor, source.sourceCode)).rejects.toMatchObject(cannotDelete)
  })
})
