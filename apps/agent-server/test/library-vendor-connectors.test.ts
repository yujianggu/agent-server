import { createHash } from 'node:crypto'
import { libraryFileSizeLimit, libraryUploadSizeLimit } from '@agent-server/protocol'
import { describe, expect, it, vi } from 'vitest'
import { createBosConnector, createBosLibraryBlobStore } from '../src/adapters/library/bos.js'
import { createFeishuConnector } from '../src/adapters/library/feishu.js'

const actor = { workspaceId: 'work-a', userId: 'user-a' }
const other = { ...actor, userId: 'user-b' }
const doc = 'https://example.feishu.cn/docx/DocToken123'
const base = 'https://example.feishu.cn/base/BaseToken123'
const document = '工作区纪要'
const revision = createHash('sha256').update(document).digest('hex')

function feishu(injected: typeof fetch, token: (user: typeof actor) => string | null = user => user.userId === actor.userId ? 'u-user-a' : null) {
  return createFeishuConnector({ tenantHost: 'example.feishu.cn', getUserAccessToken: token, fetch: injected })
}

function feishuResponse(data: unknown) {
  return Response.json({ code: 0, data })
}

describe('Feishu connector', () => {
  it('resolves trusted document URLs through the fixed API, pins plaintext by digest, and reauthorizes the actual reader', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockImplementationOnce(async () => feishuResponse({ document: { title: '纪要' } }))
      .mockImplementationOnce(async () => feishuResponse({ content: document }))
      .mockImplementationOnce(async () => feishuResponse({ document: { title: '更名后的纪要' } }))
      .mockImplementationOnce(async () => feishuResponse({ content: document }))
    const connector = feishu(fetch)
    await expect(connector.inspect(actor, `${doc}?from=share#heading`)).resolves.toMatchObject({
      locator: doc, sourceUrl: doc, name: '纪要', type: 'document', revision, canRead: true,
    })
    expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([
      'https://open.feishu.cn/open-apis/docx/v1/documents/DocToken123',
      'https://open.feishu.cn/open-apis/docx/v1/documents/DocToken123/raw_content',
    ])
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({ method: 'GET', redirect: 'error' })
    expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get('authorization')).toBe('Bearer u-user-a')
    await expect(connector.read(other, doc, { revision })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(fetch).toHaveBeenCalledTimes(2)
    await expect(connector.read(actor, doc, { revision })).resolves.toEqual({ name: '更名后的纪要', text: document })
  })

  it('uses metadata-only access checks and registers a base without fetching records', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockImplementationOnce(async () => feishuResponse({ app: { name: '项目表' } }))
      .mockImplementationOnce(async () => new Response(null, { status: 403 }))
    const connector = feishu(fetch)
    await expect(connector.inspect(actor, `${base}?table=tbl123`)).resolves.toMatchObject({
      locator: base, sourceUrl: base, name: '项目表', type: 'base', revision: null, canRead: false,
    })
    await expect(connector.read(actor, base, { revision })).rejects.toMatchObject({ code: 'CAPABILITY_UNAVAILABLE' })
    await expect(connector.checkAccess?.(actor, doc)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([
      'https://open.feishu.cn/open-apis/bitable/v1/apps/BaseToken123',
      'https://open.feishu.cn/open-apis/docx/v1/documents/DocToken123',
    ])
  })

  it('rejects foreign URLs, userinfo, normalized paths and tenant tokens before networking', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
    for (const target of [
      'https://other.feishu.cn/docx/DocToken123', 'https://example.feishu.cn.evil.invalid/docx/DocToken123',
      'http://example.feishu.cn/docx/DocToken123', 'https://fake@example.feishu.cn/docx/DocToken123',
      'https://example.feishu.cn:444/docx/DocToken123', 'https://example.feishu.cn/untrusted/../docx/DocToken123',
      'https://example.feishu.cn/docx/DocToken123%2f..', 'https://example.feishu.cn/wiki/DocToken123',
    ]) await expect(feishu(fetch).inspect(actor, target)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(feishu(fetch, () => 't-app').inspect(actor, doc)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('fails closed if document text changes or the response exceeds the body limit', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockImplementationOnce(async () => feishuResponse({ document: { title: '纪要' } }))
      .mockImplementationOnce(async () => feishuResponse({ content: '不同正文' }))
      .mockImplementationOnce(async () => feishuResponse({ document: { title: '纪要' } }))
      .mockImplementationOnce(async () => feishuResponse({ content: 'x'.repeat(600_000) }))
    const connector = feishu(fetch)
    await expect(connector.read(actor, doc, { revision })).rejects.toMatchObject({ code: 'LIBRARY_VERSION_CHANGED' })
    await expect(connector.inspect(actor, doc)).resolves.toMatchObject({ name: '纪要', revision: null, canRead: false })
  })

  it('on redirect or provider error exposes only a generic connector error', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockImplementationOnce(async () => { throw new Error('private token and target') })
      .mockImplementationOnce(async () => Response.json({ code: 99991672, msg: 'private application' }))
    const connector = feishu(fetch)
    await expect(connector.checkAccess?.(actor, doc)).rejects.toMatchObject({ message: 'LIBRARY_SOURCE_UNAVAILABLE' })
    await expect(connector.checkAccess?.(actor, doc)).rejects.toMatchObject({ code: 'FORBIDDEN' })
  })
})

const bosOptions = {
  endpoint: 'https://bj.bcebos.com', bucket: 'tenant-archive', prefix: 'approved/',
  accessKeyId: 'test-access', secretAccessKey: 'test-secret', now: () => new Date('2026-12-02T00:00:00.000Z'),
}

function bos(injected: typeof fetch) {
  return createBosConnector({ ...bosOptions, authorize: candidate => candidate.workspaceId === actor.workspaceId && candidate.userId === actor.userId, fetch: injected })
}

const key = 'approved/项目 7.md'
const versionHeaders = { 'etag': '"tag-1"', 'x-bce-version-id': 'v1/+?', 'content-type': 'text/markdown', 'content-length': '3' }

describe('BOS connector', () => {
  it('lists within the configured prefix, hides out-of-scope rows and signs the actual request', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => Response.json({
      isTruncated: true, nextMarker: 'approved/group/file.md',
      contents: [{ key: 'private/notmine.md', eTag: 'secret', size: 2 }, { key: 'approved/group/file.md', eTag: 'etag', size: 2 }],
    }))
    const connector = bos(fetch)
    await expect(connector.list?.(actor, 'approved/group/mark +%', 12, 'approved/group/')).resolves.toMatchObject({
      files: [{ locator: 'approved/group/file.md', name: 'file.md', type: 'markdown', canRead: true }], nextCursor: 'approved/group/file.md',
    })
    const [url, init] = fetch.mock.calls[0]!
    expect(String(url)).toBe('https://tenant-archive.bj.bcebos.com/?marker=approved%2Fgroup%2Fmark%20%2B%25&maxKeys=12&prefix=approved%2Fgroup%2F')
    expect(init).toMatchObject({ method: 'GET', redirect: 'error' })
    const headers = new Headers(init?.headers)
    expect(headers.get('x-bce-date')).toBe('2026-12-02T00:00:00Z')
    expect(headers.get('authorization')).toBe(
      'bce-auth-v1/test-access/2026-12-02T00:00:00Z/180/host;x-bce-date/310a946880be1ab6325071aa8b110c9c81b7f84da982d12926787da684cc494c',
    )
  })

  it('validates endpoint, key, listing prefix and markers before sending credentials', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
    expect(() => createBosConnector({ ...bosOptions, authorize: () => true, endpoint: 'https://bj.bcebos.com.evil.invalid', fetch })).toThrow('INVALID_INPUT')
    const connector = bos(fetch)
    for (const input of ['https://evil.invalid', 'approved-copy/file.md', 'approved/../private.md', 'approved/.', 'approved\\private.md']) {
      await expect(connector.inspect(actor, input)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    }
    await expect(connector.list?.(actor, undefined, 10, 'unapproved/')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(connector.list?.(actor, 'outside-folder.md')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('checks the mount reader before any list, metadata or object access', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
    const connector = bos(fetch)
    await expect(connector.list?.(other)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(connector.inspect(other, key)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(connector.checkAccess?.({ ...actor, workspaceId: 'work-b' }, key)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(connector.read(other, key, { revision: 'stale' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(connector.download?.(other, key, { revision: 'stale' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('pins provider version and ETag and reads a conditional, individually escaped object URL', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockImplementationOnce(async () => new Response(null, { headers: versionHeaders }))
      .mockImplementationOnce(async () => new Response('txt', { headers: versionHeaders }))
    const connector = bos(fetch)
    const metadata = await connector.inspect(actor, key)
    expect(metadata).toMatchObject({ locator: 'bos://tenant-archive.bj.bcebos.com/approved%2F%E9%A1%B9%E7%9B%AE%207.md', name: '项目 7.md', type: 'markdown', canRead: true })
    expect(metadata.revision).toBeTruthy()
    await expect(connector.read(actor, metadata.locator, { revision: metadata.revision! })).resolves.toEqual({ name: '项目 7.md', text: 'txt' })
    const [headUrl, headInit] = fetch.mock.calls[0]!
    const [getUrl, getInit] = fetch.mock.calls[1]!
    expect(String(headUrl)).toBe('https://tenant-archive.bj.bcebos.com/approved/%E9%A1%B9%E7%9B%AE%207.md')
    expect(headInit?.method).toBe('HEAD')
    expect(String(getUrl)).toBe(`${headUrl}?versionId=v1%2F%2B%3F`)
    expect(new Headers(getInit?.headers).get('if-match')).toBe('"tag-1"')
  })

  it('does not reuse a catalog locator after the configured mount changes', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
    const connector = createBosConnector({ ...bosOptions, bucket: 'different-archive', authorize: () => true, fetch })
    await expect(connector.checkAccess?.(actor, 'bos://tenant-archive.bj.bcebos.com/approved%2Fdoc.md')).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('refuses changed or oversized downloadable content and conditionally serves bounded bytes', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockImplementationOnce(async () => new Response(null, { headers: { etag: '"a"', 'content-length': '3' } }))
      .mockImplementationOnce(async () => new Response(null, { status: 412 }))
      .mockImplementationOnce(async () => new Response(new Uint8Array([0, 1, 2]), { headers: { etag: '"a"', 'content-type': 'text/html' } }))
      .mockImplementationOnce(async () => new Response('oversized', { headers: { etag: '"a"', 'content-length': String(100_000_000) } }))
    const connector = bos(fetch)
    const file = 'approved/data.bin'
    const { revision } = await connector.inspect(actor, file)
    expect(revision).toBeTruthy()
    await expect(connector.download?.(actor, file, { revision: revision! })).rejects.toMatchObject({ code: 'LIBRARY_VERSION_CHANGED' })
    await expect(connector.download?.(actor, file, { revision: revision! })).resolves.toEqual({
      name: 'data.bin', contentType: 'application/octet-stream', bytes: new Uint8Array([0, 1, 2]),
    })
    await expect(connector.download?.(actor, file, { revision: revision! })).rejects.toMatchObject({ code: 'LIBRARY_CONTENT_TOO_LARGE' })
  })

  it('rejects reported symlinks without exposing even the target metadata or body', async () => {
    const headers = { etag: '"a"', 'x-bce-object-type': 'Symlink' }
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockImplementationOnce(async () => new Response(null, { headers }))
      .mockImplementationOnce(async () => new Response('target reached through an alias', { headers }))
    const connector = bos(fetch)
    await expect(connector.inspect(actor, 'approved/alias.md')).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(connector.read(actor, 'approved/alias.md', { revision: JSON.stringify([null, '"a"']) })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  })
})

describe('private BOS blob storage', () => {
  const id = '5bb51e16-6085-42d5-8e81-f9c6bb62713c'
  const bytes = new Uint8Array(libraryUploadSizeLimit + 1).fill(7)
  const privateOptions = { ...bosOptions, bucket: 'tenant-private', prefix: 'uploads/' }

  it('writes a private immutable object and reads or removes only its generated UUID key', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockImplementationOnce(async () => new Response(null))
      .mockImplementationOnce(async () => new Response(new Uint8Array(bytes)))
      .mockImplementationOnce(async () => new Response(null, { status: 204 }))
      .mockImplementationOnce(async () => new Response(null, { status: 404 }))
    const store = createBosLibraryBlobStore({ ...privateOptions, fetch })
    await store.put(id, bytes)
    await expect(store.get(id)).resolves.toEqual(bytes)
    await store.remove(id)
    await expect(store.get(id)).resolves.toBeUndefined()
    expect(fetch.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual(
      ['PUT', 'GET', 'DELETE', 'GET'].map((method) => [`https://tenant-private.bj.bcebos.com/uploads/${id}`, method]),
    )
    const headers = new Headers(fetch.mock.calls[0]?.[1]?.headers)
    expect(headers.get('x-bce-forbid-overwrite')).toBe('true')
    expect(headers.get('x-bce-acl')).toBe('private')
    expect(headers.get('content-length')).toBe(String(bytes.length))
    expect(headers.get('authorization')).toContain('x-bce-forbid-overwrite')
  })

  it('rejects ambiguous keys, empty private prefixes, and over-budget uploads before networking', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
    expect(() => createBosLibraryBlobStore({ ...privateOptions, prefix: '', fetch })).toThrow('INVALID_INPUT')
    const store = createBosLibraryBlobStore({ ...privateOptions, fetch })
    await expect(store.get(`../${id}`)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(store.remove(`https://example.invalid/${id}`)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(store.put(id, new Uint8Array(libraryFileSizeLimit + 1))).rejects.toMatchObject({ code: 'LIBRARY_CONTENT_TOO_LARGE' })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('refuses to overwrite a version holding different bytes', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockImplementationOnce(async () => new Response(null, { status: 409 }))
      .mockImplementationOnce(async () => new Response(new Uint8Array([4, 5, 6])))
    const store = createBosLibraryBlobStore({ ...privateOptions, fetch })
    await expect(store.put(id, bytes)).rejects.toMatchObject({ code: 'LIBRARY_VERSION_CHANGED' })
    expect(fetch.mock.calls.map(([, init]) => init?.method)).toEqual(['PUT', 'GET'])
  })
})
