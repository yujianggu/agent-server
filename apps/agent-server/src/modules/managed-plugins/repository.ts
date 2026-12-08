import type { Database } from '../../adapters/persistence/database.js'
import { ManagedPackageRepository } from '../managed-skills/repository.js'

export { managedPluginMarketPath } from '../managed-skills/records.js'

export class ManagedPluginRepository extends ManagedPackageRepository {
  constructor(database: Database, draftBranches?: number) {
    super(database, 'plugin', draftBranches)
  }
}
