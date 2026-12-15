import { createManagedSkillService, type ManagedSkills } from '../managed-skills/service.js'
import { managedPluginMarketPath } from './repository.js'
import { checkPluginFiles, validateManagedPlugin } from './validate-source.js'

export function createManagedPluginService(options: ManagedSkills) {
  return createManagedSkillService(options, {
    kind: 'plugin', marketPath: managedPluginMarketPath, checkFiles: checkPluginFiles,
    validate(id, files, ready) {
      const { packageDigest, packageVersion, pluginSkills } = validateManagedPlugin(id, files, ready)
      return { packageDigest, packageVersion, pluginSkills }
    },
  })
}
