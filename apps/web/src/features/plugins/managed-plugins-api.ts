import { managedPackageApi } from './managed-skills-api'

export const managedPluginsApi = managedPackageApi('/plugins')

export function packageVersionLabel({ version, packageVersion }: { version: number; packageVersion?: string }) {
  return packageVersion ?? `v${version}`
}
