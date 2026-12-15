import { managedPackageApi } from './managed-skills-api'

export const managedPluginsApi = managedPackageApi('/plugins')

export function packageVersionLabel({ version }: { version: number }) {
  return `v${version}`
}
