import { randomUUID } from 'node:crypto'
import type {
  AddLibraryItemInput, FileRef, LibraryItem, LibraryItems, LibraryObjects, LibraryPreview,
} from '@agent-server/protocol'
import type { VendorConnector } from '../../adapters/library/vendor.js'
import type { Database, Transaction } from '../../adapters/persistence/database.js'
import { claimRequest, recordRequest, requestKey } from '../../adapters/persistence/idempotency.js'
import { authorizeSpace, authorizeSpaceOwner } from '../../adapters/persistence/library-access.js'
import {
  authorizedItem, authorizedVersion, catalogItem, placeLibraryItem, readCatalogPage, recordLibraryUse,
  type CatalogQuery, type CatalogRow,
} from '../../adapters/persistence/library-catalog.js'
import { resolveLibraryReference } from '../../adapters/persistence/library-identity.js'
import { saveLibraryItem, writeLibraryItem } from '../../adapters/persistence/library-items.js'
import { createLibrarySpaces, sourceKind, spaceSource } from '../../adapters/persistence/library-spaces.js'
import { checkAccess } from '../../adapters/persistence/model.js'
import { ServiceError } from '../../service-error.js'
import type { Actor } from '../conversations/ports/conversation-repository.js'
import { catalogCursorScope, createCatalogCursors } from './cursors.js'
import { decodeLibraryText, libraryDigest, parseLibraryUpload, type LibraryBlobStore } from './storage.js'

export type { LibraryBlobStore } from './storage.js'
export type { CatalogQuery } from '../../adapters/persistence/library-catalog.js'
export type LibraryService = ReturnType<typeof createLibraryService>

type Options = {
  blobs?: LibraryBlobStore
  connectors?: readonly VendorConnector[]
  cursorKey?: Uint8Array
}

const maxExcerpt = 8_000
const maxContext = 24_000

function accessFailure(error: unknown) {
  if (error instanceof ServiceError && [401, 403, 404].includes(error.status)) {
    return new ServiceError('NOT_FOUND', 404)
  }
  return error
}

export function createLibraryService(database: Database, options: Options = {}) {
  const connectors = new Map(options.connectors?.map((connector) => [connector.kind, connector]))
  const blobs = options.blobs
  const cursors = createCatalogCursors(options.cursorKey)

  function vendor(kind: CatalogRow['kind']) {
    const connector = kind !== 'model' && connectors.get(kind)
    if (!connector) throw new ServiceError('CAPABILITY_UNAVAILABLE', 422)
    return connector
  }

  async function checkItemAccess(actor: Actor, row: CatalogRow) {
    if (row.remote_key === null) return
    const connector = vendor(row.kind)
    try {
      if (connector.checkAccess) await connector.checkAccess(actor, row.remote_key)
      else await connector.inspect(actor, row.remote_key)
    } catch (error) {
      throw accessFailure(error)
    }
  }

  async function selectItem(actor: Actor, itemId: string, spaceId?: string | null) {
    const row = await database.transaction((tx) => authorizedItem(tx, actor, itemId, spaceId))
    await checkItemAccess(actor, row)
    return row
  }

  async function refreshItem(actor: Actor, id: string) {
    const original = await database.transaction((tx) => authorizedItem(tx, actor, id))
    const locator = original.remote_key
    if (locator === null) return original
    const connector = vendor(original.kind)
    const next = await connector.inspect(actor, locator).catch((error: unknown) => { throw accessFailure(error) })
    if (next.locator !== locator) throw new ServiceError('NOT_FOUND', 404)
    return database.transaction(async (tx) => {
      const current = await authorizedItem(tx, actor, id)
      if (current.version_id !== original.version_id || current.remote_key !== locator) return current
      await writeLibraryItem(tx, actor, {
        sourceId: current.source_id, name: next.name, type: next.type, remoteKey: locator,
        ...(next.sourceUrl ? { sourceUrl: next.sourceUrl } : {}),
        version: next.revision === null ? null : { revision: next.revision, canRead: next.canRead },
      })
      return authorizedItem(tx, actor, id)
    })
  }

  async function selectVersion(actor: Actor, versionId: string, spaceId?: string | null) {
    const result = await database.transaction((tx) => authorizedVersion(tx, actor, versionId, spaceId))
    await checkItemAccess(actor, result.row)
    return result
  }

  async function nativeBytes(blobKey: string | null, revision: string) {
    const bytes = blobKey ? await blobs?.get(blobKey) : undefined
    if (!bytes || libraryDigest(bytes) !== revision) throw new ServiceError('LIBRARY_VERSION_CHANGED', 409)
    return bytes
  }

  async function readVersion(actor: Actor, record: Awaited<ReturnType<typeof selectVersion>>) {
    const { row, version } = record
    if (!version.can_read) throw new ServiceError('ATTACHMENT_NOT_READY', 422)
    const text = row.remote_key === null
      ? decodeLibraryText(await nativeBytes(version.blob_key, version.revision))
      : (await vendor(row.kind).read(actor, row.remote_key, { revision: version.revision })).text
    return { name: version.name, text }
  }

  async function verifyPlacement(tx: Transaction, actor: Actor, input: AddLibraryItemInput) {
    const sourceId = await resolveLibraryReference(tx, actor.workspaceId, 'source', input.sourceId)
    const kind = await sourceKind(tx, actor, sourceId)
    const spaceId = input.spaceId ? await resolveLibraryReference(tx, actor.workspaceId, 'space', input.spaceId) : null
    if (spaceId) {
      await authorizeSpace(tx, actor, spaceId)
      if (await spaceSource(tx, actor, spaceId) !== sourceId) throw new ServiceError('INVALID_INPUT', 400)
    }
    const expected = { upload: 'model', link: 'feishu', external: 'bos' } as const
    if (kind !== expected[input.kind]) throw new ServiceError('INVALID_INPUT', 400)
    return { kind, sourceId, spaceId }
  }

  async function addItem(actor: Actor, key: string, input: AddLibraryItemInput): Promise<LibraryItem> {
    const { kind } = await database.transaction((tx) => verifyPlacement(tx, actor, input))
    const upload = input.kind === 'upload' ? parseLibraryUpload(input.name, input.contentBase64) : null
    const remote = input.kind === 'upload' ? null : await vendor(kind).inspect(actor, input.kind === 'link' ? input.url : input.key)
    const blobKey = upload ? randomUUID() : null
    if (upload && blobKey) {
      if (!blobs) throw new ServiceError('CAPABILITY_UNAVAILABLE', 422)
      await blobs.put(blobKey, upload.bytes)
    }
    let adopted = false
    try {
      const result = await database.transaction(async (tx) => {
        const { sourceId, spaceId } = await verifyPlacement(tx, actor, input)
        const request = requestKey(actor, sourceId, 'library.item.add', key)
        const replay = await claimRequest<LibraryItem>(tx, request, input)
        if (replay) return { item: catalogItem(await authorizedItem(tx, actor, replay.id, spaceId)), adopted: false }
        const uploaded = upload && blobKey && input.kind === 'upload'
          ? { name: input.name, type: upload.type, version: { blobKey, revision: libraryDigest(upload.bytes), canRead: upload.canRead } }
          : null
        const linked = remote && {
          name: remote.name, type: remote.type, remoteKey: remote.locator,
          ...(remote.sourceUrl ? { sourceUrl: remote.sourceUrl } : {}),
          version: remote.revision === null ? null : { revision: remote.revision, canRead: remote.canRead },
        }
        const resource = uploaded ?? linked
        if (!resource) throw new ServiceError('INTERNAL_ERROR', 500)
        const itemId = await writeLibraryItem(tx, actor, { sourceId, ...resource })
        await saveLibraryItem(tx, actor, itemId)
        if (spaceId) await placeLibraryItem(tx, actor, sourceId, spaceId, itemId)
        const item = catalogItem(await authorizedItem(tx, actor, itemId))
        await recordRequest(tx, request, item)
        return { item, adopted: upload !== null }
      })
      adopted = result.adopted
      return result.item
    } finally {
      if (blobKey && !adopted) {
        const isRecorded = await database.transaction(async (tx) => {
          const rows = await tx.rows('SELECT 1 FROM library_item_versions WHERE workspace_id = $1 AND blob_key = $2', [actor.workspaceId, blobKey])
          return Boolean(rows.length)
        }).catch(() => true)
        if (!isRecorded) await blobs?.remove(blobKey).catch(() => {})
      }
    }
  }

  async function files(actor: Actor, input: CatalogQuery): Promise<LibraryItems> {
    const query = input.sourceId || input.spaceId ? await database.transaction(async (tx) => {
      await checkAccess(tx, actor, null)
      return {
        ...input,
        sourceId: input.sourceId ? await resolveLibraryReference(tx, actor.workspaceId, 'source', input.sourceId) : undefined,
        spaceId: input.spaceId ? await resolveLibraryReference(tx, actor.workspaceId, 'space', input.spaceId) : undefined,
      }
    }) : input
    const scope = catalogCursorScope(actor, query)
    let cursor = cursors.read(query.cursor, scope)
    const limit = query.limit ?? 25
    const scanSize = Math.min(20, limit + 1)
    const items: LibraryItem[] = []
    for (let attempt = 0; attempt < 4; attempt++) {
      const rows = await database.transaction((tx) => readCatalogPage(tx, actor, query, cursor, scanSize))
      const visible = await Promise.all(rows.map(async (row) => {
        try { await checkItemAccess(actor, row); return true } catch { return false }
      }))
      const authorized = await database.transaction(async (tx) => {
        const current = new Map<string, CatalogRow>()
        for (const [index, row] of rows.entries()) {
          if (!visible[index]) continue
          try {
            current.set(row.id, await authorizedItem(tx, actor, row.id, query.spaceId))
          } catch (error) {
            if (!(error instanceof ServiceError && error.code === 'NOT_FOUND')) throw error
          }
        }
        return current
      })
      for (const [index, row] of rows.entries()) {
        const item = visible[index] && authorized.get(row.id)
        if (item && items.length === limit) {
          return { items, nextCursor: cursor ? cursors.encode(cursor, scope) : null }
        }
        cursor = { time: row.sort_at.toISOString(), id: row.id }
        if (item) items.push(catalogItem(item))
      }
      if (rows.length < scanSize) return { items, nextCursor: null }
    }
    return { items, nextCursor: cursor ? cursors.encode(cursor, scope) : null }
  }

  async function resolveVersions(actor: Actor, ids: string[], spaceId?: string | null): Promise<LibraryPreview[]> {
    const files: LibraryPreview[] = []
    const opened: string[] = []
    const versions = new Set<string>()
    let remaining = maxContext
    for (const id of [...new Set(ids)]) {
      const record = await selectVersion(actor, id, spaceId)
      if (versions.has(record.version.id)) continue
      versions.add(record.version.id)
      const file = await readVersion(actor, record)
      const text = file.text.slice(0, Math.min(maxExcerpt, remaining))
      remaining -= text.length
      if (!text.length && file.text.length) throw new ServiceError('LIBRARY_CONTEXT_TOO_LARGE', 422)
      files.push({ name: file.name, text })
      opened.push(record.row.id)
    }
    await database.transaction(async (tx) => {
      for (const id of opened) await recordLibraryUse(tx, actor, id, spaceId)
    })
    return files
  }

  async function preview(actor: Actor, id: string, expectedVersionId?: string): Promise<LibraryPreview> {
    const item = expectedVersionId ? undefined : await refreshItem(actor, id)
    const versionId = expectedVersionId ?? item?.version_id
    if (!versionId) throw new ServiceError('CAPABILITY_UNAVAILABLE', 422)
    const record = await database.transaction(async (tx) => {
      const itemId = item?.id ?? await resolveLibraryReference(tx, actor.workspaceId, 'item', id)
      const result = await authorizedVersion(tx, actor, versionId)
      if (result.row.id !== itemId) throw new ServiceError('NOT_FOUND', 404)
      return result
    })
    if (expectedVersionId) await checkItemAccess(actor, record.row)
    const file = await readVersion(actor, record)
    await database.transaction((tx) => recordLibraryUse(tx, actor, record.row.id))
    return { name: file.name, text: file.text.slice(0, 32_000) }
  }

  async function download(actor: Actor, id: string) {
    const row = await selectItem(actor, id)
    if (!row.version_id) throw new ServiceError('CAPABILITY_UNAVAILABLE', 422)
    const { version } = await database.transaction((tx) => authorizedVersion(tx, actor, row.version_id!))
    const connector = row.remote_key === null ? null : vendor(row.kind)
    const result = row.remote_key === null
      ? { bytes: await nativeBytes(version.blob_key, version.revision), contentType: 'application/octet-stream' }
      : await connector?.download?.(actor, row.remote_key, { revision: version.revision })
    if (!result) throw new ServiceError('CAPABILITY_UNAVAILABLE', 422)
    await database.transaction((tx) => recordLibraryUse(tx, actor, row.id))
    return { ...result, name: version.name }
  }

  async function objects(actor: Actor, sourceId: string, prefix?: string, cursor?: string): Promise<LibraryObjects> {
    const kind = await database.transaction((tx) => sourceKind(tx, actor, sourceId))
    if (kind !== 'bos') throw new ServiceError('INVALID_INPUT', 400)
    const connector = vendor(kind)
    if (!connector.list) throw new ServiceError('CAPABILITY_UNAVAILABLE', 422)
    const page = await connector.list(actor, cursor, 25, prefix)
    return { items: page.files.filter((file) => !file.prefix).map((file) => ({ key: file.locator, name: file.name, type: file.type })), nextCursor: page.nextCursor }
  }

  async function move(actor: Actor, reference: string, destination: string | null, origin?: string): Promise<LibraryItem> {
    const { id } = await selectItem(actor, reference)
    return database.transaction(async (tx) => {
      const spaceId = destination ? await resolveLibraryReference(tx, actor.workspaceId, 'space', destination) : null
      const fromSpaceId = origin ? await resolveLibraryReference(tx, actor.workspaceId, 'space', origin) : undefined
      if (fromSpaceId && spaceId !== fromSpaceId) await authorizeSpaceOwner(tx, actor, fromSpaceId)
      const row = await authorizedItem(tx, actor, id, fromSpaceId)
      if (spaceId && row.kind === 'model' && !row.saved && !row.space_ids.includes(spaceId)) {
        throw new ServiceError('FORBIDDEN', 403)
      }
      if (fromSpaceId && spaceId !== fromSpaceId) {
        await tx.rows('DELETE FROM library_space_items WHERE workspace_id = $1 AND space_id = CAST($2 AS BIGINT) AND item_id = CAST($3 AS BIGINT)',
          [actor.workspaceId, fromSpaceId, id])
      }
      if (spaceId) await placeLibraryItem(tx, actor, row.source_id, spaceId, id)
      const placementIds = row.space_ids.filter((placement) => placement !== fromSpaceId || placement === spaceId)
      return catalogItem({ ...row, space_ids: spaceId ? [...new Set([...placementIds, spaceId])] : placementIds })
    })
  }

  return {
    ...createLibrarySpaces(database),
    addItem, files, preview, download, move, objects, resolveVersions,
    async item(actor: Actor, id: string) { return catalogItem(await refreshItem(actor, id)) },
    async itemSummary(actor: Actor, id: string) {
      await selectItem(actor, id)
      return catalogItem(await database.transaction((tx) => authorizedItem(tx, actor, id)))
    },
    async recordOpen(actor: Actor, id: string) {
      const item = await selectItem(actor, id)
      await database.transaction((tx) => recordLibraryUse(tx, actor, item.id))
      return { id: item.id }
    },
    async prepareRefs(actor: Actor, refs: FileRef[], spaceId?: string | null) {
      await database.transaction(async (tx) => {
        if (spaceId) await authorizeSpace(tx, actor, spaceId)
        else await checkAccess(tx, actor, null)
      })
      for (const ref of refs) {
        if (ref.kind !== 'library-version') {
          if (spaceId) throw new ServiceError('ATTACHMENT_NOT_READY', 422)
          continue
        }
        const { version } = await selectVersion(actor, ref.id, spaceId)
        if (!version.can_read) throw new ServiceError('ATTACHMENT_NOT_READY', 422)
      }
    },
  }
}
