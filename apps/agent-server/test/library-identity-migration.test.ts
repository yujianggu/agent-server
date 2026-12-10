import { mkdtemp, rm } from 'node:fs/promises'
import { isBuiltin } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, onTestFinished, test } from 'vitest'
import { schemaStatementsV63, schemaVersion } from '../schema/index.mjs'
import { createFilesystemLibraryBlobStore } from '../src/adapters/library-blobs.js'
import { auditDatabase } from '../src/adapters/persistence/audit-transaction.js'
import type { Database, Engine, Transaction } from '../src/adapters/persistence/database.js'
import { requestPayloadHash } from '../src/adapters/persistence/idempotency.js'
import { initialize } from '../src/adapters/persistence/initialize.js'
import { openMysqlConnection } from '../src/adapters/persistence/mysql-connection.js'
import { openPgliteConnection } from '../src/adapters/persistence/postgres-connections.js'
import { openSqliteConnection } from '../src/adapters/persistence/sqlite-connection.js'
import { createLibraryService } from '../src/modules/library/service.js'
import { libraryDigest } from '../src/modules/library/storage.js'

const mysqlUrl = process.env.TEST_LIBRARY_MYSQL_URL
const engines = ['postgres', ...(isBuiltin('node:sqlite') ? ['sqlite'] as const : []), ...(mysqlUrl ? ['mysql'] as const : [])] as const
const sourceId = '9007199254740993'
const spaceId = '9007199254740995'
const itemId = '9007199254740997'
const versionId = '9007199254740999'
const externalVersionId = '9007199254741001'
const oldSource = '10000000-1111-4111-8111-111111111111'
const oldSpace = '20000000-1111-4111-8111-111111111111'
const oldItem = '30000000-1111-4111-8111-111111111111'
const oldVersion = 'A0000000-1111-4111-8111-111111111111'
const legacyFileId = '50000000-1111-4111-8111-111111111111'
const messageId = '60000000-1111-4111-8111-111111111111'
const turnId = '70000000-1111-4111-8111-111111111111'
const recordedAt = new Date('2026-12-01T02:00:00.123Z')
const fileText = '迁移前上传的资料\n'
const fileBytes = Buffer.from(fileText, 'utf8')
const spaceInput = { sourceId: oldSource, name: 'Notes' }
const itemInput = { kind: 'upload' as const, sourceId: oldSource, spaceId: oldSpace, name: 'local.md', contentBase64: fileBytes.toString('base64') }

async function legacyDatabase(engine: Engine) {
  const db = engine === 'postgres' ? await openPgliteConnection()
    : engine === 'sqlite' ? await openSqliteConnection(':memory:') : await openMysqlConnection(mysqlUrl!)
  onTestFinished(() => db.close())
  if (engine === 'mysql') {
    const readTables = (tx: Transaction) => tx.rows<{ table_name: string }>(`SELECT table_name AS table_name
      FROM information_schema.tables WHERE table_schema = DATABASE()`)
    if ((await db.transaction(readTables)).length) throw new Error('TEST_LIBRARY_MYSQL_URL must point to an empty disposable database')
    onTestFinished(() => db.transaction(async tx => {
      const tables = await readTables(tx)
      if (!tables.length) return
      await tx.exec('SET SESSION foreign_key_checks = 0')
      try {
        await tx.exec(`DROP TABLE ${tables.map(({ table_name }) => `\`${table_name.replaceAll('`', '``')}\``).join(', ')}`)
      } finally {
        await tx.exec('SET SESSION foreign_key_checks = 1')
      }
    }))
  }
  await db.transaction(async tx => {
    const definitions = schemaStatementsV63(engine)
    if (engine === 'mysql') for (const sql of definitions) await tx.exec(sql)
    else await tx.exec(definitions.join('\n'))
    await tx.exec(`INSERT INTO workspaces (workspace_id) VALUES ('workspace'), ('secondary')`)
    await tx.exec(`INSERT INTO users (user_id, username, display_name) VALUES ('owner', 'owner', 'Owner')`)
    await tx.exec(`INSERT INTO workspace_memberships (workspace_id, user_id) VALUES ('workspace', 'owner'), ('secondary', 'owner')`)
    await tx.exec(`INSERT INTO projects (id, workspace_id, owner_user_id, name) VALUES (1, 'workspace', 'owner', 'Project')`)
  })
  return db
}

async function seedLibrary(tx: Transaction) {
  await tx.run(`INSERT INTO library_sources (id, workspace_id, source_id, kind, created_at, created_by_user_id)
    VALUES (CAST($1 AS BIGINT), 'workspace', $2, 'model', $3, 'owner'), (2, 'secondary', $2, 'feishu', $3, 'owner')`,
  [sourceId, oldSource, recordedAt])
  await tx.run(`INSERT INTO library_spaces (id, workspace_id, space_id, source_id, name, name_key)
    VALUES (CAST($1 AS BIGINT), 'workspace', $2, $3, 'Notes', 'notes')`, [spaceId, oldSpace, oldSource])
  await tx.run(`INSERT INTO library_space_memberships (workspace_id, space_id, user_id, role)
    VALUES ('workspace', $1, 'owner', 'owner')`, [oldSpace])
  await tx.run(`INSERT INTO library_items (id, workspace_id, item_id, source_id, name, item_type, remote_key)
    VALUES (CAST($1 AS BIGINT), 'workspace', $2, $3, 'local.md', 'markdown', NULL),
      (3, 'secondary', $2, $3, 'Remote', 'document', 'remote/lookup/key')`, [itemId, oldItem, oldSource])
  await tx.run(`INSERT INTO library_item_versions (id, workspace_id, version_id, item_id, revision, name, can_read)
    VALUES (CAST($1 AS BIGINT), 'workspace', $2, $3, $5, 'local.md', TRUE),
      (CAST($4 AS BIGINT), 'secondary', $2, $3, 'remote/revision', 'Remote', TRUE)`,
  [versionId, oldVersion, oldItem, externalVersionId, libraryDigest(fileBytes)])
  await tx.run('UPDATE library_items SET version_id = $1', [oldVersion])
  await tx.run(`INSERT INTO library_space_items (workspace_id, source_id, space_id, item_id)
    VALUES ('workspace', $1, $2, $3)`, [oldSource, oldSpace, oldItem])
  for (const table of ['library_item_saves', 'library_item_recents']) {
    await tx.run(`INSERT INTO ${table} (workspace_id, item_id, user_id) VALUES ('workspace', $1, 'owner')`, [oldItem])
  }
  await tx.run(`INSERT INTO project_catalog_items (workspace_id, project_id, item_id) VALUES ('workspace', 1, $1)`, [oldItem])
}

async function seedChat(tx: Transaction) {
  await tx.run(`INSERT INTO conversations (id, workspace_id, owner_id, project_id, title, provider_id, library_space_id, last_event_seq)
    VALUES (1, 'workspace', 'owner', 1, 'History', 'codex', $1, 1)`, [oldSpace])
  await tx.run(`INSERT INTO conversation_legacy_ids (workspace_id, legacy_conversation_id, conversation_id)
    VALUES ('workspace', $1, 1)`, [oldSpace])
  await tx.run(`INSERT INTO messages (message_id, workspace_id, conversation_id, message_seq, role, body)
    VALUES ($1, 'workspace', 1, 1, 'user', 'Question')`, [messageId])
  await tx.run(`INSERT INTO message_files (workspace_id, conversation_id, message_id, position, kind, file_id, library_version_id)
    VALUES ('workspace', 1, $1, 0, 'library-version', $2, $2), ('workspace', 1, $1, 1, 'library', $3, NULL),
      ('workspace', 1, $1, 2, 'attachment', $3, NULL)`, [messageId, oldVersion, legacyFileId])
  await tx.run(`INSERT INTO turns (turn_id, workspace_id, conversation_id, user_message_id, status)
    VALUES ($1, 'workspace', 1, $2, 'queued')`, [turnId, messageId])
  await tx.run(`INSERT INTO execution_jobs (workspace_id, conversation_id, turn_id) VALUES ('workspace', 1, $1)`, [turnId])
  await tx.run(`INSERT INTO turn_library_inputs (workspace_id, conversation_id, turn_id, position, version_id, characters, digest)
    VALUES ('workspace', 1, $1, 0, $2, 3, $3)`, [turnId, oldVersion, 'a'.repeat(64)])
  const payload = { message: { id: messageId, fileRefs: [{ kind: 'library-version', id: oldVersion }, { kind: 'library', id: legacyFileId }] } }
  await tx.run(`INSERT INTO conversation_events (workspace_id, conversation_id, seq, turn_id, type, payload)
    VALUES ('workspace', 1, 1, $1, 'message.updated', $2)`, [turnId, JSON.stringify(payload)])
}

async function seedReplay(tx: Transaction) {
  for (const [operation, input, result] of [
    ['library.space.create', spaceInput, { id: oldSpace, sourceId: oldSource, name: 'Notes' }],
    ['library.item.add', itemInput, { id: oldItem, sourceId: oldSource, versionId: oldVersion, spaceIds: [oldSpace], name: 'local.md' }],
  ] as const) {
    await tx.run(`INSERT INTO idempotency_requests (workspace_id, user_id, scope_id, operation, "key", payload_hash, result)
      VALUES ('workspace', 'owner', $1, $2, 'library-key', $3, $4)`, [oldSource, operation, requestPayloadHash(input), JSON.stringify(result)])
  }
}

function interruptAfterMysqlSwap(db: Database): Database {
  return {
    ...db,
    transaction: use => db.transaction(tx => use({
      ...tx,
      async exec(sql) {
        await tx.exec(sql)
        if (sql.startsWith('RENAME TABLE')) throw new Error('Interrupted after library table swap')
      },
    })),
  }
}

test.each(engines)('migrates %s v63 library keys and preserves native files, chat references, and replays', async engine => {
  const db = await legacyDatabase(engine)
  const directory = await mkdtemp(join(tmpdir(), 'library-key-migration-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const blobs = createFilesystemLibraryBlobStore(directory)
  const oldBlobKey = engine === 'postgres' ? oldVersion.toLowerCase() : oldVersion
  await blobs.put(oldBlobKey, fileBytes)
  await db.transaction(async tx => {
    await seedLibrary(tx)
    await seedChat(tx)
    await seedReplay(tx)
    if (engine === 'postgres') await tx.rows(`SELECT setval(pg_get_serial_sequence('conversations', 'id'), 10)`)
    if (engine === 'sqlite') await tx.run(`UPDATE sqlite_sequence SET seq = 10 WHERE name = 'conversations'`)
    if (engine === 'mysql') await tx.exec('ALTER TABLE conversations AUTO_INCREMENT = 11')
  })

  if (engine === 'mysql') {
    await expect(initialize(interruptAfterMysqlSwap(db), engine)).rejects.toThrow('Interrupted after library table swap')
    expect(await db.transaction(tx => tx.rows('SELECT version FROM schema_migrations'))).toEqual([{ version: 63 }])
  }
  await initialize(db, engine)
  await initialize(db, engine)
  await db.transaction(async tx => {
    expect(await tx.rows('SELECT version FROM schema_migrations')).toEqual([{ version: schemaVersion }])
    expect(await tx.rows(`SELECT id, created_at, created_by_user_id FROM library_sources WHERE workspace_id = 'workspace'`))
      .toEqual([{ id: sourceId, created_at: recordedAt, created_by_user_id: 'owner' }])
    expect(await tx.rows(`SELECT id, item_id, blob_key FROM library_item_versions ORDER BY id`))
      .toEqual([{ id: versionId, item_id: itemId, blob_key: oldBlobKey },
        { id: externalVersionId, item_id: 3, blob_key: null }])
    expect(await tx.rows(`SELECT id, source_id, version_id, remote_key FROM library_items WHERE workspace_id = 'workspace'`))
      .toEqual([{ id: itemId, source_id: sourceId, version_id: versionId, remote_key: null }])
    expect(await tx.rows(`SELECT resource_type, resource_id, legacy_id FROM library_legacy_ids
      WHERE workspace_id = 'workspace' ORDER BY resource_type`)).toEqual([
      { resource_type: 'item', resource_id: itemId, legacy_id: oldItem },
      { resource_type: 'source', resource_id: sourceId, legacy_id: oldSource },
      { resource_type: 'space', resource_id: spaceId, legacy_id: oldSpace },
      { resource_type: 'version', resource_id: versionId, legacy_id: oldVersion.toLowerCase() },
    ])
    expect(await tx.rows(`SELECT resource_id FROM library_legacy_ids WHERE workspace_id = 'secondary' AND resource_type = 'version'`))
      .toEqual([{ resource_id: externalVersionId }])
    expect(await tx.rows('SELECT source_id, space_id, item_id FROM library_space_items'))
      .toEqual([{ source_id: sourceId, space_id: spaceId, item_id: itemId }])
    for (const table of ['library_item_saves', 'library_item_recents', 'project_catalog_items']) {
      expect(await tx.rows(`SELECT item_id FROM ${table}`)).toEqual([{ item_id: itemId }])
    }
    expect(await tx.rows('SELECT library_space_id FROM conversations')).toEqual([{ library_space_id: spaceId }])
    expect(await tx.rows('SELECT kind, file_id, library_version_id FROM message_files ORDER BY position')).toEqual([
      { kind: 'library-version', file_id: null, library_version_id: versionId },
      { kind: 'library', file_id: legacyFileId, library_version_id: null },
      { kind: 'attachment', file_id: legacyFileId, library_version_id: null },
    ])
    expect(await tx.rows('SELECT version_id FROM turn_library_inputs')).toEqual([{ version_id: versionId }])
    expect(await tx.rows('SELECT payload FROM conversation_events')).toEqual([{ payload: { message: {
      id: messageId, fileRefs: [{ kind: 'library-version', id: versionId }, { kind: 'library', id: legacyFileId }],
    } } }])
    expect(await tx.rows('SELECT scope_id, payload_hash, result FROM idempotency_requests ORDER BY operation')).toEqual([
      { scope_id: sourceId, payload_hash: requestPayloadHash(itemInput), result: { id: itemId, sourceId, versionId, spaceIds: [spaceId], name: 'local.md' } },
      { scope_id: sourceId, payload_hash: requestPayloadHash(spaceInput), result: { id: spaceId, sourceId, name: 'Notes' } },
    ])
    expect(await tx.rows('SELECT conversation_id FROM conversation_legacy_ids')).toEqual([{ conversation_id: 1 }])
    expect(await tx.rows('SELECT turn_id FROM execution_jobs')).toEqual([{ turn_id: turnId }])
    if (engine === 'postgres') {
      expect(await tx.rows(`SELECT nextval(pg_get_serial_sequence('conversations', 'id')) AS next`)).toEqual([{ next: 11 }])
    } else if (engine === 'sqlite') {
      expect(await tx.rows(`SELECT seq FROM sqlite_sequence WHERE name = 'conversations'`)).toEqual([{ seq: 10 }])
    }
  })

  const actor = { workspaceId: 'workspace', userId: 'owner' }
  const library = createLibraryService(auditDatabase(db), { blobs })
  await expect(library.preview(actor, oldItem, oldVersion)).resolves.toEqual({ name: 'local.md', text: fileText })
  await expect(library.download(actor, itemId)).resolves.toMatchObject({ name: 'local.md', bytes: new Uint8Array(fileBytes) })
  await expect(library.createSpace(actor, 'library-key', spaceInput)).resolves.toMatchObject({ id: spaceId, sourceId })
  await expect(library.addItem(actor, 'library-key', itemInput)).resolves.toMatchObject({ id: itemId, sourceId, versionId, spaceIds: [spaceId] })

  await expect(db.transaction(tx => tx.run(`UPDATE library_space_items SET source_id = 2
    WHERE workspace_id = 'workspace' AND space_id = CAST($1 AS BIGINT) AND item_id = CAST($2 AS BIGINT)`,
  [spaceId, itemId]))).rejects.toMatchObject({ code: '23503' })
})
