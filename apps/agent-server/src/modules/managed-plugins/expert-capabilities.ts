import { managedSkillIdSchema } from '@agent-server/protocol'
import { ServiceError } from '../../service-error.js'
import type { InstalledExpertPlugins } from '../experts/application/capabilities.js'
import type { ManagedSkills } from '../managed-skills/service.js'
import { createManagedPluginService } from './service.js'
import { validateManagedPlugin } from './validate-source.js'

const prefix = 'managed-plugin/'
const unavailable = () => new ServiceError('EXPERT_PLUGIN_INSTALLATION_UNAVAILABLE', 422)

export function managedPluginExpertCapabilities(plugins: ManagedSkills): InstalledExpertPlugins {
  const service = createManagedPluginService(plugins)
  return {
    owns: id => id.startsWith(prefix),
    async list(actor, requested) {
      if (requested?.length === 0) return []
      const installations = await plugins.repository.installations(actor)
      return installations.flatMap(({ skill, packageVersion }) => {
        const id = prefix + skill.id
        return packageVersion && (!requested || requested.includes(id)) ? [{ id, name: skill.name, version: packageVersion }] : []
      })
    },
    async load(actor, id) {
      const code = managedSkillIdSchema.safeParse(id.slice(prefix.length))
      if (!code.success) throw unavailable()
      try {
        const installation = await plugins.repository.installation(actor, code.data)
        if (!installation) throw unavailable()
        const source = await service.installedSources(actor, code.data, installation)
        const { packageVersion: version, packageDigest: digest, skills } = validateManagedPlugin(code.data, source, true)
        if (digest !== installation.packageDigest || version !== installation.packageVersion) throw unavailable()
        return {
          ref: { kind: 'plugin', id, version, digest },
          skills: skills.map(skill => ({
            ref: { kind: 'skill', id: `${id}/${skill.id}`, version, digest: skill.digest, pluginId: id },
            guidance: skill.body,
          })),
        }
      } catch (error) {
        if (error instanceof ServiceError && error.code !== 'AUTH_REQUIRED' && error.code !== 'FORBIDDEN') throw unavailable()
        throw error
      }
    },
  }
}
