import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createMarketItemSchema } from '@agent-server/protocol'
import { z } from 'zod'
import { withAuditUser } from '../../audit-actor.js'
import type { Database, Transaction } from './database.js'
import { directoryNameKey } from './directory-names.js'
import { resolveMarketItemId } from './market-item-identity.js'

const repository = 'https://github.com/openai/skills'
const sourceUrl = repository + '/tree/main/skills'
const sourceName = 'OpenAI Skills'
const sourceKey = directoryNameKey(sourceName)
const snapshotUrl = new URL('../../../schema/model/openai-skills-catalog.json', import.meta.url)

const snapshotSchema = z.object({
  repository: z.literal(repository),
  branch: z.literal('main'),
  directory: z.literal('skills'),
  commit: z.string().regex(/^[a-f0-9]{40}$/),
  items: z.array(z.object({
    path: z.string().startsWith('skills/'),
    name: z.string(),
    description: z.string().trim().min(1),
  })).min(1),
})

async function readSnapshot() {
  const snapshot = snapshotSchema.parse(JSON.parse(await readFile(snapshotUrl, 'utf8')))
  const seen = new Set<string>()
  return snapshot.items.map(({ path, name, description }) => {
    if (seen.has(path)) throw new Error(`重复的技能目录：${path}`)
    seen.add(path)
    const text = description.replace(/\s+/gu, ' ').trim()
    const summary = text.length <= 500 ? text : text.slice(0, 499).replace(/[\uD800-\uDBFF]$/u, '').trimEnd() + '…'
    const repoPath = path.slice(snapshot.directory.length + 1)
    if (!repoPath) throw new Error('技能目录不能为空。')
    const tags = repoPath.startsWith('.curated/') ? ['精选'] : repoPath.startsWith('.system/') ? ['系统目录'] : []
    return createMarketItemSchema.parse({
      kind: 'skill', sourceCode: 'openai-skills', title: name, summary, authorName: 'OpenAI', tags,
      repoPath, repoPathType: 'directory', repoRefType: 'branch', repoRef: snapshot.branch, status: 'published',
    })
  })
}

type Source = { source_code: string; source_type: string; name_key: string; repo_url: string | null; kind: string; git_provider: string | null }

async function ensureSource(tx: Transaction, workspaceId: string) {
  const workspace = await tx.rows('SELECT id FROM workspaces WHERE workspace_id = $1 FOR UPDATE', [workspaceId])
  if (!workspace.length) throw new Error('指定的工作区不存在。')
  const suffix = createHash('sha256').update(workspaceId).digest('hex').slice(0, 24)
  const codes = ['openai-skills', 'openai-skills-' + suffix]
  const matchingSources = () => tx.rows<Source>(`SELECT source_code, source_type, name_key, kind, repo_url, git_provider FROM market_sources
    WHERE workspace_id = $1 AND (name_key = $2 OR source_code IN ($3, $4)) FOR UPDATE`, [workspaceId, sourceKey, ...codes])

  function findSource(sources: Source[]) {
    const named = sources.find(row => row.name_key === sourceKey)
    const matches = (row: Source) => row.source_type === 'repository' && row.repo_url === sourceUrl && row.kind === 'skill' && row.git_provider === 'github'
    if (named && !matches(named)) throw new Error('当前工作区的 OpenAI Skills 来源已绑定其他目录或类型。')
    return named ?? sources.find(matches)
  }

  const existing = findSource(await matchingSources())
  if (existing) return existing.source_code
  for (const code of codes) {
    const inserted = await tx.run(`INSERT INTO market_sources
      (workspace_id, source_code, kind, source_type, name, name_key, git_provider, repo_url, default_branch, enabled, sort_order,
       created_at, updated_at, created_by_user_id, updated_by_user_id)
      VALUES ($1, $2, 'skill', 'repository', $3, $4, 'github', $5, 'main', TRUE, 0, now(), now(), 'system', 'system')
      ON CONFLICT DO NOTHING`, [workspaceId, code, sourceName, sourceKey, sourceUrl])
    if (inserted) return code
    const concurrent = findSource(await matchingSources())
    if (concurrent) return concurrent.source_code
  }
  throw new Error('OpenAI Skills 来源编码已被其他来源占用。')
}

// Locate cards seeded before v66 even after an administrator changes their source or path.
function legacySeedId(workspaceId: string, path: string) {
  const bytes = createHash('sha256').update(JSON.stringify([workspaceId, sourceUrl, path])).digest().subarray(0, 16)
  bytes[6] = (bytes[6]! & 0x0f) | 0x80
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

export async function seedOpenAiSkills(database: Database, workspaceId: string) {
  const items = await readSnapshot()
  return withAuditUser('system', () => database.transaction(async tx => {
    const sourceCode = await ensureSource(tx, workspaceId)
    let inserted = 0
    for (const item of items) {
      if (await resolveMarketItemId(tx, workspaceId, legacySeedId(workspaceId, item.repoPath))) continue
      const now = new Date()
      inserted += await tx.run(`INSERT INTO market_items
        (workspace_id, source_code, kind, title, summary, author_name, tags, repo_path, openai_seed_path, repo_path_type,
         repo_ref_type, repo_ref, status, published_at, created_at, updated_at, created_by_user_id, updated_by_user_id)
        VALUES ($1, $2, 'skill', $3, $4, $5, $6, $7, $7, 'directory', 'branch', 'main', 'published', $8,
          $8, $8, 'system', 'system') ON CONFLICT DO NOTHING`,
      [workspaceId, sourceCode, item.title, item.summary, item.authorName, item.tags, item.repoPath, now])
    }
    return { sourceCode, inserted, existing: items.length - inserted }
  }))
}
