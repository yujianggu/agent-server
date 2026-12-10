import { expertIdentitySchemaStatements, schemaTablesV62, schemaTablesV63 } from '../../../schema/index.mjs'
import type { Engine, Transaction } from './database.js'
import { insertWithIdentity } from './generated-identity.js'

const references = new Map(schemaTablesV62.flatMap(table => table.columns
  .filter(column => column.name === 'default_expert_id' || (column.name === 'expert_id' && table.name !== 'experts'))
  .map(column => [table.name, column.name] as const)))
const rebuilt = new Set(['experts', 'idempotency_requests', ...references.keys()])
// Keep every inbound foreign key attached when replacing the referenced tables.
for (let previousSize = 0; rebuilt.size !== previousSize;) {
  previousSize = rebuilt.size
  for (const table of schemaTablesV63) {
    if (table.constraints.some(key => key.references && rebuilt.has(key.references.table))) rebuilt.add(table.name)
  }
}
const tables = schemaTablesV63.filter(table => rebuilt.has(table.name))
type Table = (typeof tables)[number]
const lookup = 'v63_expert_ids'
const backup = (name: string) => `v63_data_${name}`
const replacement = (name: string) => `v63_next_${name}`
const quote = (name: string) => `"${name}"`
const expertCatalog = new Set(['experts', 'expert_revisions'])

// These retired presets existed in code only, so their valid historical references
// may have no row in the old experts table.
const retiredPresets = new Map([
  ['a433c800-75c6-4dcd-921d-5315e562cb33', { code: 'architecture-design', name: '架构设计' }],
  ['e55cd4de-22e3-4a0c-807d-487ed0425a20', { code: 'code-review', name: '代码评审' }],
  ['9a403794-3cdc-4c58-b923-a89b304e84de', { code: 'technical-writing', name: '文档整理' }],
])

function jsonReference(table: string, engine: Engine) {
  if (table === 'conversation_events') {
    return engine === 'postgres' ? "original.payload #>> '{turn,expert,id}'"
      : jsonExtract(engine, 'original.payload', '$.turn.expert.id')
  }
  if (table === 'idempotency_requests') {
    const value = engine === 'postgres' ? "original.result ->> 'expertId'" : jsonExtract(engine, 'original.result', '$.expertId')
    return `CASE WHEN original.operation = 'create-expert' THEN ${value} END`
  }
}

function jsonExtract(engine: 'sqlite' | 'mysql', column: string, path: string) {
  const expression = `JSON_EXTRACT(${column}, '${path}')`
  return engine === 'mysql' ? `JSON_UNQUOTE(${expression})` : expression
}

function textCast(engine: Engine, value: string) {
  return `CAST(${value} AS ${engine === 'mysql' ? 'CHAR' : 'TEXT'})`
}

function reference(table: string, engine: Engine) {
  const column = references.get(table)
  return column ? textCast(engine, `original.${quote(column)}`) : jsonReference(table, engine)
}

function normalizedId(engine: Engine, value: string) {
  return engine === 'mysql' ? `LOWER(CAST(${value} AS CHAR CHARACTER SET utf8mb4)) COLLATE utf8mb4_0900_bin` : `LOWER(${value})`
}

function joinExpertMap(engine: Engine, value: string) {
  return `LEFT JOIN ${lookup} mapped ON mapped.workspace_id = original.workspace_id AND mapped.old_id = ${normalizedId(engine, value)}`
}

type RetiredExpert = { workspaceId: string; oldId: string; ownerId: string; code: string; name: string }

async function inspectRetiredReferences(tx: Transaction, engine: Engine): Promise<RetiredExpert[]> {
  const retired = new Map<string, RetiredExpert>()
  for (const table of tables) {
    const value = reference(table.name, engine)
    if (!value) continue
    const missing = await tx.rows<{ workspace_id: string; old_id: string }>(`SELECT DISTINCT original.workspace_id,
      ${normalizedId(engine, value)} AS old_id FROM ${quote(table.name)} original ${joinExpertMap(engine, value)}
      WHERE ${value} IS NOT NULL AND mapped.expert_id IS NULL`)
    for (const { workspace_id: workspaceId, old_id: oldId } of missing) {
      const preset = retiredPresets.get(oldId)
      if (!preset) throw new Error(`Cannot migrate expert reference in ${table.name}: ${oldId} in workspace ${workspaceId}`)
      const key = JSON.stringify([workspaceId, oldId])
      if (retired.has(key)) continue
      const [owner] = await tx.rows<{ user_id: string }>(`SELECT user_id FROM workspace_memberships WHERE workspace_id = $1
        ORDER BY active DESC, user_id LIMIT 1`, [workspaceId])
      if (!owner) throw new Error(`Cannot migrate retired expert ${oldId}: workspace ${workspaceId} has no member`)
      retired.set(key, { workspaceId, ownerId: owner.user_id, oldId, ...preset })
    }
  }
  return [...retired.values()]
}

function jsonColumn(engine: Engine, column: string, path: string, original: string) {
  const value = textCast(engine, 'mapped.expert_id')
  const expression = engine === 'postgres'
    ? `jsonb_set(${original}, '{${path.replaceAll('.', ',')}}', to_jsonb(${value}), FALSE)`
    : `JSON_SET(${original}, '$.${path}', ${value})`
  return `CASE WHEN mapped.expert_id IS NULL THEN ${original} ELSE ${expression} END AS ${column}`
}

function selectColumns(table: Table, columns: string[], engine: Engine) {
  return columns.map(column => {
    const original = `original.${quote(column)}`
    if (column === references.get(table.name)) return `mapped.expert_id AS ${quote(column)}`
    if (table.name === 'conversation_events' && column === 'payload') return jsonColumn(engine, column, 'turn.expert.id', original)
    if (table.name === 'idempotency_requests' && column === 'result') return jsonColumn(engine, column, 'expertId', original)
    if (engine === 'postgres' && table.utcTimestamps && table.columns.some(field => field.name === column && field.type === 'instant')
        && !schemaTablesV62.find(previous => previous.name === table.name)?.utcTimestamps) return `${original} AT TIME ZONE 'UTC' AS ${quote(column)}`
    return original
  }).join(', ')
}

async function copyRows(tx: Transaction, engine: Engine, table: Table, source: string, destination: string) {
  const columns = table.columns.filter(column => column.generatedValue === undefined).map(column => column.name)
  const value = reference(table.name, engine)
  const join = value ? joinExpertMap(engine, value) : ''
  await tx.exec(`INSERT INTO ${quote(destination)} (${columns.map(quote).join(', ')})
    SELECT ${selectColumns(table, columns, engine)} FROM ${quote(source)} original ${join}`)
}

async function writeRetiredExperts(tx: Transaction, engine: Engine, items: RetiredExpert[], name: (value: string) => string) {
  const now = new Date()
  const experts = quote(name('experts'))
  const revisions = quote(name('expert_revisions'))
  for (const { workspaceId, ownerId, oldId, code, name: title } of items) {
    const id = await insertWithIdentity(tx, `INSERT INTO ${experts} (workspace_id, owner_id, code, enabled, version, removed_at,
      created_at, updated_at, created_by_user_id, updated_by_user_id)
      VALUES ($1, $2, $3, FALSE, $4, $5, $5, $5, 'system', 'system')`, [workspaceId, ownerId, code, 1, now])
    if (!id) throw new Error('Expected generated ID for retired expert')
    await tx.run(`INSERT INTO ${revisions} (workspace_id, expert_id, version, name, description, category, instruction, skill_ids,
      plugin_ids, created_at, updated_at, created_by_user_id, updated_by_user_id)
      VALUES ($1, CAST($2 AS BIGINT), 1, $3, '', '研发协作', '', $4, $4, $5, $5, 'system', 'system')`,
    [workspaceId, id, title, engine === 'postgres' ? '{}' : '[]', now])
    await tx.run(`INSERT INTO ${lookup} (workspace_id, old_id, expert_id) VALUES ($1, $2, CAST($3 AS BIGINT))`, [workspaceId, oldId, id])
  }
}

type Counters = Map<string, string | null>

async function readCounters(tx: Transaction, engine: Engine): Promise<Counters> {
  if (engine === 'mysql') {
    const [settings] = await tx.rows<{ stats_expiry: string | number }>('SELECT @@SESSION.information_schema_stats_expiry AS stats_expiry')
    const expiry = String(settings?.stats_expiry)
    if (!/^\d+$/u.test(expiry)) throw new Error('Could not read MySQL statistics expiry')
    await tx.exec('SET SESSION information_schema_stats_expiry = 0')
    try {
      const counters = await tx.rows<{ table_name: string; value: string | number | null }>(`SELECT table_name AS table_name,
        auto_increment AS value FROM information_schema.tables WHERE table_schema = DATABASE()`)
      return new Map(counters.filter(row => rebuilt.has(row.table_name)).map(row => [row.table_name, row.value == null ? null : String(row.value)]))
    } finally {
      await tx.exec(`SET SESSION information_schema_stats_expiry = ${expiry}`)
    }
  }
  const counters: Counters = new Map()
  for (const table of tables) {
    if (engine === 'sqlite' && !table.sqliteAutoincrement) continue
    const sql = engine === 'sqlite' ? 'SELECT seq AS value FROM sqlite_sequence WHERE name = $1'
      : "SELECT pg_sequence_last_value(pg_get_serial_sequence($1, 'id')::regclass) AS value"
    const [row] = await tx.rows<{ value: string | number | null }>(sql, [table.name])
    counters.set(table.name, row?.value == null ? null : String(row.value))
  }
  return counters
}

async function restoreCounter(tx: Transaction, engine: Engine, name: string, value: string | null) {
  if (engine === 'postgres') {
    await tx.rows(`SELECT setval(pg_get_serial_sequence($1, 'id'), last_id) FROM (
      SELECT GREATEST(MAX(id), CAST($2 AS BIGINT)) AS last_id FROM ${quote(name)}
    ) previous WHERE last_id IS NOT NULL`, [name, value])
  } else if (engine === 'sqlite' && value) {
    await tx.run('INSERT INTO sqlite_sequence (name, seq) SELECT $1, 0 WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = $1)', [name])
    await tx.run('UPDATE sqlite_sequence SET seq = MAX(seq, CAST($2 AS INTEGER)) WHERE name = $1', [name, value])
  } else if (engine === 'mysql' && value && /^[1-9][0-9]*$/u.test(value)) {
    await tx.exec(`ALTER TABLE ${quote(name)} AUTO_INCREMENT = ${value}`)
  }
}

async function copyToSchema(tx: Transaction, engine: Engine, retired: RetiredExpert[], counters: Counters,
  source: (name: string) => string, destination: (name: string) => string, definitions: string[]) {
  const first = engine === 'mysql' ? definitions.filter(sql => !/^(ALTER TABLE|CREATE TRIGGER)/u.test(sql))
    : definitions.filter(sql => sql.startsWith('CREATE TABLE'))
  const rest = definitions.filter(sql => !first.includes(sql))
  for (const sql of first) await tx.exec(sql)
  for (const table of tables.filter(({ name }) => expertCatalog.has(name))) {
    await copyRows(tx, engine, table, source(table.name), destination(table.name))
    await restoreCounter(tx, engine, destination(table.name), counters.get(table.name) ?? null)
  }
  await writeRetiredExperts(tx, engine, retired, destination)
  for (const table of tables.filter(({ name }) => !expertCatalog.has(name))) {
    await copyRows(tx, engine, table, source(table.name), destination(table.name))
    await restoreCounter(tx, engine, destination(table.name), counters.get(table.name) ?? null)
  }
  for (const sql of rest) await tx.exec(sql)
}

async function dropMysqlCopies(tx: Transaction, copies: string[]) {
  await tx.exec('SET SESSION foreign_key_checks = 0')
  try {
    await tx.exec(`DROP TABLE IF EXISTS ${copies.map(quote).join(', ')}`)
  } finally {
    await tx.exec('SET SESSION foreign_key_checks = 1')
  }
}

function mysqlDefinitions() {
  return expertIdentitySchemaStatements('mysql', tables.map((table, index) => ({
    ...table, name: replacement(table.name), constraints: table.constraints.map((key, keyIndex) => {
      if (key.references) return { ...key, name: `v63_fk_${index}_${keyIndex}`, references: {
        ...key.references, table: rebuilt.has(key.references.table) ? replacement(key.references.table) : key.references.table,
      } }
      return key.kind === 'check' ? { ...key, name: `v63_ck_${index}_${keyIndex}` } : key
    }),
  })))
}

async function swapMysql(tx: Transaction, retired: RetiredExpert[], counters: Counters, names: string[]) {
  await dropMysqlCopies(tx, names.map(replacement))
  await copyToSchema(tx, 'mysql', retired, counters, name => name, replacement, mysqlDefinitions())
  const moves = [...names.map(name => [name, backup(name)]), ...names.map(name => [replacement(name), name])]
  await tx.exec(`RENAME TABLE ${moves.map(pair => pair.map(quote).join(' TO ')).join(', ')}`)
}

export async function migrateExpertIds(tx: Transaction, engine: Engine, legacySchema: boolean) {
  const names = tables.map(table => table.name)
  if (legacySchema) {
    if (engine === 'postgres') await tx.exec(`LOCK TABLE ${names.map(quote).join(', ')} IN ACCESS EXCLUSIVE MODE`)
    const lifetime = engine === 'postgres' ? ' ON COMMIT DROP' : ''
    await tx.exec(`CREATE TEMPORARY TABLE ${lookup}${lifetime} AS SELECT workspace_id,
      ${normalizedId(engine, textCast(engine, 'expert_id'))} AS old_id, id AS expert_id FROM experts`)
    try {
      await tx.exec(`CREATE UNIQUE INDEX v63_expert_old_id ON ${lookup} (workspace_id, old_id)`)
      const retired = await inspectRetiredReferences(tx, engine)
      const counters = await readCounters(tx, engine)
      if (engine === 'mysql') await swapMysql(tx, retired, counters, names)
      else {
        for (const name of names) await tx.exec(`CREATE TEMPORARY TABLE ${quote(backup(name))}${lifetime} AS SELECT * FROM ${quote(name)}`)
        if (engine === 'postgres') await tx.exec(`DROP TABLE ${names.map(quote).join(', ')}`)
        else for (const name of names) await tx.exec(`DROP TABLE ${quote(name)}`)
        await copyToSchema(tx, engine, retired, counters, backup, name => name, expertIdentitySchemaStatements(engine, tables))
        if (engine === 'sqlite') for (const name of names) await tx.exec(`DROP TABLE temp.${quote(backup(name))}`)
      }
    } finally {
      if (engine === 'mysql') await tx.exec(`DROP TEMPORARY TABLE ${lookup}`)
    }
    if (engine === 'sqlite') await tx.exec(`DROP TABLE temp.${lookup}`)
  }
  if (engine === 'mysql') {
    // The rename is atomic. A restart after it can discard backups and publish the marker.
    await dropMysqlCopies(tx, names.map(backup))
    await tx.exec('START TRANSACTION')
  }
}
