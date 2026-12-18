import { createMarketItemSchema, createMarketSourceSchema, managedSkillIdSchema } from '@agent-server/protocol'
import { z } from 'zod'
import { withAuditUser } from '../../audit-actor.js'
import { canonicalRepositoryUrl, requireTrustedRepositoryHost } from '../../modules/marketplace/links.js'
import { maxScanSkills, packageDirectory, safePath } from '../../modules/marketplace/repository-skill-files.js'
import type { Database, Transaction } from './database.js'
import { hasEnabledDictionaryValue } from './enabled-dictionary-values.js'
import { assertNoSync, syncSource } from './market-sync-records.js'
import { lockInstallCatalog } from './skill-install-git-operations.js'

const { sourceCode, name, gitProvider, repoUrl, defaultBranch, pluginsRoot } = createMarketSourceSchema.shape
const snapshotSchema = z.strictObject({
  source: z.strictObject({ sourceCode, name, gitProvider, repoUrl, defaultBranch, pluginsRoot }),
  items: z.array(z.strictObject({
    path: z.string(), name: managedSkillIdSchema, description: z.string(),
    title: z.string().optional(), authorName: z.string().optional(),
  })).min(1).max(maxScanSkills),
})

function overlaps(path: string, other: string) {
  return !path || !other || path === other || path.startsWith(other + '/') || other.startsWith(path + '/')
}

export function parsePluginCatalog(input: unknown) {
  const snapshot = snapshotSchema.parse(input)
  const source = snapshot.source
  if (source.sourceCode === 'mine') throw new Error('请使用非保留的来源编码。')
  const url = canonicalRepositoryUrl(source.gitProvider, source.repoUrl, source.defaultBranch)
  requireTrustedRepositoryHost(source.gitProvider, new URL(url).host)
  const root = source.pluginsRoot
  if (root) safePath(root, true)
  const items = snapshot.items.map(({ path, name, description, title, authorName }) => {
    if (path) safePath(path, true)
    if (root && path !== root && !path.startsWith(root + '/')) throw new Error('插件目录不在来源扫描范围内。')
    const fields = createMarketItemSchema.parse({
      kind: 'plugin', sourceCode: source.sourceCode, title: title ?? name, summary: description, authorName,
      repoPath: path, repoPathType: 'directory', repoRefType: 'branch', repoRef: source.defaultBranch, status: 'published',
    })
    return { ...fields, pluginCode: name }
  })
  for (const item of items) {
    if (items.some(other => item !== other && (item.pluginCode === other.pluginCode || overlaps(item.repoPath, other.repoPath)))) {
      throw new Error('快照中插件代号重复、目录重复或相互嵌套。')
    }
  }
  return { source: { ...source, repoUrl: url }, items }
}

type Catalog = ReturnType<typeof parsePluginCatalog>

async function ensureSource(tx: Transaction, source: Catalog['source']) {
  await lockInstallCatalog(tx)
  const code = source.sourceCode
  const [existing] = await tx.rows('SELECT source_code FROM market_sources WHERE source_code=$1 FOR UPDATE', [code])
  if (!existing) {
    if (!await hasEnabledDictionaryValue(tx, 'market_kinds', 'plugin')) throw new Error('插件市场类型未启用。')
    const created = await tx.run(`INSERT INTO market_sources
      (source_code, kind, source_type, name, git_provider, repo_url, default_branch, skills_root, enabled, sort_order,
       created_at, updated_at, created_by_user_id, updated_by_user_id)
      VALUES ($1, 'plugin', 'repository', $2, $3, $4, $5, $6, TRUE, 0, now(), now(), 'system', 'system')
      ON CONFLICT DO NOTHING`, [code, source.name, source.gitProvider, source.repoUrl, source.defaultBranch, source.pluginsRoot ?? ''])
    if (!created) throw new Error('来源名称或编码已被占用。')
  }
  const current = await syncSource(tx, code)
  if (current.kind !== 'plugin' || current.gitProvider !== source.gitProvider || current.repoUrl !== source.repoUrl
    || current.defaultBranch !== source.defaultBranch || current.skillsRoot !== (source.pluginsRoot ?? '')) {
    throw new Error('插件来源与快照中的仓库或扫描配置不一致。')
  }
  await assertNoSync(tx, code)
  return current
}

type Card = { plugin_code: string | null; repo_path: string; repo_path_type: 'directory' | 'file' }
function alreadyImported(cards: Card[], item: Catalog['items'][number]) {
  const matches = cards.filter(card => {
    const directory = packageDirectory({ kind: 'plugin', repoPath: card.repo_path, repoPathType: card.repo_path_type })
    return card.plugin_code === item.pluginCode || card.repo_path === item.repoPath
      || (directory !== null && overlaps(directory, item.repoPath))
  })
  if (!matches.length) return false
  const [card] = matches
  if (matches.length === 1 && card?.plugin_code === item.pluginCode
    && packageDirectory({ kind: 'plugin', repoPath: card.repo_path, repoPathType: card.repo_path_type }) === item.repoPath) return true
  throw new Error(`插件 ${item.pluginCode} 的代号或目录与现有卡片冲突。`)
}

export async function seedPlugins(database: Database, catalog: Catalog) {
  return withAuditUser('system', () => database.transaction(async tx => {
    const source = await ensureSource(tx, catalog.source)
    const cards = await tx.rows<Card>(`SELECT plugin_code, repo_path, repo_path_type FROM market_items
      WHERE source_code=$1 AND kind='plugin' FOR UPDATE`, [source.sourceCode])
    const excluded = await tx.rows<{ skill_code: string }>(
      'SELECT skill_code FROM market_source_item_exclusions WHERE source_id=CAST($1 AS BIGINT)', [source.id])
    const skipped = []
    let inserted = 0
    for (const item of catalog.items) {
      if (excluded.some(row => row.skill_code === item.pluginCode)) {
        skipped.push({ pluginCode: item.pluginCode, repoPath: item.repoPath })
        continue
      }
      if (alreadyImported(cards, item)) continue
      inserted += await tx.run(`INSERT INTO market_items
        (source_code, kind, plugin_code, title, summary, author_name, tags, repo_path, repo_path_type, repo_ref_type,
         repo_ref, status, published_at, created_at, updated_at, created_by_user_id, updated_by_user_id)
        VALUES ($1, 'plugin', $2, $3, $4, $5, $6, $7, 'directory', 'branch', $8, 'published', $9, $9, $9, 'system', 'system')`,
      [source.sourceCode, item.pluginCode, item.title, item.summary, item.authorName, item.tags, item.repoPath, item.repoRef, new Date()])
    }
    return { sourceCode: source.sourceCode, inserted, existing: catalog.items.length - inserted - skipped.length, skipped }
  }))
}
