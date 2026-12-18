import { randomBytes } from 'node:crypto'
import { isBuiltin } from 'node:module'
import { expect, test, vi } from 'vitest'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { insertOfficialMarketSources } from './official-market-fixture.js'
import { Store } from '../src/adapters/persistence/index.js'
import { ManagedPluginRepository } from '../src/modules/managed-plugins/repository.js'
import { ManagedSkillRepository } from '../src/modules/managed-skills/repository.js'

const author = { userId: 'plugin-author' }
const member = { userId: 'plugin-member' }
const outsider = { userId: 'plugin-outsider' }
const plugin = { id: 'weekly-review', name: '周报整理', summary: '整理工作周报。' }
const first = { commit: '1'.repeat(40), packageVersion: '1.0.0', packageDigest: 'a'.repeat(64) }
const second = { ...first, commit: '2'.repeat(40), packageVersion: '1.1.0', packageDigest: 'b'.repeat(64) }
const firstMarketCommit = '3'.repeat(40)
const secondMarketCommit = '4'.repeat(40)
const engines = [
  { engine: 'postgres', databaseUrl: undefined },
  ...(isBuiltin('node:sqlite') ? [{ engine: 'sqlite', databaseUrl: 'sqlite::memory:' } as const] : []),
] as const

test.for(engines)('scopes plugin identities, version metadata and installations on $engine', async ({ databaseUrl }, t) => {
  const database = await openDatabase({ databaseUrl })
  const store = new Store(database)
  t.onTestFinished(() => store.close())
  const skills = new ManagedSkillRepository(database)
  const plugins = new ManagedPluginRepository(database)
  for (const actor of [author, member, outsider]) await store.ensureLocalActor(actor)
  await database.transaction(tx => tx.run('UPDATE users SET username = $1, display_name = $2 WHERE user_id = $3',
    ['weekly.reviewer', '审核人', author.userId]))
  const skill = await skills.create(author, plugin)
  const owned = await plugins.create(author, plugin)
  expect(owned).toMatchObject({
    id: plugin.id, draftBranch: skill.draftBranch, draftPath: skill.draftPath.replace(/^skills\//, 'plugins/'),
    marketPath: `plugins/${plugin.id}`,
  })
  expect(owned.draftPath).toBe('plugins/weekly.reviewer/weekly-review')
  await database.transaction(tx => tx.run('UPDATE users SET display_name = $1 WHERE user_id = $2', ['新审核人', author.userId]))
  expect((await plugins.owned(author, plugin.id)).draftPath).toBe(owned.draftPath)
  const other = await plugins.create(outsider, plugin)
  expect(other.workId).not.toBe(owned.workId)
  await expect(plugins.create(author, plugin)).rejects.toMatchObject({ code: 'PLUGIN_ID_TAKEN' })
  await plugins.remove(outsider, plugin.id, other.workId)
  const replacement = await plugins.create(outsider, plugin)
  expect(replacement.workId).not.toBe(other.workId)
  await expect(plugins.remove(outsider, plugin.id, other.workId)).rejects.toMatchObject({ code: 'SKILL_WORK_CHANGED' })
  await expect(plugins.owned(member, plugin.id)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(plugins.install(member, plugin.id, { source: 'mine', version: 1 })).rejects.toMatchObject({ code: 'NOT_FOUND' })

  const v1 = await plugins.createVersion(author, plugin.id, first)
  expect(v1).toMatchObject({ version: 1, packageVersion: first.packageVersion, packageDigest: first.packageDigest })
  expect(await plugins.createVersion(author, plugin.id, first)).toEqual(v1)
  vi.stubEnv('AGENT_MARKET_TOKEN_KEY', randomBytes(32).toString('base64url'))
  t.onTestFinished(() => { vi.unstubAllEnvs() })
  await database.transaction(tx => tx.run("UPDATE users SET platform_role = 'admin' WHERE user_id = $1", [author.userId]))
  await store.market.createSource(author, {
    credential: { username: 'service-user', token: randomBytes(28).toString('hex') },
    sourceCode: 'local-official', sourceType: 'official', name: '官方插件', kind: 'plugin', sortOrder: 0, enabled: true,
    repoUrl: 'https://git.example.org/team/plugins', gitProvider: 'gitlab', defaultBranch: null,
  })
  await plugins.install(author, plugin.id, { source: 'mine', version: 1 })
  const release1 = { version: 1, categoryId: 'office', requestId: 'release-1' }
  const publish = await plugins.publish(author, plugin.id, release1, async () => firstMarketCommit)
  expect(publish).toMatchObject({ packageVersion: first.packageVersion, packageDigest: first.packageDigest })
  await expect(plugins.install(author, plugin.id, { source: 'market', version: 1 })).rejects.toMatchObject({
    status: 409, details: { skillReplacement: {
      skillCode: plugin.id, project: null, currentSource: 'mine', currentVersion: 1, currentSourceInfo: null,
      targetSource: 'market', targetVersion: 1, targetSourceInfo: { sourceCode: 'local-official', sourceName: '官方插件' },
    } },
  })
  expect(await plugins.publish(author, plugin.id, release1, async () => { throw new Error('duplicate mirror') })).toEqual(publish)
  expect((await plugins.market(outsider, plugin.id)).installation).toBeNull()
  expect(await plugins.catalog(member, { limit: 10 })).toMatchObject({ items: [{ publication: publish }] })
  const installed = await plugins.install(member, plugin.id, { source: 'market', version: 1 })
  expect(installed).toMatchObject({ commit: firstMarketCommit, packageVersion: first.packageVersion, packageDigest: first.packageDigest })
  expect(await plugins.installation(outsider, plugin.id)).toBeNull()

  const release2 = { ...release1, version: 2, requestId: 'release-2' }
  const v2 = await plugins.createVersion(author, plugin.id, { ...second, packageVersion: first.packageVersion })
  expect(v2.version).toBe(2)
  expect(await plugins.createVersion(author, plugin.id, first)).toMatchObject({ version: 1 })
  expect(await plugins.versions(author, plugin.id)).toHaveLength(2)
  expect(await skills.versions(author, plugin.id)).toEqual([])
  await expect(plugins.publish(author, plugin.id, release2, async () => secondMarketCommit)).rejects.toMatchObject({ code: 'SKILL_INSTALL_REQUIRED' })
  await plugins.install(author, plugin.id, { source: 'mine', version: 2 })
  await expect(plugins.publish(author, plugin.id, release2, async () => { throw new Error('mirror failed') })).rejects.toThrow('mirror failed')
  expect((await plugins.market(member, plugin.id)).publication).toEqual(publish)
  await plugins.publish(author, plugin.id, release2, async () => secondMarketCommit)
  expect(await plugins.installation(member, plugin.id)).toEqual(installed)
  await expect(plugins.install(member, plugin.id, { source: 'market', version: 1 }))
    .rejects.toMatchObject({ code: 'PLUGIN_VERSION_CHANGED' })
  await expect(store.market.deleteSource(author, 'local-official')).rejects.toMatchObject({ code: 'MARKET_OFFICIAL_SOURCE_DELETE_FORBIDDEN' })
  await expect(store.market.updateSource(author, 'local-official', { kind: 'skill' }, 'allSources'))
    .rejects.toMatchObject({ code: 'MARKET_SOURCE_KIND_LOCKED' })
  await plugins.unlist(author, plugin.id)
  await expect(store.market.deleteSource(author, 'local-official')).rejects.toMatchObject({ code: 'MARKET_OFFICIAL_SOURCE_DELETE_FORBIDDEN' })
  await expect(plugins.install(member, plugin.id, { source: 'market', version: 2 })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(await plugins.installation(member, plugin.id)).toEqual(installed)
  await plugins.archive(author, plugin.id, owned.workId!)
  expect(await plugins.mine(author)).toEqual([])
  expect(await plugins.mine(author, true)).toMatchObject([{ workId: owned.workId }])
  expect(await plugins.installation(member, plugin.id)).toEqual(installed)
  await plugins.restore(author, plugin.id, owned.workId!)
  expect(await plugins.publication(author, plugin.id)).toMatchObject({ status: 'unlisted' })
  await plugins.uninstall(member, plugin.id)
  expect(await plugins.installations(member)).toEqual([])
})

test.for(engines)('keeps same-code releases and installs isolated in shared storage on $engine', async ({ databaseUrl }, t) => {
  const database = await openDatabase({ databaseUrl })
  const store = new Store(database)
  t.onTestFinished(() => store.close())
  for (const actor of [author, member]) await store.ensureLocalActor(actor)
  await insertOfficialMarketSources(database)
  const skills = new ManagedSkillRepository(database)
  const plugins = new ManagedPluginRepository(database)
  const skill = { ...plugin, name: '周报技能' }
  const skillRow = await skills.create(author, skill)
  const pluginRow = await plugins.create(author, plugin)
  expect(skillRow.workId).not.toBe(pluginRow.workId)
  expect(await skills.mine(author)).toMatchObject([{ name: skill.name }])
  expect(await plugins.mine(author)).toMatchObject([{ name: plugin.name }])

  await skills.createVersion(author, skill.id, { commit: second.commit })
  await plugins.createVersion(author, plugin.id, first)
  const release = { version: 1, categoryId: 'office', requestId: 'shared-request' }
  for (const [repository, commit] of [[skills, firstMarketCommit], [plugins, secondMarketCommit]] as const) {
    await repository.install(author, skill.id, { source: 'mine', version: 1 })
    await repository.publish(author, skill.id, release, async () => commit)
    await repository.install(member, skill.id, { source: 'market', version: 1 })
  }
  expect(await skills.installations(member)).toMatchObject([{ commit: firstMarketCommit }])
  expect(await plugins.installations(member)).toMatchObject([{ commit: secondMarketCommit, packageDigest: first.packageDigest }])
  expect(await database.transaction(tx => tx.rows(`SELECT package_kind, package_code FROM managed_package_installations
    WHERE user_id = $1 ORDER BY package_kind`, [member.userId]))).toEqual([
    { package_kind: 'plugin', package_code: plugin.id }, { package_kind: 'skill', package_code: skill.id },
  ])
  await plugins.unlist(author, plugin.id)
  await plugins.uninstall(member, plugin.id)
  expect(await plugins.installations(member)).toEqual([])
  expect(await skills.publication(author, skill.id)).toMatchObject({ status: 'published', commit: firstMarketCommit })
  expect(await skills.installations(member)).toMatchObject([{ commit: firstMarketCommit }])
})
