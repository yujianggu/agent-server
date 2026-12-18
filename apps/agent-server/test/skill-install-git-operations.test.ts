import { isBuiltin } from 'node:module'
import { expect, test } from 'vitest'
import { schemaVersion } from '../schema/index.mjs'
import { auditDatabase } from '../src/adapters/persistence/audit-transaction.js'
import { initialize } from '../src/adapters/persistence/initialize.js'
import { openPgliteConnection } from '../src/adapters/persistence/postgres-connections.js'
import { openSqliteConnection } from '../src/adapters/persistence/sqlite-connection.js'
import { packageTransaction } from '../src/modules/managed-skills/records.js'
import { cancelGitOperation, scheduleGitRetry, finishGitOperation, getGitOperation, insertGitOperation, latestGitOperationId, lockInstallCatalog,
  latestIntent, pendingGitOperations, reservePath, type GitOperationInput } from '../src/adapters/persistence/skill-install-git-operations.js'

const engines = [
  { engine: 'postgres', open: openPgliteConnection },
  ...(isBuiltin('node:sqlite') ? [{ engine: 'sqlite', open: () => openSqliteConnection(':memory:') } as const] : []),
] as const

const install: GitOperationInput = {
  ownerUserId: 'user', scopeType: 'user', scopeId: 'user', skillKey: 'demo', kind: 'install',
  source: 'mine', sourceCommit: 'a'.repeat(40), versionNumber: 1, releaseRequestId: null, oldPath: null,
  targetPath: 'users/user/demo/v1/demo', payload: { prior: null },
}

test.for(engines)('retains numeric Git queue operations across restart ($engine)', async ({ engine, open }, t) => {
  const raw = await open()
  t.onTestFinished(() => raw.close())
  await initialize(raw, engine)
  const db = auditDatabase(raw)
  const put = (input: GitOperationInput) => db.transaction(async tx => {
    await lockInstallCatalog(tx)
    return insertGitOperation(tx, input)
  })
  await db.transaction(tx => tx.run("INSERT INTO users (user_id, display_name) VALUES ('user', 'Fixture user')"))
  const v1 = await put(install)
  expect(v1).toMatch(/^[1-9]\d*$/)
  const project = await put({ ...install, scopeType: 'project', scopeId: 'project' })
  const removed = await put({ ...install, kind: 'remove', targetPath: null })
  await initialize(raw, engine)
  expect(await db.transaction(tx => tx.rows('SELECT version FROM schema_migrations'))).toEqual([{ version: schemaVersion }])
  await db.transaction(async tx => {
    await lockInstallCatalog(tx)
    expect(await getGitOperation(tx, v1)).toMatchObject({ ...install, id: v1, status: 'superseded' })
    expect(await latestGitOperationId(tx, install)).toBe(removed)
    expect(await latestGitOperationId(tx, { ...install, scopeId: 'absent' })).toBeNull()
    expect(await getGitOperation(tx, project)).toMatchObject({ status: 'pending' })
    const pending = await pendingGitOperations(tx, 20)
    expect(pending).toHaveLength(3)
    expect(pending).toEqual(expect.arrayContaining([removed, project]))
    const cleanup = pending.find(id => id !== removed && id !== project)!
    expect(await getGitOperation(tx, cleanup)).toMatchObject({ kind: 'cleanup', oldPath: install.targetPath, targetPath: null })
    await scheduleGitRetry(tx, project, 'retry')
    await finishGitOperation(tx, removed)
    expect(await pendingGitOperations(tx, 20)).toEqual([cleanup])
    await cancelGitOperation(tx, project)
    expect(await getGitOperation(tx, project)).toMatchObject({ status: 'superseded' })
    const afterCancel = await pendingGitOperations(tx, 20)
    expect(afterCancel).toHaveLength(2)
    await cancelGitOperation(tx, project)
    expect(await pendingGitOperations(tx, 20)).toEqual(afterCancel)
    expect(await getGitOperation(tx, removed)).toMatchObject({ status: 'complete' })
    expect(await getGitOperation(tx, v1)).toMatchObject({ status: 'superseded' })
    expect(await getGitOperation(tx, '9223372036854775807')).toBeUndefined()
  })

  const race = { ...install, skillKey: 'example' }
  const simultaneous = await Promise.all([1, 2].map(versionNumber => put({ ...race, versionNumber })))
  await db.transaction(async tx => {
    const winner = await latestGitOperationId(tx, race)
    const states = await Promise.all(simultaneous.map(id => getGitOperation(tx, id)))
    expect(states.find(op => op?.id === winner)?.status).toBe('pending')
    expect(states.find(op => op?.id !== winner)?.status).toBe('superseded')
  })
})

test.for(engines)('isolates same-code Git intents, path leases and cleanup by package kind ($engine)', async ({ engine, open }, t) => {
  const raw = await open()
  t.onTestFinished(() => raw.close())
  await initialize(raw, engine)
  const db = auditDatabase(raw)
  const shared = { ...install, skillCode: 'demo', targetPath: 'user/mine/demo/v1' }
  await db.transaction(async tx => {
    await tx.run("INSERT INTO users (user_id, display_name) VALUES ('user', 'Fixture user')")
    await lockInstallCatalog(tx)
    const plugin = packageTransaction(tx, 'plugin')
    const skillId = await insertGitOperation(tx, shared)
    const pluginId = await insertGitOperation(plugin, shared)
    expect(pluginId).not.toBe(skillId)
    expect(await latestIntent(tx, shared, shared.skillCode)).toBe(skillId)
    expect(await latestGitOperationId(plugin, shared)).toBe(pluginId)
    expect(await pendingGitOperations(tx, 10)).toEqual([skillId])
    expect(await pendingGitOperations(plugin, 10)).toEqual([pluginId])
    expect(await getGitOperation(tx, pluginId)).toBeUndefined()
    expect(await getGitOperation(plugin, skillId)).toBeUndefined()
    const skillOp = await getGitOperation(tx, skillId)
    const pluginOp = await getGitOperation(plugin, pluginId)
    expect(await reservePath(tx, skillOp!, shared.targetPath, 'skill-lease')).toBe(true)
    expect(await reservePath(plugin, pluginOp!, shared.targetPath, 'plugin-lease')).toBe(true)
    await cancelGitOperation(tx, skillId)
    expect(await getGitOperation(plugin, pluginId)).toMatchObject({ status: 'pending' })
    const [cleanup] = await pendingGitOperations(tx, 10)
    expect(await getGitOperation(tx, cleanup!)).toMatchObject({ kind: 'cleanup', oldPath: shared.targetPath })
    expect(await pendingGitOperations(plugin, 10)).toEqual([])
  })
})
