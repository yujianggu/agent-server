import { managedSkillIdSchema } from '@agent-server/protocol'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { isScalar, parseDocument } from 'yaml'
import { ServiceError } from '../../service-error.js'
import type { GitSkillFiles } from './git-repository.js'

function parseEntry(source: GitSkillFiles) {
  const entry = source.files.find(file => file.path === 'SKILL.md')
  if (!entry) throw new ServiceError('SKILL_ENTRY_INVALID', 422)
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.from(entry.content, 'base64'))
    const frontmatter = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)
    if (!frontmatter || text.includes('\0')) throw new Error('Invalid frontmatter')
    const yaml = parseDocument(frontmatter[1]!, { schema: 'failsafe', stringKeys: true })
    if (yaml.errors.length) throw new Error('Invalid YAML')
    const fields = yaml.toJS({ maxAliasCount: 0 }) as {
      name?: unknown; description?: unknown; author?: unknown; metadata?: { author?: unknown; version?: unknown }
    } | null
    if (typeof fields?.name !== 'string' || typeof fields.description !== 'string'
      || !fields.description.trim() || fields.description.length > 1024) throw new Error('Missing skill metadata')
    return { entry, text, name: fields.name, description: fields.description, author: fields.metadata?.author ?? fields.author,
      version: fields.metadata?.version, nameNode: yaml.get('name', true), body: text.slice(frontmatter[0].length) }
  } catch {
    throw new ServiceError('SKILL_ENTRY_INVALID', 422)
  }
}

export function validateRepositorySkillEntry(source: GitSkillFiles) {
  return normalizeSkillCode(parseEntry(source).name)
}

function displayField(value: unknown, limit: number) {
  if (typeof value !== 'string') return null
  const field = value.replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').trim()
  return field.slice(0, limit).replace(/[\uD800-\uDBFF]$/, '').trimEnd() || null
}

export function repositorySkillMetadata(source: GitSkillFiles) {
  const { name, description, author, version } = parseEntry(source)
  const skillCode = normalizeSkillCode(name)
  const title = displayField(name, 80)
  const summary = displayField(description, 500)
  if (!title || !summary) throw new ServiceError('SKILL_ENTRY_INVALID', 422)
  return { skillCode, title, summary, authorName: displayField(author, 128), upstreamVersion: displayField(version, 128) }
}

export function normalizeSkillCode(name: string) {
  const code = name.trim().toLowerCase().normalize('NFC')
  if (!code || code.length > 255 || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(name)) throw new ServiceError('SKILL_ENTRY_INVALID', 422)
  return code
}

export function prepareManagedSkillImport(id: string, source: GitSkillFiles, renameFrom?: string): GitSkillFiles {
  const { entry, text, name, nameNode } = parseEntry(source)
  if (name === id) {
    if (renameFrom !== undefined && renameFrom !== name) throw new ServiceError('INVALID_INPUT', 400)
    return source
  }
  const importedName = managedSkillIdSchema.safeParse(name)
  if (!importedName.success) throw new ServiceError('SKILL_ENTRY_NAME_INVALID', 422)
  if (renameFrom !== name) {
    throw new ServiceError('SKILL_ENTRY_NAME_MISMATCH', 422, undefined, { importedSkillName: importedName.data })
  }
  if (!isScalar(nameNode) || !nameNode.range || !managedSkillIdSchema.safeParse(id).success) {
    throw new ServiceError('SKILL_ENTRY_INVALID', 422)
  }

  const yamlStart = text.indexOf('\n') + 1
  const [valueStart, valueEnd] = nameNode.range
  const start = yamlStart + valueStart
  const end = yamlStart + valueEnd
  let value = JSON.stringify(id)
  if (nameNode.type === 'BLOCK_LITERAL' || nameNode.type === 'BLOCK_FOLDED') {
    // A block value's range includes the header comment and the newline before the next key.
    const original = text.slice(start, end)
    value += /^[|>][+\-0-9]*([ \t]*#[^\r\n]*)/.exec(original)?.[1] ?? ''
    value += /(?:\r?\n)+$/.exec(original)?.[0] ?? ''
  }
  const content = Buffer.from(text.slice(0, start) + value + text.slice(end)).toString('base64')
  const rewritten = { ...source, files: source.files.map(file => file === entry ? { ...file, content } : file) }
  validateManagedSkillSource(id, rewritten)
  return rewritten
}

type MarkdownNode = { type: string; url?: string; children?: readonly MarkdownNode[] }

function validateReferences(body: string, source: GitSkillFiles) {
  const paths = new Set([...source.directories, ...source.files.map(file => file.path)])
  for (const path of paths) {
    const parts = path.split('/')
    for (let i = 1; i < parts.length; i++) paths.add(parts.slice(0, i).join('/'))
  }
  const pending: MarkdownNode[] = [fromMarkdown(body)]
  while (pending.length) {
    const node = pending.pop()!
    if (node.url && ['link', 'image', 'definition'].includes(node.type)) {
      checkReference(node.url, paths)
    }
    for (const child of node.children ?? []) pending.push(child)
  }
}

function checkReference(url: string, paths: ReadonlySet<string>) {
  if (/^(?:[#?]|\/\/|[a-z][a-z0-9+.-]*:)/i.test(url)) return
  const parts: string[] = []
  for (const raw of url.split(/[?#]/, 1)[0]!.split('/')) {
    let part: string
    try { part = decodeURIComponent(raw) } catch { throw new ServiceError('SKILL_REFERENCE_INVALID', 422) }
    if (/[\\/:\p{Cc}]/u.test(part) || (part === '..' && !parts.length)) {
      throw new ServiceError('SKILL_REFERENCE_INVALID', 422)
    }
    if (part === '..') parts.pop()
    else if (part && part !== '.') parts.push(part)
  }
  if (url.startsWith('/') || (parts.length && !paths.has(parts.join('/')))) throw new ServiceError('SKILL_REFERENCE_INVALID', 422)
}

export function validateManagedSkillSource(id: string, source: GitSkillFiles, ready = false) {
  const { name, body } = parseEntry(source)
  if (name !== id) throw new ServiceError('SKILL_ENTRY_NAME_MISMATCH', 422)
  if (ready) {
    if (!body.split('\n').some(line => /[\p{L}\p{N}]/u.test(line) && !/^\s*#/.test(line))) {
      throw new ServiceError('SKILL_BODY_REQUIRED', 422)
    }
    validateReferences(body, source)
  }
  return body.trim()
}
