import { auditFields, tokens, type AuditContext, type Token } from './audit-sql.js'

const invalid = () => new Error('Audited INSERT requires explicit columns and matching VALUES or SELECT expressions')

// Split only at the current nesting level, keeping function arguments and quoted literals intact.
function expressions(sql: string, parts: Token[], depth: number) {
  const result: string[] = []
  let start = 0
  for (let end = 0; end <= parts.length; end++) {
    const part = parts[end]
    if (part && (part.text !== ',' || part.depth !== depth)) continue
    if (start === end) throw invalid()
    result.push(sql.slice(parts[start]!.start, parts[end - 1]!.end))
    start = end + 1
  }
  return result
}

function closing(parts: Token[], start: number) {
  if (parts[start]?.text !== '(') throw invalid()
  for (let end = start + 1; end < parts.length; end++) {
    if (parts[end]!.depth === 0 && parts[end]!.text === ')') return end
  }
  throw invalid()
}

function projection(columns: string[], { actor, now }: AuditContext) {
  const names = columns.map(name => name.replace(/^(["`])(.*)\1$/, '$2').toLowerCase())
  if (names.some(name => !/^\w+$/.test(name)) || new Set(names).size !== names.length) throw invalid()
  const business = names.flatMap((name, i) => auditFields.includes(name) ? [] : [i])
  const created = names.indexOf('created_at')
  return {
    columns: [...business.map(i => columns[i]), ...auditFields].join(', '),
    stamp(values: string[]) {
      if (values.length !== names.length || values.some(v => /^(?:\w+\.)?\*$/.test(v))) throw invalid()
      const original = values[created]
      const at = original && !/^(?:DEFAULT|NULL|clock_timestamp\(\))$/i.test(original)
        ? `COALESCE(${original}, ${now})` : now
      return [...business.map(i => values[i]), at, at, actor, actor].join(', ')
    },
  }
}

export function auditInsert(sql: string, context: AuditContext): string {
  const parts = tokens(sql)
  // The caller accepts INSERT INTO <table>. Require a column list even for single-row writes.
  const end = closing(parts, 3)
  const { columns, stamp } = projection(expressions(sql, parts.slice(4, end), 1), context)
  const prefix = `${sql.slice(0, parts[3]!.start)}(${columns})`
  const source = parts[end + 1]?.text.toUpperCase()
  // Upserts must use ON CONFLICT so the application can also audit the update path.
  if (parts.some((t, i) => !t.depth && t.text.toUpperCase() === 'ON'
    && parts[i + 1]?.text.toUpperCase() === 'DUPLICATE')) throw invalid()
  let pos = end + 2

  if (source === 'VALUES') {
    const rows: string[] = []
    while (true) {
      const stop = closing(parts, pos)
      rows.push(`(${stamp(expressions(sql, parts.slice(pos + 1, stop), 1))})`)
      pos = stop + 1
      if (parts[pos]?.text !== ',') break
      pos++
    }
    if (parts[pos] && !/^(ON|RETURNING)$/i.test(parts[pos]!.text)) throw invalid()
    return `${prefix} VALUES ${rows.join(', ')}${sql.slice(parts[pos - 1]!.end)}`
  }

  if (source === 'SELECT') {
    const select = parts.slice(pos)
    if (select.some(t => t.depth === 0 && /^(UNION|EXCEPT|INTERSECT)$/i.test(t.text))) throw invalid()
    const stop = select.findIndex(t => t.depth === 0 && /^(FROM|WHERE|ON|RETURNING)$/i.test(t.text))
    const list = stop < 0 ? select : select.slice(0, stop)
    const values = stamp(expressions(sql, list, 0))
    return `${prefix} SELECT ${values}${sql.slice(list.at(-1)!.end)}`
  }
  throw invalid()
}
