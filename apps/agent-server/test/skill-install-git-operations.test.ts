import { isBuiltin } from 'node:module'
import { expect, test } from 'vitest'
import { schemaStatementsV51, schemaVersion } from '../schema/index.mjs'
import { auditDatabase } from '../src/adapters/persistence/audit-transaction.js'
import { initialize, initializeLegacySchemaToV59 } from '../src/adapters/persistence/initialize.js'
import { openPgliteConnection } from '../src/adapters/persistence/postgres-connections.js'
import { openSqliteConnection } from '../src/adapters/persistence/sqlite-connection.js'
import { cancelGitOperation, failGitOperation, finishGitOperation, getGitOperation, insertGitOperation, latestGitOperationId, lockInstallWorkspace,
  pendingGitOperations, type GitOperationInput } from '../src/adapters/persistence/skill-install-git-operations.js'

const engines = [
  { engine: 'postgres', open: openPgliteConnection },
  ...(isBuiltin('node:sqlite') ? [{ engine: 'sqlite', open: () => openSqliteConnection(':memory:') } as const] : []),
] as const

const install: GitOperationInput = {
  workspaceId: 'ws', ownerUserId: 'user', scopeType: 'user', scopeId: 'user', skillKey: 'demo', kind: 'install',
  source: 'mine', sourceCommit: 'a'.repeat(40), versionNumber: 1, releaseRequestId: null, oldPath: null,
  targetPath: 'workspaces/ws/users/user/demo/v1/demo', payload: { prior: null },
}

test.for(engines)('v51 adds the legacy Git queue by v59 ($engine)', async ({ engine, open }, t) => {
  const raw = await open()
  t.onTestFinished(() => raw.close())
  await raw.transaction(tx => tx.exec(schemaStatementsV51(engine).join('\n')))
  await initializeLegacySchemaToV59(raw, engine)
  await raw.transaction(async tx => {
    expect(await tx.rows('SELECT operation_id FROM skill_install_git_operations')).toEqual([])
    expect(await tx.rows('SELECT version FROM schema_migrations')).toEqual([{ version: 59 }])
  })
})

test.for(engines)('retains numeric Git queue operations across restart ($engine)', async ({ engine, open }, t) => {
  const raw = await open()
  t.onTestFinished(() => raw.close())
  await initialize(raw, engine)
  const db = auditDatabase(raw)
  await db.transaction(tx => tx.run("INSERT INTO workspaces (workspace_id) VALUES ('ws')"))
  const put = (input: GitOperationInput) => db.transaction(async tx => {
    await lockInstallWorkspace(tx, input.workspaceId)
    return insertGitOperation(tx, input)
  })
  await expect(put({ ...install, workspaceId: 'missing' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  const v1 = await put(install)
  expect(v1).toMatch(/^[1-9]\d*$/)
  const project = await put({ ...install, scopeType: 'project', scopeId: 'project' })
  const removed = await put({ ...install, kind: 'remove', targetPath: null })
  await initialize(raw, engine)
  expect(await db.transaction(tx => tx.rows('SELECT version FROM schema_migrations'))).toEqual([{ version: schemaVersion }])
  await db.transaction(async tx => {
    await lockInstallWorkspace(tx, 'ws')
    expect(await getGitOperation(tx, v1)).toMatchObject({ ...install, id: v1, status: 'superseded' })
    expect(await latestGitOperationId(tx, install)).toBe(removed)
    expect(await latestGitOperationId(tx, { ...install, scopeId: 'absent' })).toBeNull()
    expect(await getGitOperation(tx, project)).toMatchObject({ status: 'pending' })
    const pending = await pendingGitOperations(tx, 20)
    expect(pending).toHaveLength(3)
    expect(pending).toEqual(expect.arrayContaining([removed, project]))
    const cleanup = pending.find(id => id !== removed && id !== project)!
    expect(await getGitOperation(tx, cleanup)).toMatchObject({ kind: 'cleanup', oldPath: install.targetPath, targetPath: null })
    await failGitOperation(tx, project, 'retry')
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
