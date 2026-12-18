import {
  managedSkillCommitSchema, managedSkillVersionNumberSchema, projectIdSchema, systemPluginMetadataSchema,
  type RepositoryMarketSource,
} from '@agent-server/protocol'
import type { Database, Transaction } from '../../adapters/persistence/database.js'
import { checkAccess } from '../../adapters/persistence/model.js'
import { ServiceError } from '../../service-error.js'
import { installedSkillPath } from '../managed-skills/git-repository.js'
import { storedSystemSkillPath } from '../managed-skills/install-paths.js'
import type { InstallationMetadata } from '../managed-skills/install-source.js'
import { currentResourceToken, systemResourceOwner, systemRevision } from '../managed-skills/resource-changes.js'

export type PluginScope = { userId: string; projectId: string; projectKind: 'personal' | 'project' }
export type PluginTokens = { user: string | null; system: string | null }
export type PluginReference = {
  scope: 'system' | 'user' | 'project'
  pluginCode: string
  source: 'mine' | 'market' | 'repository'
  sourceCode: string
  installationId: string
  version: number
  commit: string
  path: string
  packageVersion: string
  pluginSkills: { id: string; path: string }[]
  packageDigest?: string
  contentHash?: string
  workId?: string
  marketItemId?: string
  revision?: string
}
export type PluginPlans = { system: PluginReference[]; project: PluginReference[] }

type Binding = {
  username: string
  source_code: string | null
  repo_url: string | null
  git_provider: RepositoryMarketSource['gitProvider'] | null
}
type Row = {
  id: number | string
  scope_type: PluginReference['scope']
  source: PluginReference['source'] | 'system'
  package_code: string
  package_id: number | string | null
  repository_item_id: number | string | null
  installation_metadata: InstallationMetadata | null
  source_commit: string | null
  version_number: number | null
  package_digest: string | null
  package_version: string | null
  plugin_skills: PluginReference['pluginSkills'] | null
}

async function authorize(tx: Transaction, scope: PluginScope) {
  if (!projectIdSchema.safeParse(scope.projectId).success || !['personal', 'project'].includes(scope.projectKind)) {
    throw new ServiceError('FORBIDDEN', 403)
  }
  const [project] = await tx.rows(`SELECT p.id FROM projects p
    WHERE p.owner_user_id=$1 AND p.id=CAST($2 AS BIGINT) AND p.removed_at IS NULL
    AND p.personal_owner_id ${scope.projectKind === 'personal' ? '=$1' : 'IS NULL'} FOR SHARE`, [scope.userId, scope.projectId])
  if (!project) throw new ServiceError('FORBIDDEN', 403)
  await checkAccess(tx, scope, null)
  const [binding] = await tx.rows<Binding>(`SELECT u.username, s.source_code, s.repo_url, s.git_provider FROM users u
    LEFT JOIN market_sources s ON s.source_type='official' AND s.kind='plugin'
    WHERE u.user_id=$1 AND u.active`, [scope.userId])
  if (!binding) throw new ServiceError('FORBIDDEN', 403)
  return binding
}

function reference(row: Row, binding: Binding): PluginReference {
  const { package_code: pluginCode, scope_type: scope, source } = row
  const installationId = String(row.id)
  if (scope === 'system') {
    const pin = systemPluginMetadataSchema.parse(row.installation_metadata)
    return {
      scope, installationId, pluginCode, revision: pin.revision, sourceCode: pin.sourceCode,
      source: pin.sourceType === 'official' ? 'market' : 'repository',
      marketItemId: pin.itemId, ...(pin.pluginId && { workId: pin.pluginId }),
      path: storedSystemSkillPath(pin, pluginCode), version: pin.version, commit: pin.commit,
      packageDigest: pin.packageDigest!, packageVersion: pin.packageVersion!, pluginSkills: pin.pluginSkills!,
      contentHash: pin.contentHash,
    }
  }
  const version = managedSkillVersionNumberSchema.parse(row.version_number)
  const commit = managedSkillCommitSchema.parse(row.source_commit)
  const external = source === 'repository'
  const pin = row.installation_metadata
  const sourceCode = external ? pin?.sourceCode : source === 'mine' ? 'mine' : binding.source_code
  const key = external ? 'repo_' + row.repository_item_id : String(row.package_id)
  if (source === 'system' || (sourceCode === 'mine' && source !== 'mine')) throw new ServiceError('PLUGIN_SOURCE_INVALID', 422)
  // Without an official binding there is no local market path that can be trusted.
  const path = sourceCode ? installedSkillPath(binding.username, key, 'v' + version, sourceCode, pluginCode) : ''
  return {
    scope, pluginCode, installationId, version, commit, source, sourceCode: sourceCode ?? '', path,
    ...(external ? { marketItemId: String(row.repository_item_id), contentHash: pin?.contentHash } : { workId: key }),
    packageVersion: (external ? pin?.packageVersion : row.package_version) ?? '',
    packageDigest: (external ? pin?.packageDigest : row.package_digest) ?? undefined,
    pluginSkills: (external ? pin?.pluginSkills : row.plugin_skills) ?? [],
  }
}

export function pluginBinding(database: Database, scope: PluginScope) {
  return database.transaction(tx => authorize(tx, scope))
}

export function pluginSelection(database: Database, scope: PluginScope, tokens?: PluginTokens) {
  return database.transaction(async tx => {
    // Match the installation transaction's catalog fence, including a first
    // install for which the owner does not have a token row yet.
    await tx.rows('SELECT id FROM schema_migrations FOR SHARE')
    const binding = await authorize(tx, scope)
    const rows = await tx.rows<Row>(`SELECT i.id, i.scope_type, i.package_code, i.package_id, i.version_number, i.source,
        i.source_commit, i.repository_item_id, i.installation_metadata, v.package_digest, v.package_version, v.plugin_skills
      FROM managed_package_installations i LEFT JOIN managed_package_versions v
        ON v.package_kind=i.package_kind AND v.package_id=i.package_id AND v.version_number=i.version_number
      WHERE i.package_kind='plugin' AND ((i.scope_type='system' AND i.${systemRevision(tx)} IS NOT NULL)
        OR i.user_id=$1 OR i.project_id=CAST($2 AS BIGINT))
      ORDER BY i.package_code, i.scope_type`, [scope.userId, scope.projectKind === 'project' ? scope.projectId : null])
    if (tokens && (tokens.user !== await currentResourceToken(tx, scope.userId, 'plugin')
      || tokens.system !== await currentResourceToken(tx, systemResourceOwner, 'plugin'))) {
      throw new ServiceError('PLUGIN_SELECTION_CHANGED', 409)
    }
    const system: PluginReference[] = []
    const project = new Map<string, Row>()
    for (const row of rows) {
      if (row.scope_type === 'system') system.push(reference(row, binding))
      else if (row.scope_type === 'project' || !project.has(row.package_code)) project.set(row.package_code, row)
    }
    return { binding, plans: { system, project: [...project.values()].map(row => reference(row, binding)) } }
  })
}
