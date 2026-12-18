import { managedSkillIdSchema, managedSkillWorkIdSchema, marketItemIdSchema } from '@agent-server/protocol'
import { ServiceError } from '../../service-error.js'
import type { Actor } from '../conversations/ports/conversation-repository.js'
import type { InstalledExpertPlugins } from '../experts/application/capabilities.js'
import type { ManagedSkills } from '../managed-skills/service.js'
import type { RepositorySkillInstallations } from '../marketplace/marketplace-repository.js'
import { createManagedPluginService } from './service.js'
import { validateManagedPlugin } from './validate-source.js'

const prefix = 'managed-plugin/'
const externalPrefix = 'repository-plugin/'
const unavailable = () => new ServiceError('EXPERT_PLUGIN_INSTALLATION_UNAVAILABLE', 422)
type External = Pick<RepositorySkillInstallations, 'list' | 'sources'>
type Pin = Awaited<ReturnType<ManagedSkills['repository']['effectiveInstallations']>>['items'][number]
type ActivePin = Exclude<Pin, { source: 'system' }>

function locate(items: Pin[], id: string): ActivePin {
  if (id.startsWith(externalPrefix)) {
    const itemId = marketItemIdSchema.safeParse(id.slice(externalPrefix.length))
    const pin = items.find(item => item.source === 'repository' && item.itemId === itemId.data)
    if (!itemId.success || pin?.source !== 'repository') throw unavailable()
    return pin
  }
  const [kind, workId, code, extra] = id.split('/')
  if (kind !== 'managed-plugin' || extra !== undefined || !managedSkillWorkIdSchema.safeParse(workId).success
    || !managedSkillIdSchema.safeParse(code).success) throw unavailable()
  const pin = items.find(item => item.skillCode === code)
  if (!pin || pin.source === 'system' || pin.source === 'repository') throw unavailable()
  return pin
}

async function listInstalled(repository: ManagedSkills['repository'], actor: Actor, external?: External) {
  const [personal, projects, userCards, projectCards] = await Promise.all([
    repository.installations(actor), repository.projectInstallations(actor),
    external?.list(actor, 'user'), external?.list(actor, 'project'),
  ])
  // The editor has no project selected. Present each binding once; re-resolve its version for each turn.
  const options = new Map<string, { id: string; version: string; name: string }>()
  for (const { skill, packageVersion, pluginSkills } of [...personal, ...projects]) {
    if (!skill.workId || !packageVersion || pluginSkills?.length === 0) continue
    const id = prefix + skill.workId + '/' + skill.id
    if (!options.has(id)) options.set(id, { id, name: skill.name, version: packageVersion })
  }
  for (const card of [...(userCards ?? []), ...(projectCards ?? [])]) {
    if (card.pluginSkills?.length === 0) continue
    const id = externalPrefix + card.itemId
    if (card.version && !options.has(id)) options.set(id, { id, name: card.title, version: 'v' + card.version })
  }
  return [...options.values()]
}

export function managedPluginExpertCapabilities({ repository, git }: ManagedSkills, external?: External): InstalledExpertPlugins {
  const service = createManagedPluginService({ repository, git })

  async function loadPackage(actor: Actor, id: string, pin: ActivePin) {
    const projectId = pin.scope === 'project' ? pin.projectId : undefined
    if (pin.source === 'repository') {
      if (!external) throw unavailable()
      const snapshot = await external.sources(actor, pin.itemId, projectId)
      if (snapshot.commit !== pin.commit) throw unavailable()
      return validateManagedPlugin(pin.skillCode, snapshot, true)
    }
    const installation = await repository.installation(actor, pin.skillCode, projectId)
    if (!installation || installation.skill.workId !== id.split('/')[1] || installation.skill.id !== pin.skillCode
      || installation.source !== pin.source || installation.version !== pin.version || installation.commit !== pin.commit) {
      throw unavailable()
    }
    const snapshot = await service.sources(actor, pin.skillCode, 'installed', pin.version, projectId)
    if (snapshot.commit !== pin.commit) throw unavailable()
    const result = validateManagedPlugin(pin.skillCode, snapshot, true)
    if (result.packageDigest !== installation.packageDigest || result.packageVersion !== installation.packageVersion) throw unavailable()
    return result
  }

  return {
    owns: id => id.startsWith(prefix) || id.startsWith(externalPrefix),
    async list(actor, requested) {
      if (requested?.length === 0) return []
      const options = await listInstalled(repository, actor, external)
      return requested ? options.filter(option => requested.includes(option.id)) : options
    },
    async load(actor, id, projectId) {
      try {
        const current = async () => locate((await repository.effectiveInstallations(actor, projectId)).items, id)
        const pin = await current()
        if (pin.scope === 'project' && pin.projectId !== projectId) throw unavailable()
        const { packageVersion: version, packageDigest: digest, skills } = await loadPackage(actor, id, pin)
        if (!skills.length) throw unavailable()
        // Reading Git can outlive a project override. Recheck priority as well as the individual install.
        const latest = await current()
        if (pin.scope !== latest.scope || pin.source !== latest.source || pin.commit !== latest.commit
          || pin.version !== latest.version || pin.skillCode !== latest.skillCode
          || (latest.scope === 'project' && latest.projectId !== projectId)) throw unavailable()
        return {
          ref: {
            kind: 'plugin', id, version, digest, source: pin.source, platformVersion: pin.version, commit: pin.commit,
            ...(pin.scope === 'project' && { projectId: pin.projectId }),
          },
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
