const sqliteTypes = {
  uuid: 'TEXT',
  text: 'TEXT',
  'text-list': 'TEXT',
  integer: 'INTEGER',
  bigint: 'INTEGER',
  boolean: 'INTEGER',
  json: 'TEXT',
  instant: 'INTEGER',
}

export const epochMilliseconds = `(CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER))`

const codePattern = `code REGEXP '^[a-z][a-z0-9]*([-_][a-z0-9]+)*$'`
const codeCheck = `(code GLOB '[a-z]*' AND code NOT GLOB '*[^a-z0-9_-]*'
        AND code NOT GLOB '*[-_][-_]*' AND code NOT GLOB '*[-_]' AND instr(code, char(0)) = 0)`
const sourceCodePattern = `source_code REGEXP '^[a-z][a-z0-9]*(-[a-z0-9]+)*$'`
const sourceCodeCheck = `(source_code GLOB '[a-z]*' AND source_code NOT GLOB '*[^a-z0-9-]*'
        AND source_code NOT GLOB '*--*' AND source_code NOT GLOB '*-' AND instr(source_code, char(0)) = 0)`
function packageIdCheck(sql, id) {
  return sql.replace(`${id} REGEXP '^[a-z0-9]+(-[a-z0-9]+)*$'`,
    `(${id} GLOB '[a-z0-9]*' AND ${id} NOT GLOB '*[^a-z0-9-]*'
        AND ${id} NOT GLOB '*--*' AND ${id} NOT GLOB '*-' AND instr(${id}, char(0)) = 0)`)
}

function identifier(value) {
  return `"${value.replaceAll('"', '""')}"`
}

function literal(value) {
  if (value?.randomUsername) return "('user_' || lower(hex(randomblob(16))))"
  if (typeof value === 'string') return `'${value.replaceAll("'", "''")}'`
  if (typeof value === 'boolean') return value ? '1' : '0'
  return String(value)
}

function condition(expression, names) {
  const username = "username REGEXP '^[a-z0-9][a-z0-9._-]{0,63}$'"
  const validUsername = "(username GLOB '[a-z0-9]*' AND username NOT GLOB '*[^a-z0-9._-]*' AND instr(username, char(0)) = 0)"
  const sql = ['skill_code', 'plugin_code', 'category_id'].reduce(packageIdCheck,
    expression.replace(username, validUsername).replace(codePattern, codeCheck).replace(sourceCodePattern, sourceCodeCheck))
  // Keep string literals and already quoted identifiers separate from names and functions.
  return sql.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|[a-z_][a-z_0-9]*/gi, (token) => {
    if (token.toLowerCase() === 'char_length') return 'length'
    if (token.toLowerCase() === 'regexp') throw new Error('Unsupported SQLite regular expression in schema')
    return names.has(token) ? identifier(token) : token
  })
}

function fieldChecks(column, name) {
  const checks = []
  if (column.type === 'boolean') checks.push(`${name} IN (0, 1)`)
  if (column.type === 'json') checks.push(`json_valid(${name})`)
  if (column.type === 'text-list') checks.push(`CASE WHEN json_valid(${name}) THEN json_type(${name}) = 'array' ELSE 0 END`)
  if (column.limit !== undefined) checks.push(`length(${name}) <= ${column.limit}`)
  if (column.byteLimit !== undefined) checks.push(`length(CAST(${name} AS BLOB)) <= ${column.byteLimit}`)
  return checks.map((check) => ` CHECK (${name} IS NULL OR (${check}))`).join('')
}

function renderColumn(column, autoincrement) {
  const name = identifier(column.name)
  if (column.identity) return `${name} INTEGER PRIMARY KEY${autoincrement ? ' AUTOINCREMENT' : ''}`
  const parts = [name, sqliteTypes[column.type]]
  if (column.generatedValue !== undefined) parts.push(`GENERATED ALWAYS AS (${literal(column.generatedValue)}) STORED`)
  if (!column.nullable) parts.push('NOT NULL')
  if (column.default !== undefined) {
    const value = column.default?.now ? epochMilliseconds : literal(column.default)
    parts.push('DEFAULT', value)
  }
  return parts.join(' ') + fieldChecks(column, name)
}

function renderConstraint(constraint, names) {
  const prefix = `CONSTRAINT ${identifier(constraint.name)}`
  if (constraint.kind === 'check') return `${prefix} CHECK (${condition(constraint.expression, names)})`

  const columns = constraint.columns.map(identifier).join(', ')
  if (constraint.kind === 'primary') return `${prefix} PRIMARY KEY (${columns})`
  if (constraint.kind === 'unique') return `${prefix} UNIQUE (${columns})`

  const parentColumns = constraint.references.columns.map(identifier).join(', ')
  const target = `${identifier(constraint.references.table)} (${parentColumns})`
  const onDelete = constraint.onDelete ? ` ON DELETE ${constraint.onDelete.toUpperCase()}` : ''
  const deferred = constraint.deferred ? ' DEFERRABLE INITIALLY DEFERRED' : ''
  return `${prefix} FOREIGN KEY (${columns}) REFERENCES ${target}${onDelete}${deferred}`
}

function renderTable(table) {
  const names = new Set(table.columns.map(({ name }) => name))
  const constraints = table.columns.some(({ identity }) => identity)
    ? table.constraints.filter(({ kind }) => kind !== 'primary')
    : table.constraints
  const fields = [...table.columns.map(column => renderColumn(column, table.sqliteAutoincrement)), ...constraints.map((constraint) => renderConstraint(constraint, names))]
  return `CREATE TABLE ${identifier(table.name)} (\n  ${fields.join(',\n  ')}\n) STRICT;`
}

function renderIndexes(table) {
  const names = new Set(table.columns.map(({ name }) => name))
  return table.indexes.map((index) => {
    const columns = index.columns.map((field) => condition(field, names)).join(', ')
    const where = index.where ? ` WHERE ${condition(index.where, names)}` : ''
    const unique = index.unique ? 'UNIQUE ' : ''
    return `CREATE ${unique}INDEX ${identifier(index.name)} ON ${identifier(table.name)} (${columns})${where};`
  })
}

export function sqliteStatements(tables) {
  const definitions = tables.map(renderTable)
  const indexes = tables.flatMap(renderIndexes)
  return [...definitions, ...indexes]
}

export function renderSqlite(tables) {
  return ['PRAGMA foreign_keys = ON;', 'BEGIN;', ...sqliteStatements(tables), 'COMMIT;'].join('\n\n') + '\n'
}
