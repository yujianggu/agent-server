import { MySkillsWorkspace } from './SkillsWorkspace'

export function ManagedPluginsWorkspace({ workspaceKey, myPluginId, openMyPlugin, backToMyPlugins, closeSidebarEditor }: {
  workspaceKey: string
  myPluginId?: string
  openMyPlugin: (id: string) => void
  backToMyPlugins: (id: string) => void
  closeSidebarEditor?: () => void
}) {
  return <MySkillsWorkspace kind="plugin" workspaceKey={workspaceKey} mySkillId={myPluginId} openMySkill={openMyPlugin}
    backToMySkills={backToMyPlugins} closeSidebarEditor={closeSidebarEditor} />
}
