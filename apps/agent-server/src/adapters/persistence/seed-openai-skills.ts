import { readFile } from 'node:fs/promises'
import { createMarketItemSchema } from '@agent-server/protocol'
import { z } from 'zod'
import { normalizeSkillCode } from '../../modules/managed-skills/validate-source.js'
import { withAuditUser } from '../../audit-actor.js'
import type { Database, Transaction } from './database.js'
import { lockInstallCatalog } from './skill-install-git-operations.js'

const repository = 'https://github.com/openai/skills'
const sourceUrl = repository + '/tree/main/skills'
const sourceName = 'OpenAI Skills'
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
  const curated = snapshot.items.find(item => item.path === 'skills/.curated/openai-docs')
  const skipped: { skillCode: string; repoPath: string; keptPath: string }[] = []
  const items = snapshot.items.flatMap(({ path, name, description }) => {
    if (seen.has(path)) throw new Error(`重复的技能目录：${path}`)
    seen.add(path)
    const text = description.replace(/\s+/gu, ' ').trim()
    const summary = text.length <= 500 ? text : text.slice(0, 499).replace(/[\uD800-\uDBFF]$/u, '').trimEnd() + '…'
    const repoPath = path.slice(snapshot.directory.length + 1)
    if (!repoPath) throw new Error('技能目录不能为空。')
    const skillCode = normalizeSkillCode(name)
    // The pinned snapshot contains the same openai-docs entry in both collections.
    if (repoPath === '.system/openai-docs' && skillCode === 'openai-docs'
      && curated?.name === name && curated.description === description) {
      skipped.push({ skillCode, repoPath, keptPath: '.curated/openai-docs' })
      return []
    }
    const tags = repoPath.startsWith('.curated/') ? ['精选'] : repoPath.startsWith('.system/') ? ['系统目录'] : []
    const fields = createMarketItemSchema.parse({
      kind: 'skill', sourceCode: 'openai-skills', title: name, summary, authorName: 'OpenAI', tags,
      repoPath, repoPathType: 'directory', repoRefType: 'branch', repoRef: snapshot.branch, status: 'published',
    })
    return [{ ...fields, skillCode }]
  })
  return { items, skipped }
}

type Source = { source_code: string; source_type: string; name: string; repo_url: string | null; kind: string; git_provider: string | null }

async function ensureSource(tx: Transaction) {
  await lockInstallCatalog(tx)
  const codes = ['openai-skills', 'openai-skills-catalog']
  const matchingSources = () => tx.rows<Source>(`SELECT source_code, source_type, name, kind, repo_url, git_provider FROM market_sources
    WHERE (name = $1 OR source_code IN ($2, $3)) FOR UPDATE`, [sourceName, ...codes])

  function findSource(sources: Source[]) {
    const named = sources.find(row => row.name === sourceName)
    const matches = (row: Source) => row.source_type === 'repository' && row.repo_url === sourceUrl && row.kind === 'skill' && row.git_provider === 'github'
    if (named && !matches(named)) throw new Error('OpenAI Skills 来源已绑定其他目录或类型。')
    return named ?? sources.find(matches)
  }

  const existing = findSource(await matchingSources())
  if (existing) return existing.source_code
  for (const code of codes) {
    const inserted = await tx.run(`INSERT INTO market_sources
      (source_code, kind, source_type, name, git_provider, repo_url, default_branch, enabled, sort_order,
       created_at, updated_at, created_by_user_id, updated_by_user_id)
      VALUES ($1, 'skill', 'repository', $2, 'github', $3, 'main', TRUE, 0, now(), now(), 'system', 'system')
      ON CONFLICT DO NOTHING`, [code, sourceName, sourceUrl])
    if (inserted) return code
    const concurrent = findSource(await matchingSources())
    if (concurrent) return concurrent.source_code
  }
  throw new Error('OpenAI Skills 来源编码已被其他来源占用。')
}

export async function seedOpenAiSkills(database: Database) {
  const { items, skipped } = await readSnapshot()
  return withAuditUser('system', () => database.transaction(async tx => {
    const sourceCode = await ensureSource(tx)
    let inserted = 0
    for (const item of items) {
      const now = new Date()
      const created = await tx.run(`INSERT INTO market_items
        (source_code, kind, skill_code, title, summary, author_name, tags, repo_path, openai_seed_path, repo_path_type,
         repo_ref_type, repo_ref, status, published_at, created_at, updated_at, created_by_user_id, updated_by_user_id)
        VALUES ($1, 'skill', $2, $3, $4, $5, $6, $7, $7, 'directory', 'branch', 'main', 'published', $8,
          $8, $8, 'system', 'system') ON CONFLICT DO NOTHING`,
      [sourceCode, item.skillCode, item.title, item.summary, item.authorName, item.tags, item.repoPath, now])
      if (!created) {
        // The seed path identifies an earlier import even if an administrator retargeted the card.
        const [used] = await tx.rows<{ repo_path: string; openai_seed_path: string | null }>(`
          SELECT repo_path, openai_seed_path FROM market_items WHERE source_code = $1 AND skill_code = $2 FOR SHARE
        `, [sourceCode, item.skillCode])
        if (used && used.repo_path !== item.repoPath && used.openai_seed_path !== item.repoPath) {
          throw new Error(`OpenAI Skills 代号 ${item.skillCode} 已绑定目录 ${used.repo_path}，无法导入 ${item.repoPath}。`)
        }
      }
      inserted += created
    }
    return { sourceCode, inserted, existing: items.length - inserted, skipped }
  }))
}
