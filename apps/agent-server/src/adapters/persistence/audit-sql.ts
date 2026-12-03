import type { Engine } from './database.js'

export const auditFields: readonly string[] = ['created_at', 'updated_at', 'created_by_user_id', 'updated_by_user_id']

export type AuditContext = { engine: Engine; table: string; actor: string; now: string }
export type Token = { text: string; start: number; end: number; depth: number }

// Repository SQL uses numbered parameters, standard quoted literals and identifiers.
// Keep offsets so nested expressions and literal text survive rewrites verbatim.
const lexical = /--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\$\d+|\w+|[^\s]/g

export function tokens(sql: string): Token[] {
  let depth = 0
  const result: Token[] = []
  for (const match of sql.matchAll(lexical)) {
    const text = match[0]
    if (text.startsWith('--') || text.startsWith('/*')) continue
    if (text === ')') depth--
    if (depth < 0) throw new Error('Unbalanced SQL')
    result.push({ text, start: match.index, end: match.index + text.length, depth })
    if (text === '(') depth++
  }
  if (depth !== 0) throw new Error('Unbalanced SQL')
  return result
}
