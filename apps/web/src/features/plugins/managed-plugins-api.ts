import { managedSkillPublicationSchema, type ManagedPackageVersionPublishInput } from '@agent-server/protocol'
import { request, write } from '../../api/client'
import { managedPackageApi } from './managed-skills-api'

export const managedPluginsApi = {
  ...managedPackageApi('/plugins'),
  publish: (id: string, input: ManagedPackageVersionPublishInput) =>
    request('/plugins/' + encodeURIComponent(id) + '/publication', managedSkillPublicationSchema, write(input, 'PUT')),
}

export function packageVersionLabel({ version, packageVersion }: { version: number; packageVersion?: string }) {
  return packageVersion ?? `v${version}`
}
