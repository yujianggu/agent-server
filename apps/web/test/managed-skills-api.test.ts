import { afterEach, expect, test, vi } from 'vitest'
import { managedSkillsApi } from '../src/features/plugins/managed-skills-api'
import { managedPluginsApi } from '../src/features/plugins/managed-plugins-api'

afterEach(() => vi.unstubAllGlobals())

const id = 'release-check'
const workId = '9007199254740997'
const input = { name: '检查发布', summary: '核验工作区' }

test.each([['skills', managedSkillsApi, 'X-Skill-Id'], ['plugins', managedPluginsApi, 'X-Plugin-Id']] as const)(
  '%s author mutations bind to the work ID, including retrying an installation', async (root, api, header) => {
  const failure = new Error('request captured')
  const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(failure)
  vi.stubGlobal('fetch', fetch)
  const approval = { commit: 'a'.repeat(40) }
  const requests = [
    api.update(id, input, workId),
    api.saveSources(id, { baseCommit: null, files: [], directories: [] }, workId),
    api.makeVersion(id, approval, workId),
    api.publish(id, { version: 1, categoryId: 'office', requestId: '123' }, workId),
    api.unlist(id, workId),
    api.install(id, { source: 'mine', approval }, undefined, workId),
    api.install(id, { source: 'mine', version: 1, replacementToken: 'c'.repeat(64) }, '521', workId),
    api.archive(id, workId),
    api.restore(id, workId),
    api.remove(id, workId),
  ]
  for (const result of await Promise.allSettled(requests)) expect(result).toMatchObject({ status: 'rejected', reason: failure })
  expect(fetch.mock.calls).toHaveLength(requests.length)
  for (const [, options] of fetch.mock.calls) expect(new Headers(options?.headers).get(header)).toBe(workId)
  expect(fetch.mock.calls.slice(-3).map(([url, options]) => [url, options?.method])).toEqual([
    [`/api/v1/${root}/release-check/archive`, 'POST'], [`/api/v1/${root}/release-check/restore`, 'POST'],
    [`/api/v1/${root}/release-check`, 'DELETE'],
  ])
})

test('author writes fail closed without a work ID, while market installs do not need one', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(new Error('request captured'))
  vi.stubGlobal('fetch', fetch)
  await expect(async () => managedSkillsApi.remove(id, undefined)).rejects.toThrow()
  await expect(async () => managedPluginsApi.remove(id, undefined)).rejects.toThrow()
  expect(fetch).not.toHaveBeenCalled()
  await Promise.allSettled([managedPluginsApi.install(id, { source: 'market', version: 2 }),
    managedSkillsApi.install(id, { source: 'market', version: 2 })])
  expect(fetch.mock.calls).toHaveLength(2)
  for (const [, options] of fetch.mock.calls) expect(new Headers(options?.headers).has('X-Plugin-Id')).toBe(false)
  for (const [, options] of fetch.mock.calls) expect(new Headers(options?.headers).has('X-Skill-Id')).toBe(false)
})

test('archived skills load separately from working and deleting copies', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () =>
    Response.json({ success: true, data: { items: [{ id, workId, ...input }] } }))
  vi.stubGlobal('fetch', fetch)
  await managedSkillsApi.mine()
  const result = await managedSkillsApi.archived()
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/api/v1/skills/mine', '/api/v1/skills/mine?archived=true'])
  expect(result.items[0]?.workId).toBe(workId)
})

test('creation and project detail carry the work ID and counts returned by the server', async () => {
  const skill = { id, workId, ...input }
  const usage = { users: 1, projects: 2, pending: true }
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ success: true, data: skill }))
    .mockResolvedValueOnce(Response.json({ success: true, data: { skill, usage, versions: [], published: null, installation: null } }))
  vi.stubGlobal('fetch', fetch)
  expect(await managedSkillsApi.create({ id, ...input })).toEqual(skill)
  expect(await managedSkillsApi.detail(id, undefined, '525')).toMatchObject({ skill, usage })
  expect(fetch.mock.calls[1]?.[0]).toBe('/api/v1/skills/release-check/detail?projectId=525')
  for (const [, options] of fetch.mock.calls) expect(new Headers(options?.headers).has('X-Skill-Id')).toBe(false)
})

test('reading or removing an installed version needs the snapshot and scope, independent of author access', async () => {
  const commit = 'a'.repeat(40)
  const installation = { source: 'mine' as const, skill: { id, ...input }, commit, version: 2,
    projectId: '525', installedAt: '2026-01-01T00:00:00Z' }
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ success: true, data: { items: [installation] } }))
    .mockResolvedValueOnce(Response.json({ success: true, data: { commit, files: [], directories: [] } }))
    .mockResolvedValueOnce(Response.json({ success: true, data: { id } }))
  vi.stubGlobal('fetch', fetch)
  const { items } = await managedSkillsApi.installations(undefined, '525')
  await managedSkillsApi.sources(id, { view: 'installed', version: items[0]!.version, projectId: '525' })
  await managedSkillsApi.uninstall(id, items[0]!, '525')
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/api/v1/skills/installations?projectId=525',
    '/api/v1/skills/release-check/sources?view=installed&projectId=525&version=2',
    '/api/v1/skills/release-check/installation?projectId=525'])
  expect(JSON.parse(String(fetch.mock.calls[2]?.[1]?.body))).toEqual({ expectedSource: 'mine', expectedCommit: commit })
  for (const [, options] of fetch.mock.calls) expect(new Headers(options?.headers).has('X-Skill-Id')).toBe(false)
})

test('trial package reads preserve Git identity and surface stale work errors', async () => {
  const commit = 'b'.repeat(40)
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(new Response('zip'))
    .mockResolvedValueOnce(Response.json({ success: false, error: {
      requestId: 'check', code: 'SKILL_WORK_CHANGED', message: '作品已变更',
    } }, { status: 409 }))
  vi.stubGlobal('fetch', fetch)
  expect(await (await managedSkillsApi.trialPackage(id, commit)).text()).toBe('zip')
  expect(fetch.mock.calls[0]?.[0]).toBe('/api/v1/skills/release-check/trial-package?commit=' + commit)
  await expect(managedSkillsApi.trialPackage(id, commit)).rejects.toMatchObject({ status: 409, code: 'SKILL_WORK_CHANGED' })
})

test('distribution and installed directories keep their independent scopes and filters', async () => {
  const signal = new AbortController().signal
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () =>
    Response.json({ success: true, data: { items: [], categories: [], nextCursor: null } }))
  vi.stubGlobal('fetch', fetch)
  await managedSkillsApi.projectInstallations(signal)
  await managedSkillsApi.systemInstallations(signal)
  await managedSkillsApi.marketCategories(signal)
  await managedSkillsApi.catalog({ projectId: '525', q: 'notes', category: 'team', cursor: 'a+b' }, signal)
  await managedPluginsApi.catalog({}, signal)
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    '/api/v1/skills/installations?scope=project', '/api/v1/skills/installations?scope=system',
    '/api/v1/skills/market/categories', '/api/v1/skills/market?limit=24&projectId=525&q=notes&category=team&cursor=a%2Bb',
    '/api/v1/plugins/market?limit=24',
  ])
  for (const [, options] of fetch.mock.calls) expect(options?.signal).toBe(signal)
})

test.each([['skills', managedSkillsApi, 'X-Skill-Id'], ['plugins', managedPluginsApi, 'X-Plugin-Id']] as const)(
  '%s publication operations keep author identity, cancellation and unlisting separate', async (root, api, header) => {
    const input = { requestId: crypto.randomUUID(), categoryId: 'office', version: 1 }
    const pending = { ...input, attemptCount: 0, nextAttemptAt: null, lastError: null, status: 'pending' }
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ success: true, data: null }))
      .mockResolvedValueOnce(Response.json({ success: true, data: pending }, { status: 202 }))
      .mockResolvedValueOnce(Response.json({ success: true, data: { ...pending, status: 'cancelled' } }))
      .mockResolvedValueOnce(Response.json({ success: true, data: { id } }))
    vi.stubGlobal('fetch', fetch)
    const signal = new AbortController().signal
    expect(() => api.publicationOperation(id, undefined)).toThrow()
    expect(await api.publicationOperation(id, workId, signal)).toBeNull()
    expect(await api.startPublication(id, input, workId)).toEqual(pending)
    expect(await api.cancelPublication(id, input.requestId, workId)).toMatchObject({ status: 'cancelled' })
    await api.unlist(id, workId)
    const path = `/api/v1/${root}/${id}/publication-operation`
    expect(fetch.mock.calls.map(([url, init]) => [url, init?.method ?? 'GET', init?.body])).toEqual([
      [path, 'GET', undefined], [path, 'PUT', JSON.stringify(input)],
      [path, 'DELETE', JSON.stringify({ requestId: input.requestId })],
      [`/api/v1/${root}/${id}/publication`, 'DELETE', undefined],
    ])
    expect(fetch.mock.calls[0]?.[1]?.signal).toBe(signal)
    for (const [, init] of fetch.mock.calls) expect(new Headers(init?.headers).get(header)).toBe(workId)
  })
