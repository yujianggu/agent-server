const identifier = (name) => '`' + name.replaceAll('`', '``') + '`'
const string = (value) => "'" + value.replaceAll("'", "''") + "'"

function mysqlType(column) {
  switch (column.type) {
    case 'uuid': return 'CHAR(36) CHARACTER SET ascii COLLATE ascii_bin'
    case 'text': {
      if (column.byteLimit) return `VARBINARY(${column.byteLimit})`
      const limit = column.mysqlLimit ?? column.limit
      return limit ? `VARCHAR(${limit})` : 'LONGTEXT'
    }
    case 'text-list':
    case 'json': return 'JSON'
    case 'integer': return 'INT'
    case 'bigint': return 'BIGINT'
    case 'boolean': return 'BOOLEAN'
    case 'instant': return `DATETIME(${column.precision ?? 3})`
    default: throw new Error(`Unknown MySQL column type ${column.type}`)
  }
}

function expressionSql(expression, columns) {
  return expression.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|[a-z_][a-z0-9_]*/gi, (token) => {
    const name = token.startsWith('"') ? token.slice(1, -1).replaceAll('""', '"') : token
    return columns.has(name) ? identifier(name) : token
  })
}

function defaultSql(column, value) {
  if (value?.now) return `(UTC_TIMESTAMP(${column.precision ?? 3}))`
  if (typeof value !== 'string') return String(value).toUpperCase()
  return mysqlType(column) === 'LONGTEXT' ? `(${string(value)})` : string(value)
}

function columnSql(column, staged) {
  const name = identifier(column.name)
  const value = column.generatedValue ?? column.default
  const options = [
    (!column.nullable || column.generatedValue !== undefined) && !staged && 'NOT NULL',
    column.identity && 'AUTO_INCREMENT',
    value !== undefined && `DEFAULT ${defaultSql(column, value)}`,
    column.generatedValue !== undefined && `CHECK (${name} = ${string(column.generatedValue)})`,
    column.type === 'boolean' && `CHECK (${name} IN (0, 1))`,
    column.type === 'text-list' && `CHECK (JSON_TYPE(${name}) = 'ARRAY')`,
  ].filter(Boolean)
  return [name, mysqlType(column), ...options].join(' ')
}

function indexPart(term, columns) {
  const [expression, direction] = term.split(/\s+(?=(?:ASC|DESC)$)/i)
  const column = columns.get(expression) ?? columns.get(/^lower\((\w+)\)$/i.exec(expression)?.[1])
  if (!column || mysqlType(column) === 'LONGTEXT') throw new Error(`MySQL requires a bounded key for ${term}`)
  const sql = expressionSql(expression, columns)
  return {
    column, expression: sql, direction,
    key: [columns.has(expression) ? sql : `(${sql})`, direction].filter(Boolean).join(' '),
  }
}

function indexSql(table, index, columns) {
  const parts = index.columns.map(term => indexPart(term, columns))
  const keys = parts.map(part => part.key)
  let generated
  if (index.unique && index.where) {
    // MySQL unique indexes permit multiple NULLs. Guard one key part to keep the other parts searchable.
    const last = parts.at(-1)
    const name = identifier(`_${index.name}`)
    const predicate = expressionSql(index.where, columns)
    generated = `${name} ${mysqlType(last.column)} GENERATED ALWAYS AS (CASE WHEN ${predicate} THEN ${last.expression} ELSE NULL END) VIRTUAL`
    keys[keys.length - 1] = [name, last.direction].filter(Boolean).join(' ')
  }
  const unique = index.unique ? 'UNIQUE ' : ''
  return {
    generated,
    statement: `CREATE ${unique}INDEX ${identifier(index.name)} ON ${identifier(table.name)} (${keys.join(', ')});`,
  }
}

function constraintSql(constraint, columns) {
  if (constraint.kind === 'primary') return `PRIMARY KEY (${constraint.columns.map(identifier).join(', ')})`
  const name = `CONSTRAINT ${identifier(constraint.name)}`
  if (constraint.kind === 'check') return `${name} CHECK (${expressionSql(constraint.expression, columns)})`
  return `${name} UNIQUE (${constraint.columns.map(identifier).join(', ')})`
}

function foreignKeySql(table, key) {
  const target = `${identifier(key.references.table)} (${key.references.columns.map(identifier).join(', ')})`
  const action = key.onDelete ? ` ON DELETE ${key.onDelete.toUpperCase()}` : ''
  return `ALTER TABLE ${identifier(table.name)} ADD CONSTRAINT ${identifier(key.name)} FOREIGN KEY (${key.columns.map(identifier).join(', ')}) REFERENCES ${target}${action};`
}

export function mysqlStatements(tables) {
  const create = []
  const indexes = []
  const foreignKeys = []
  for (const table of tables) {
    const columns = new Map(table.columns.map(column => [column.name, column]))
    const foreign = table.constraints.filter(key => key.kind === 'foreign')
    // The expert revision pointer must start NULL, then be set to the new revision in the same transaction.
    const staged = new Set(foreign.filter(key => key.deferred).map(key => key.columns.at(-1)))
    const tableIndexes = table.indexes.map(index => indexSql(table, index, columns))
    const parts = [
      ...table.columns.map(column => columnSql(column, staged.has(column.name))),
      ...tableIndexes.flatMap(index => index.generated ? [index.generated] : []),
      ...table.constraints.filter(key => key.kind !== 'foreign').map(key => constraintSql(key, columns)),
    ]
    const tableSql = `CREATE TABLE ${identifier(table.name)} (\n  ${parts.join(',\n  ')}\n) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;`
    create.push(staged.size ? `-- Set the staged revision pointer in the same transaction.\n${tableSql}` : tableSql)
    indexes.push(...tableIndexes.map(index => index.statement))
    foreignKeys.push(...foreign.map(key => foreignKeySql(table, key)))
  }
  return [...create, ...indexes, ...foreignKeys]
}

export function renderMysql(tables) {
  return mysqlStatements(tables).join('\n\n') + '\n'
}
