import { storage } from './records.js'
import { createHash } from 'node:crypto'
import type { Transaction } from '../../adapters/persistence/database.js'
import { latestIntent } from '../../adapters/persistence/skill-install-git-operations.js'
import { ServiceError } from '../../service-error.js'
import type { InstallationMetadata } from './install-source.js'
import { effectiveKey, scopeFields, type EffectiveRow, type InstallLocation, type InstallPin } from './install-state.js'

export type InstallOptions = { skillCode?: string; replacementToken?: string; metadata?: InstallationMetadata }

export async function installedByCode(tx: Transaction, location: InstallLocation, code: string) {
  const target = location.projectId ? 'project_id=CAST($1 AS BIGINT)' : 'user_id=$1'
  const [row] = await tx.rows<EffectiveRow>(`SELECT *, ${storage(tx).id} AS skill_id, ${storage(tx).code} AS skill_code FROM ${storage(tx).installations}
    WHERE ${target} AND ${storage(tx).code}=$2 FOR UPDATE`, [location.projectId ?? location.ownerUserId, code])
  return row
}

const changed = () => new ServiceError('MARKET_INSTALLATION_CHANGED', 409)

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

  const replacementToken = createHash('sha256').update(JSON.stringify([
    storage(tx).kind, scope.scopeType, scope.scopeId, scope.ownerUserId, code, latest, String(current.id), previousKey,
    current.source, current.source_commit, current.version_number, current.release_request_id,
    location.skillKey, pin.source, pin.version, pin.commit, pin.requestId ?? null, options.metadata?.sourceCode, options.metadata?.contentHash,
  ])).digest('hex')
  if (options.replacementToken !== replacementToken) {
    throw new ServiceError('SKILL_INSTALL_REPLACEMENT_REQUIRED', 409, undefined, {
      skillReplacement: { skillCode: code, currentSource: current.source, replacementToken },
    })
  }
  return { current, previousKey }
}
