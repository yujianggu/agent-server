import { fromMarkdown } from 'mdast-util-from-markdown'
import { parseDocument } from 'yaml'
import { ServiceError } from '../../service-error.js'
import type { GitSkillFiles } from './git-repository.js'

function parseEntry(source: GitSkillFiles) {
  const entry = source.files.find(file => file.path === 'SKILL.md')
  if (!entry) throw new ServiceError('SKILL_ENTRY_INVALID', 422)
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(entry.content, 'base64'))
    const frontmatter = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)
    if (!frontmatter || text.includes('\0')) throw new Error('Invalid frontmatter')
    const yaml = parseDocument(frontmatter[1]!, { schema: 'failsafe', stringKeys: true })
    if (yaml.errors.length) throw new Error('Invalid YAML')
    const fields = yaml.toJS({ maxAliasCount: 0 }) as { name?: unknown; description?: unknown } | null
    if (typeof fields?.name !== 'string' || typeof fields.description !== 'string'
      || !fields.description.trim() || fields.description.length > 1024) throw new Error('Missing skill metadata')
    return { name: fields.name, body: text.slice(frontmatter[0].length) }
  } catch {
    throw new ServiceError('SKILL_ENTRY_INVALID', 422)
  }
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
      throw new ServiceError('SKILL_ENTRY_INVALID', 422)
    }
    validateReferences(body, source)
  }
}
