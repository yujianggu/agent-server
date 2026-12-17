import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { isBuiltin } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type TestContext } from 'vitest'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { Store } from '../src/adapters/persistence/index.js'
import { codexSkillLocation } from '../src/adapters/providers/codex/skill-location.js'
import { markSkillChange } from '../src/modules/managed-skills/resource-changes.js'
import { SkillChangeMarker } from '../src/modules/managed-skills/skill-change-marker.js'

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'skill-marker-'))
  const db = await openDatabase(isBuiltin('node:sqlite') ? { databaseUrl: 'sqlite::memory:' } : {})
  t.onTestFinished(async () => {
    await db.close()
    await rm(dir, { recursive: true, force: true })
  })
  const owner = 'owner'
  await new Store(db).ensureLocalActor({ userId: owner })
  const change = () => db.transaction(async tx => {
    await markSkillChange(tx, owner)
    const [row] = await tx.rows<{ change_token: string }>("SELECT change_token FROM user_resource_changes WHERE resource_type='skill'")
    return row!.change_token
  })
  const location = async (project: string) => {
    const workspace = join(dir, project)
    await mkdir(workspace, { mode: 0o700 })
    return codexSkillLocation(workspace)
  }
  return { db, owner, dir, location, change, marker: new SkillChangeMarker(db) }
}

test('a user token advances each physical project or environment independently, without touching Git', async t => {
  const { db, change, location, marker, owner } = await fixture(t)
  const personal = await location('personal')
  const project = await location('project')
  const other = await location('another-environment')
  expect(await marker.check(personal, null)).toBe(false)
  const first = await change()
  expect(await marker.check(personal, first)).toBe(true)
  await expect(readdir(personal.directory)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await marker.acknowledge(personal, owner, first)).toBe(true)
  expect(await marker.check(personal, first)).toBe(false)
  expect(await new SkillChangeMarker(db).check(personal, first)).toBe(false)
  expect(await marker.check(project, first)).toBe(true)
  expect(await marker.check(other, first)).toBe(true)
  expect(await marker.acknowledge(project, owner, first)).toBe(true)
  const file = join(project.directory, '.change-token')
  expect(await readFile(file, 'utf8')).toBe(first)
  const second = await change()
  expect(await marker.acknowledge(project, owner, second)).toBe(true)
  expect(await marker.check(personal, second)).toBe(true)
  expect(await marker.acknowledge(project, owner, first)).toBe(false)
  expect(await marker.acknowledge(project, owner, null)).toBe(false)
  expect(await marker.check(project, second)).toBe(false)
  expect(await marker.check(project, null)).toBe(true)
  await db.transaction(tx => tx.run('DELETE FROM user_resource_changes'))
  expect(await marker.acknowledge(project, owner, null)).toBe(true)
  expect(await marker.check(project, null)).toBe(false)
  expect(await readdir(project.directory)).toEqual([])
})

test('corruption, another writer and lost directories invalidate cached comparisons', async t => {
  const { db, owner, change, location, marker } = await fixture(t)
  const project = await location('project')
  const token = await change()
  const other = new SkillChangeMarker(db)
  await marker.acknowledge(project, owner, token)
  expect(await marker.check(project, token)).toBe(false)
  expect(await marker.check(project, token)).toBe(false)
  const file = join(project.directory, '.change-token')
  await writeFile(file, '{')
  expect(await marker.check(project, token)).toBe(true)
  expect(await marker.check(project, null)).toBe(true)
  await expect(other.acknowledge(project, owner, token)).rejects.toThrow()
  await rm(file)
  await other.acknowledge(project, owner, token)
  expect(await marker.check(project, token)).toBe(false)
  const second = await change()
  expect(await marker.check(project, second)).toBe(true)
  await other.acknowledge(project, owner, second)
  expect(await marker.check(project, second)).toBe(false)
  await rm(project.directory, { recursive: true })
  expect(await marker.check(project, second)).toBe(true)
})

test('redirected marker, parent or skills directory cannot read or replace files outside the project', async t => {
  const { dir, change, location, marker, owner } = await fixture(t)
  const project = await location('project')
  const token = await change()
  const root = join(dir, 'project', '.agents')
  const outside = join(dir, 'outside')
  await mkdir(outside)
  for (const path of [root, project.directory, join(project.directory, '.change-token')]) {
    await symlink(outside, path)
    await expect(marker.check(project, token)).rejects.toThrow()
    await expect(marker.acknowledge(project, owner, token)).rejects.toThrow()
    await rm(path)
    if (!path.endsWith('.change-token')) await mkdir(path, { mode: 0o700 })
  }
  expect(await readdir(outside)).toEqual([])
})

test('a stale concurrent confirmation never consumes a newer change', async t => {
  const { marker, owner, location, change } = await fixture(t)
  const project = await location('project')
  const old = await change()
  const [, latest] = await Promise.all([marker.acknowledge(project, owner, old), change()])
  expect(await marker.check(project, latest)).toBe(true)
  expect(await Promise.all([marker.acknowledge(project, owner, latest), marker.acknowledge(project, owner, old)])).toEqual([true, false])
  expect(await marker.check(project, latest)).toBe(false)
  expect(await marker.acknowledge(project, 'missing', null)).toBe(false)
  expect(await readdir(project.directory)).toEqual(['.change-token'])
})

test('an unrelated project file named .change-token is never claimed or removed', async t => {
  const { marker, owner, location, change } = await fixture(t)
  const project = await location('foreign')
  await project.ensureDirectory(true)
  const file = join(project.directory, '.change-token')
  await writeFile(file, 'my-data', { mode: 0o600 })
  expect(await marker.check(project, null)).toBe(true)
  await expect(marker.acknowledge(project, owner, null)).rejects.toThrow()
  await expect(marker.acknowledge(project, owner, await change())).rejects.toThrow()
  expect(await readFile(file, 'utf8')).toBe('my-data')
  expect(await readdir(project.directory)).toEqual(['.change-token'])
})
