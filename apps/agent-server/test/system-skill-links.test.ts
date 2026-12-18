import { lstat, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi, type TestContext } from 'vitest'
import { syncSystemLinks, systemLinksCurrent } from '../src/adapters/providers/codex/system-skill-links.js'

vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return { ...fs, symlink: vi.fn(fs.symlink) }
})

async function fixture(t: TestContext) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'system-links-')))
  t.onTestFinished(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'checkout')
  const home = join(base, 'codex')
  const directory = join(home, 'skills')
  const link = join(directory, 'agent-server-report')
  const cache = join(root, '.git', 'agent-server-skills')
  const state = join(root, '.git', 'agent-server-system')
  const inventory = join(state, 'installed.json')
  const snapshot = async (name: string) => {
    const path = join(cache, name.repeat(64))
    await mkdir(path, { recursive: true, mode: 0o700 })
    await writeFile(join(path, 'SKILL.md'), name, { mode: 0o400 })
    return path
  }
  const one = await snapshot('a')
  const two = await snapshot('b')
  const targets = (path?: string) => new Map(path ? [['report', path]] : [])
  const sync = (path?: string) => syncSystemLinks(root, directory, targets(path), new AbortController().signal)
  const current = (path?: string) => systemLinksCurrent(root, directory, targets(path))
  return { base, root, home, directory, inventory, state, one, two, link, sync, current }
}

test('installs once, repairs a missing link, updates and removes only its own shared link', async t => {
  const { directory, inventory, one, two, link, sync, current } = await fixture(t)
  expect(await current(one)).toBe(false)
  await sync(one)
  expect(await readdir(directory)).toEqual(['agent-server-report'])
  expect(await readlink(link)).toBe(one)
  expect((await lstat(inventory)).mode & 0o077).toBe(0)
  expect(await current(one)).toBe(true)
  const initial = await lstat(link)
  const receipt = await lstat(inventory)
  await sync(one)
  expect((await lstat(link)).ino).toBe(initial.ino)
  expect((await lstat(inventory)).ino).toBe(receipt.ino)
  await unlink(link)
  expect(await current(one)).toBe(false)
  await sync(one)
  expect(await readlink(link)).toBe(one)
  const host = join(directory, 'report')
  await mkdir(host)
  await writeFile(join(host, 'SKILL.md'), 'host')
  await sync(two)
  expect(await readlink(link)).toBe(two)
  expect(await current(one)).toBe(false)
  await sync()
  expect(await current()).toBe(true)
  expect(await readdir(directory)).toEqual(['report'])
  expect(await readFile(join(host, 'SKILL.md'), 'utf8')).toBe('host')
  expect(await readFile(join(two, 'SKILL.md'), 'utf8')).toBe('b')
})

test('never claims an existing host entry, even when it is an identical symlink', async t => {
  const { directory, link, one, sync, current } = await fixture(t)
  await mkdir(directory, { recursive: true })
  await symlink(one, link)
  await expect(sync(one)).rejects.toThrow()
  expect(await current(one)).toBe(false)
  await expect(sync()).rejects.toThrow()
  expect(await readlink(link)).toBe(one)
  await unlink(link)
  await writeFile(link, 'native')
  await expect(sync(one)).rejects.toThrow()
  expect(await readFile(link, 'utf8')).toBe('native')
})

test('rejects a redirected link and never follows it during cleanup', async t => {
  const { one, two, link, sync, current } = await fixture(t)
  await sync(one)
  await unlink(link)
  await symlink(two, link)
  expect(await current(one)).toBe(false)
  await expect(sync()).rejects.toThrow()
  await expect(sync(two)).rejects.toThrow()
  expect(await readlink(link)).toBe(two)
})

test('recovers interrupted writes using only the new authorized targets', async t => {
  const { root, directory, link, one, two, sync, current } = await fixture(t)
  const abort = new AbortController()
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  vi.mocked(symlink).mockImplementationOnce(async (...args) => {
    await actual.symlink(...args)
    abort.abort()
  })
  const pins = new Map([['report', one], ['travel', two]])
  await expect(syncSystemLinks(root, directory, pins, abort.signal)).rejects.toThrow()
  expect(await current(one)).toBe(false)
  await sync(two)
  expect(await current(two)).toBe(true)
  expect(await readdir(directory)).toEqual(['agent-server-report'])
  expect(await readlink(link)).toBe(two)
})

test('requires an intact private receipt bound to the same physical directory', async t => {
  const { one, link, inventory, directory, sync, current } = await fixture(t)
  await sync(one)
  await rename(directory, directory + '-old')
  await mkdir(directory)
  await symlink(one, link)
  expect(await current(one)).toBe(false)
  await expect(sync()).rejects.toThrow()
  expect(await readlink(link)).toBe(one)
  await rename(inventory, inventory + '-old')
  await symlink(inventory + '-old', inventory)
  await expect(sync()).rejects.toThrow()
})

test('rejects unexpected snapshot paths, unsafe state folders and symlinked Codex homes', async t => {
  const { base, state, one, directory, home, sync, current } = await fixture(t)
  await expect(sync(base)).rejects.toThrow()
  await symlink(base, home)
  await expect(sync(one)).rejects.toThrow()
  expect(await current(one)).toBe(false)
  await unlink(home)
  await rename(state, state + '-old')
  await symlink(base, state)
  await expect(sync(one)).rejects.toThrow()
  await expect(lstat(directory)).rejects.toMatchObject({ code: 'ENOENT' })
})

test('does not create a checkout or Codex home with no system skills', async t => {
  const { root, home, sync, current } = await fixture(t)
  await rm(root, { recursive: true })
  await sync()
  expect(await current()).toBe(true)
  for (const path of [root, home]) await expect(lstat(path)).rejects.toMatchObject({ code: 'ENOENT' })
})

test('stores unusual names inside the shared directory and fails closed after a redirected entry', async t => {
  const { root, directory, one, two } = await fixture(t)
  const targets = new Map([['../' + '测'.repeat(200), one]])
  const sync = () => syncSystemLinks(root, directory, targets, new AbortController().signal)
  await sync()
  const [name] = await readdir(directory)
  expect(name).toMatch(/^agent-server-~[a-f0-9]{64}$/)
  const entry = join(one, 'SKILL.md')
  await unlink(entry)
  await symlink(join(two, 'SKILL.md'), entry)
  expect(await systemLinksCurrent(root, directory, targets)).toBe(false)
  await expect(sync()).rejects.toThrow()
  await syncSystemLinks(root, directory, new Map(), new AbortController().signal)
  expect(await readdir(directory)).toEqual([])
  expect(await readFile(join(two, 'SKILL.md'), 'utf8')).toBe('b')
})

test('rejects stale shared links after changing the checkout, including before the new clone exists', async t => {
  const { root, base, directory, link, sync, one } = await fixture(t)
  await sync(one)
  const next = join(base, 'next')
  const check = async () => {
    expect(await systemLinksCurrent(next, directory, new Map())).toBe(false)
    await expect(syncSystemLinks(next, directory, new Map(), new AbortController().signal)).rejects.toThrow()
    expect(await readlink(link)).toBe(one)
  }
  await check()
  await expect(lstat(next)).rejects.toMatchObject({ code: 'ENOENT' })
  await mkdir(join(next, '.git', 'agent-server-system'), { recursive: true, mode: 0o700 })
  await rm(root, { recursive: true })
  await check()
  expect(await readdir(join(next, '.git', 'agent-server-system'))).toEqual([])
})

test('a private receipt cannot authorize unrelated shared links or suppress native skills', async t => {
  const { base, directory, one, link, sync, current } = await fixture(t)
  await sync(one)
  const extra = join(directory, 'agent-server-extra')
  const host = join(directory, 'agent-server-host')
  await symlink(join(base, 'native'), host)
  expect(await current(one)).toBe(true)
  const other = '../../old/.git/agent-server-skills/' + '7'.repeat(64)
  await symlink(other, extra)
  expect(await current(one)).toBe(false)
  await expect(sync()).rejects.toThrow()
  expect(await readlink(extra)).toBe(other)
  expect(await readlink(link)).toBe(one)
  expect(await readlink(host)).toBe(join(base, 'native'))
})
