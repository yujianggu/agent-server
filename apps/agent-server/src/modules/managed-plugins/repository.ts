import type { SkillInstallSync } from '../managed-skills/install-sync.js'
import type { Database } from '../../adapters/persistence/database.js'
import { ManagedPackageRepository } from '../managed-skills/repository.js'

export { managedPluginMarketPath } from '../managed-skills/records.js'

export class ManagedPluginRepository extends ManagedPackageRepository {
  constructor(database: Database, installedSync?: SkillInstallSync) {
    super(database, 'plugin', installedSync)
  }
}
