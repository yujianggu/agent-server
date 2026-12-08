import { notifyManagedSkillsChanged, useManagedSkillUpdates, type ManagedSkillUpdate } from './managed-skill-events'

export function notifyManagedPluginsChanged(workspaceKey: string, update?: ManagedSkillUpdate) {
  notifyManagedSkillsChanged(workspaceKey, update, 'plugin')
}

export function useManagedPluginUpdates(workspaceKey: string, onChange: (update: ManagedSkillUpdate) => void) {
  useManagedSkillUpdates(workspaceKey, onChange, 'plugin')
}
