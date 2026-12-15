type Dialect = 'sqlite' | 'mysql'
type Parameter = string | number | bigint | null

const protectedText = /'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|--[^\n]*|\/\*[\s\S]*?\*\//g
const lock = /\bFOR\s+(?:NO\s+KEY\s+UPDATE|UPDATE|(?:KEY\s+)?SHARE)(?:\s+OF\s+\w+(?:\s*,\s*\w+)*)?(?:\s+SKIP\s+LOCKED)?/gi
const ignore = /\bON\s+CONFLICT(?:\s*\([^)]+\)(?:\s+WHERE\s+removed_at IS NULL)?)?\s+DO\s+NOTHING\s*;?\s*$/i
const upsert = /\bON\s+CONFLICT\s*\(([\w,\s]+)\)\s+DO\s+UPDATE\s+SET\b/i
const sqliteNow = "CAST(round(unixepoch('subsec') * 1000) AS INTEGER)"

function mysqlUpsert(sql: string): string {
  const table = /^\s*INSERT\s+INTO\s+(\w+)/i.exec(sql)?.[1]
  if (!table || !upsert.test(sql)) return sql
  // MySQL checks every unique index. Reject a collision on a different business
  // key using a failing scalar subquery (ER_SUBQUERY_NO_1_ROW) before any assignments.
  return sql.replace(upsert, (_match, keys: string) => {
    const same = keys.split(',').map(k => `${table}.${k.trim()} = incoming.${k.trim()}`).join(' AND ')
    return `AS incoming ON DUPLICATE KEY UPDATE id = IF(${same}, ${table}.id, (SELECT 1 UNION ALL SELECT 2)),`
  }).replace(/\bEXCLUDED\.(\w+)/gi, 'incoming.$1')
}

function bind(engine: Dialect, value: unknown, instant: boolean): Parameter {
  if (value == null) return null
  const parsed = instant && typeof value === 'string' ? new Date(value) : value
  if (parsed instanceof Date) {
    const iso = parsed.toISOString()
    return engine === 'sqlite' ? parsed.getTime() : iso.slice(0, -1).replace('T', ' ')
  }
  if (typeof parsed === 'boolean') return Number(parsed)
  if (typeof parsed === 'string' || typeof parsed === 'number' || typeof parsed === 'bigint') return parsed
  return JSON.stringify(parsed)
}

// Only the small dialect shared by repository queries is translated. DDL goes
// through exec() unchanged. User input is always bound separately by the driver.
export function prepareSql(engine: Dialect, source: string, values: unknown[] = []) {
  const protectedParts: string[] = []
  const masked = source.replace(protectedText, part => `\0${protectedParts.push(part) - 1}\0`)
  const instants = new Set(Array.from(masked.matchAll(/\$(\d+)::timestamptz\b/gi), m => Number(m[1])))
  const common = masked
    .replace(/::(?:uuid|text|jsonb|integer|bigint|timestamptz|boolean)\b/gi, '')
    .replace(/\b(?:clock_timestamp|now)\(\)/gi, engine === 'mysql' ? 'UTC_TIMESTAMP(3)' : sqliteNow)
    .replace(/\bstrpos\(/gi, 'instr(')
  const ignoreDuplicate = engine === 'mysql' && ignore.test(common)
  const dialectSql = engine === 'sqlite' ? common.replace(lock, '')
    : mysqlUpsert(common.replace(ignore, '').replace(/\bFOR NO KEY UPDATE\b/gi, 'FOR UPDATE')
      .replace(/\bFOR KEY SHARE\b/gi, 'FOR SHARE')
      .replace(/\bCAST\(\s*(\$\d+)\s+AS\s+BIGINT\s*\)/gi, 'CAST($1 AS SIGNED)'))
  const params: Parameter[] = []
  const sql = dialectSql.replace(/\$(\d+)/g, (_match, n: string) => {
    const index = Number(n)
    if (index < 1 || index > values.length) throw new RangeError(`Missing SQL parameter ${n}`)
    params.push(bind(engine, values[index - 1], instants.has(index)))
    return '?'
  }).replace(/\0(\d+)\0/g, (_match, n: string) => protectedParts[Number(n)]!)
  return { sql, params, ignoreDuplicate, guardedUpsert: engine === 'mysql' && upsert.test(common) }
}

const booleans = new Set(['active', 'enabled', 'can_read', 'pinned', 'saved', 'has_library_history', 'has_expert_history',
  'reviewable', 'sync_managed'])
const json = new Set(['plugin_skills', 'payload', 'result', 'expert_resources', 'skill_ids', 'plugin_ids', 'skillIds', 'pluginIds',
  'space_ids', 'previous_library_inputs', 'file_refs', 'tags', 'installation_metadata', 'metadata_overrides',
  'config_snapshot', 'plan', 'before_metadata', 'after_metadata'])

// Preserve exact 64-bit integers in JSON while keeping small counts and timestamps numeric.
export function decodeInt64(value: string | bigint): number | string {
  const number = Number(value)
  return Number.isSafeInteger(number) ? number : String(value)
}

function decode(key: string, raw: unknown) {
  const value = Buffer.isBuffer(raw) ? raw.toString('utf8') : typeof raw === 'bigint' ? decodeInt64(raw) : raw
  if (value == null) return value
  if (booleans.has(key)) return value === 1 || value === 1n || value === true
  if (typeof value === 'string' && json.has(key)) return JSON.parse(value) as unknown
  if (typeof value === 'number' && (key.endsWith('_at') || key.endsWith('_until') || key === 'sort_time')) {
    return new Date(value)
  }
  return value
}

export function decodeRow<T extends Record<string, unknown>>(row: Record<string, unknown>): T {
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [key, decode(key, value)])) as T
}

export function constraintError(error: unknown, code: string) {
  return Object.assign(new Error('Database constraint violation', { cause: error }), { code })
}
