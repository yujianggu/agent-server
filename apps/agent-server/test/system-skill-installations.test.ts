import { randomUUID } from 'node:crypto'
import { isBuiltin } from 'node:module'
import { expect, test } from 'vitest'
import { auditDatabase } from '../src/adapters/persistence/audit-transaction.js'
import { Store } from '../src/adapters/persistence/index.js'
import { initialize } from '../src/adapters/persistence/initialize.js'
import { openPgliteConnection } from '../src/adapters/persistence/postgres-connections.js'
import { openSqliteConnection } from '../src/adapters/persistence/sqlite-connection.js'
import { ManagedSkillRepository } from '../src/modules/managed-skills/repository.js'

for (const engine of ['postgres', 'sqlite'] as const) {
  if (engine === 'sqlite' && !isBuiltin('node:sqlite')) continue
  test(engine + ' never seeds skills and excludes legacy placeholders from both lists', async t => {
    const raw = engine === 'sqlite' ? await openSqliteConnection(':memory:') : await openPgliteConnection()
    t.onTestFinished(() => raw.close())
    const database = auditDatabase(raw)
    const actor = { userId: 'member' }
    const store = new Store(database)
    const repository = new ManagedSkillRepository(database)
    const rows = () => database.transaction(tx => tx.rows(
      "SELECT package_code FROM managed_package_installations WHERE package_kind='skill' ORDER BY package_code"))
    await initialize(raw, engine)
    await initialize(raw, engine)
    expect(await rows()).toEqual([])
    await store.ensureLocalActor(actor)
    await database.transaction(async tx => {
      for (const code of ['skill-creator', 'skill-installer']) {
        await tx.run(`INSERT INTO managed_package_installations (package_kind, scope_type, package_code, source, installed_at)
          VALUES ('skill', 'system', $1, 'system', now())`, [code])
      }
    })
    await initialize(raw, engine)
    expect(await rows()).toEqual([{ package_code: 'skill-creator' }, { package_code: 'skill-installer' }])
    expect(await store.listSystemSkillInstallations(actor)).toEqual([])
    expect(await repository.effectiveInstallations(actor)).toEqual({ items: [] })

    const id = 'skill-creator'
    const { id: projectId } = await store.projectManagement.create(actor, randomUUID(), {
      name: '测试项目', description: '', icon: 'folder',
    })
    await repository.create(actor, { id, name: '自定义技能', summary: '测试同名安装' })
    await repository.createVersion(actor, id, { commit: 'a'.repeat(40) })
    await repository.install(actor, id, { source: 'mine', version: 1 })
    await repository.install(actor, id, { source: 'mine', version: 1 }, undefined, projectId)
    await initialize(raw, engine)
    const effective = async () => (await repository.effectiveInstallations(actor, projectId)).items
    expect(await effective()).toMatchObject([{ skillCode: id, scope: 'project', projectId }])
    await repository.uninstall(actor, id, projectId)
    expect(await effective()).toMatchObject([{ skillCode: id, scope: 'user' }])
    await repository.uninstall(actor, id)
    expect(await effective()).toEqual([])
  })
}
