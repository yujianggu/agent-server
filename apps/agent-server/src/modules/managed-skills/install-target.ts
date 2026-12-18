import { storage } from './records.js'
import { createHash } from 'node:crypto'
import type { Transaction } from '../../adapters/persistence/database.js'
import { latestIntent } from '../../adapters/persistence/skill-install-git-operations.js'
import { ServiceError } from '../../service-error.js'
import type { InstallationMetadata } from './install-source.js'
import { effectiveKey, scopeFields, type EffectiveRow, type InstallLocation, type InstallPin } from './install-state.js'

export type InstallOptions = { skillCode?: string; replacementToken?: string; metadata?: InstallationMetadata }

export async function installedByCode(tx: Transaction, location: Pick<InstallLocation, 'ownerUserId' | 'projectId'>, code: string) {
  const target = location.projectId ? 'project_id=CAST($1 AS BIGINT)' : 'user_id=$1'
  const [row] = await tx.rows<EffectiveRow>(`SELECT * FROM managed_package_installations
    WHERE package_kind='${storage(tx).kind}' AND ${target} AND package_code=$2 FOR UPDATE`, [location.projectId ?? location.ownerUserId, code])
  return row
}

const changed = () => new ServiceError('MARKET_INSTALLATION_CHANGED', 409)

async function replacementProject(tx: Transaction, { projectId, ownerUserId }: InstallLocation) {
  if (!projectId) return null
  const [project] = await tx.rows<{ name: string }>(`SELECT name FROM projects
    WHERE id=CAST($1 AS BIGINT) AND owner_user_id=$2 AND removed_at IS NULL AND personal_owner_id IS NULL FOR SHARE`,
  [projectId, ownerUserId])
  if (!project) throw new ServiceError('FORBIDDEN', 403)
  return { id: projectId, name: project.name }
}

async function replacementSource(tx: Transaction, source: InstallPin['source'], metadata: InstallPin['metadata']) {
  if (source === 'mine') return null
  if (source === 'repository') {
    // The current installation retains its reviewed source even after the card changes.
    if (!metadata?.sourceCode) throw changed()
    return { sourceCode: metadata.sourceCode, sourceName: metadata.sourceName }
  }
  const [official] = await tx.rows<{ source_code: string; name: string }>(
    "SELECT source_code, name FROM market_sources WHERE source_type='official' AND kind=$1 FOR SHARE", [storage(tx).kind])
  return official ? { sourceCode: official.source_code, sourceName: official.name } : null
}

// A code identifies a slot. Bind both permanent package keys even when code, version and commit match.
// The ordering marker also invalidates confirmations after an intervening install or uninstall.
export async function installTarget(tx: Transaction, location: InstallLocation, pin: InstallPin,
  code: string, options: InstallOptions) {
  const scope = scopeFields(location)
  const latest = await latestIntent(tx, scope, code)
  const current = await installedByCode(tx, location, code)
  const previousKey = current && await effectiveKey(tx, current)
  if (!current || (current.source === pin.source && previousKey === location.skillKey)) {
    if (options.replacementToken) throw changed()
    return { current, previousKey }
  }

  if (pin.version === null) throw changed()
  const details = {
    skillCode: code, project: await replacementProject(tx, location),
    currentSource: current.source, currentVersion: current.version_number,
    currentSourceInfo: await replacementSource(tx, current.source, current.installation_metadata),
    targetSource: pin.source, targetVersion: pin.version,
    targetSourceInfo: await replacementSource(tx, pin.source, options.metadata ?? pin.metadata),
  }
  const replacementToken = createHash('sha256').update(JSON.stringify([
    storage(tx).kind, scope.scopeType, scope.scopeId, scope.ownerUserId, code, latest, String(current.id), previousKey,
    current.source, current.source_commit, current.version_number, current.release_request_id,
    location.skillKey, pin.source, pin.version, pin.commit, pin.requestId ?? null, options.metadata?.sourceCode, options.metadata?.contentHash,
    details,
  ])).digest('hex')
  if (options.replacementToken !== replacementToken) {
    throw new ServiceError('SKILL_INSTALL_REPLACEMENT_REQUIRED', 409, undefined, {
      skillReplacement: { ...details, replacementToken },
    })
  }
  return { current, previousKey }
}
