import { describe, expect, it, vi } from 'vitest'
import { createMultiBosConnector, type BosMount } from '../src/adapters/library/bos-mounts.js'

const actor = { workspaceId: 'workspace-a', userId: 'owner' }
const limited = { ...actor, userId: 'limited' }
const key = 'reports/说明.md'
const revisionHeaders = { etag: '"test-etag"', 'content-length': '3' }

function mount(id: string, fetch: typeof globalThis.fetch, options: Partial<BosMount['options']> = {}): BosMount {
  return {
    id, label: `挂载 ${id}`,
    options: {
      endpoint: 'https://bj.bcebos.com', bucket: `bucket-${id}`, prefix: 'reports/',
      accessKeyId: 'synthetic-key', secretAccessKey: 'synthetic-secret',
      authorize: candidate => candidate.workspaceId === actor.workspaceId,
      ...options, fetch,
    },
  }
}

function page(keys: string[], nextMarker?: string) {
  return Response.json({
    isTruncated: nextMarker !== undefined, ...(nextMarker ? { nextMarker } : {}),
    contents: keys.map(key => ({ key, eTag: 'test-etag', size: 3 })),
  })
}

describe('multiple BOS mounts', () => {
  it('qualifies colliding object names and delegates all operations to the original bucket', async () => {
    const first = vi.fn<typeof fetch>().mockImplementation(async () => page([key]))
    const second = vi.fn<typeof fetch>()
      .mockImplementationOnce(async () => page([key]))
      .mockImplementationOnce(async () => new Response(null, { headers: revisionHeaders }))
      .mockImplementationOnce(async () => new Response(null, { headers: revisionHeaders }))
      .mockImplementationOnce(async () => new Response('abc', { headers: revisionHeaders }))
      .mockImplementationOnce(async () => new Response('abc', { headers: revisionHeaders }))
    const vendor = createMultiBosConnector([mount('first', first), mount('second', second)])
    const listed = await vendor.list!(actor, undefined, 10)
    expect(listed.files.map(file => file.name)).toEqual(['挂载 first · 说明.md', '挂载 second · 说明.md'])
    expect(listed.files[0]!.locator).not.toBe(listed.files[1]!.locator)
    expect(listed.nextCursor).toBeNull()

    const inspected = await vendor.inspect(actor, listed.files[1]!.locator)
    expect(inspected.name).toBe('说明.md')
    expect(inspected.locator).not.toBe(listed.files[1]!.locator)
    await vendor.checkAccess!(actor, inspected.locator)
    await expect(vendor.read(actor, inspected.locator, { revision: inspected.revision! })).resolves.toEqual({ name: '说明.md', text: 'abc' })
    await expect(vendor.download!(actor, inspected.locator, { revision: inspected.revision! })).resolves.toMatchObject({ name: '说明.md' })
    expect(first).toHaveBeenCalledTimes(1)
    expect(second.mock.calls.map(([url, request]) => [new URL(String(url)).hostname, request?.method])).toEqual([
      ['bucket-second.bj.bcebos.com', 'GET'], ['bucket-second.bj.bcebos.com', 'HEAD'], ['bucket-second.bj.bcebos.com', 'HEAD'],
      ['bucket-second.bj.bcebos.com', 'GET'], ['bucket-second.bj.bcebos.com', 'GET'],
    ])
  })

  it('does not contact a hidden mount, even with a key obtained from another authorized reader', async () => {
    const first = vi.fn<typeof fetch>().mockImplementation(async () => page(['reports/visible.md']))
    const second = vi.fn<typeof fetch>().mockImplementation(async () => page(['reports/restricted.md']))
    const vendor = createMultiBosConnector([mount('visible', first), mount('restricted', second, { authorize: candidate => candidate.userId === actor.userId })])
    const all = await vendor.list!(actor)
    const restricted = all.files[1]!
    second.mockClear()
    expect((await vendor.list!(limited)).files.map(file => file.name)).toEqual(['挂载 visible · visible.md'])
    await expect(vendor.inspect(limited, restricted.locator)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(vendor.checkAccess!(limited, restricted.locator)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(vendor.read(limited, restricted.locator, { revision: restricted.revision! })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(vendor.download!(limited, restricted.locator, { revision: restricted.revision! })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect(second).not.toHaveBeenCalled()
  })

  it('continues a mount before advancing to the next mount', async () => {
    const first = vi.fn<typeof fetch>()
      .mockImplementationOnce(async () => page(['reports/a.md'], 'reports/a.md'))
      .mockImplementationOnce(async () => page(['reports/b.md']))
    const second = vi.fn<typeof fetch>().mockImplementation(async () => page(['reports/c.md']))
    const vendor = createMultiBosConnector([mount('first', first), mount('second', second)])
    const one = await vendor.list!(actor, undefined, 1)
    const two = await vendor.list!(actor, one.nextCursor!, 1)
    const three = await vendor.list!(actor, two.nextCursor!, 1)
    expect([one, two, three].map(result => result.files[0]?.name)).toEqual(['挂载 first · a.md', '挂载 first · b.md', '挂载 second · c.md'])
    expect(new URL(String(first.mock.calls[1]?.[0])).searchParams.get('marker')).toBe('reports/a.md')
    expect(new URL(String(second.mock.calls[0]?.[0])).searchParams.has('marker')).toBe(false)
    expect(three.nextCursor).toBeNull()
  })

  it('intersects browse prefixes with each authorized mount and never passes a broader or unrelated path', async () => {
    const first = vi.fn<typeof fetch>().mockImplementation(async () => page(['reports/north/project.md']))
    const second = vi.fn<typeof fetch>().mockImplementation(async () => page(['finance/south/ledger.md']))
    const vendor = createMultiBosConnector([
      mount('north', first, { prefix: 'reports/north/' }),
      mount('south', second, { prefix: 'finance/south/' }),
    ])
    const result = await vendor.list!(actor, undefined, 20, 'reports/')
    expect(result.files).toHaveLength(1)
    expect(new URL(String(first.mock.calls[0]?.[0])).searchParams.get('prefix')).toBe('reports/north/')
    expect(second).not.toHaveBeenCalled()
    await expect(vendor.list!(actor, undefined, 20, '../')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    expect(first).toHaveBeenCalledTimes(1)
  })

  it('routes old canonical locators only through the explicit default mount and preserves their identity', async () => {
    const first = vi.fn<typeof fetch>().mockImplementation(async () => new Response(null, { headers: revisionHeaders }))
    const second = vi.fn<typeof fetch>()
    const old = 'bos://bucket-default.bj.bcebos.com/reports%2Fdoc.md'
    const vendor = createMultiBosConnector([mount('default', first), mount('second', second)])
    await expect(vendor.inspect(actor, old)).resolves.toMatchObject({ locator: old })
    await expect(vendor.inspect(actor, 'bos://bucket-second.bj.bcebos.com/reports%2Fdoc.md')).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(vendor.inspect(actor, 'reports/doc.md')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).not.toHaveBeenCalled()
  })

  it('rejects duplicate mount IDs and malformed or stale continuation tokens', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
    expect(() => createMultiBosConnector([mount('same', fetch), mount('same', fetch)])).toThrow('INVALID_INPUT')
    const vendor = createMultiBosConnector([mount('first', fetch)])
    await expect(vendor.list!(actor, 'gone.')).rejects.toMatchObject({ code: 'INVALID_CURSOR' })
    await expect(vendor.list!(actor, 'first.not+base64')).rejects.toMatchObject({ code: 'INVALID_CURSOR' })
    await expect(vendor.inspect(actor, 'wrong.abc')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    expect(fetch).not.toHaveBeenCalled()
  })
})
