import { useCallback, useRef, useState } from 'react'
import { Puzzle } from 'lucide-react'
import { officialMarketSourceNames, type ManagedSkillInstallation } from '@agent-server/protocol'
import { currentSessionRevision, errorText } from '../../api/client'
import { directoryIconOptions } from '../../app/directory-icons'
import { Modal } from '../../app/Modal'
import { ProjectStatus } from '../projects/ProjectStatus'
import { useProjectRequest } from '../projects/queries'
import { ManagedPackageSources, useManagedPackageSources } from './ManagedMarketSkill'
import { notifyManagedPluginsChanged, useManagedPluginUpdates } from './managed-plugin-events'
import { managedPluginsApi, packageVersionLabel } from './managed-plugins-api'

export function useInstalledManagedPlugins(workspaceKey: string) {
  const result = useProjectRequest(managedPluginsApi.installations, '无法读取已安装插件。')
  const { reload } = result
  useManagedPluginUpdates(workspaceKey, useCallback(update => {
    if (update.kind === 'directory') reload()
  }, [reload]))
  return { ...result, installations: result.data?.items ?? [] }
}

export function ManagedInstalledPluginDetails({ installation, workspaceKey, close }: {
  installation: ManagedSkillInstallation; workspaceKey: string; close: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const removing = useRef(false)
  const { skill, version, commit, source } = installation
  const sources = useManagedPackageSources('plugin', skill.id, 'installed', version, commit)

  async function uninstall() {
    if (removing.current) return
    removing.current = true
    const session = currentSessionRevision()
    setBusy(true)
    setError('')
    try {
      await managedPluginsApi.uninstall(skill.id)
      if (session === currentSessionRevision()) {
        notifyManagedPluginsChanged(workspaceKey)
        close()
      }
    } catch (failure) {
      if (session === currentSessionRevision()) setError(errorText(failure, '无法卸载插件。'))
    } finally {
      removing.current = false
      setBusy(false)
    }
  }

  return <Modal title={skill.name} close={close} className="managed-market-modal" dismissible={!busy}>
    <div className="managed-market-details">
      <p>{skill.summary}</p>
      <ul className="market-card-labels" aria-label="来源和版本">
        <li>{skill.id}</li>
        <li>{officialMarketSourceNames.plugin}来源</li><li>{source === 'mine' ? '作者版本' : '市场版本'}</li>
        <li>已安装 {packageVersionLabel(installation)}</li>
      </ul>
      <ManagedPackageSources sources={sources} kind="plugin" label="正在读取已安装版本…" />
    </div>
    <footer className="modal-footer managed-market-footer">
      {error && <p className="skill-error" role="alert">{error}</p>}
      <button type="button" className="market-card-link" disabled={busy} onClick={() => void uninstall()}>
        {busy ? '正在卸载…' : '移除插件'}
      </button>
    </footer>
  </Modal>
}

export function ManagedInstalledPlugins({ workspaceKey, query, legacyCount }: {
  workspaceKey: string; query: string; legacyCount: number
}) {
  const { installations, error, reload, loading } = useInstalledManagedPlugins(workspaceKey)
  const [detailId, setDetailId] = useState<string>()
  const detail = installations.find(({ skill }) => skill.id === detailId)
  const term = query.trim().toLowerCase()
  const visible = installations.filter(({ skill }) => [skill.name, skill.summary, skill.id].some(value => value.toLowerCase().includes(term)))

  return <>
    <ProjectStatus error={error} loading={loading && !installations.length} label="正在读取已安装插件…" reload={reload} />
    {!!visible.length && <div className="plugin-grid">{visible.map(item => {
      const { skill } = item
      const Icon = skill.icon ? directoryIconOptions[skill.icon].icon : Puzzle
      return <div className="plugin-row" key={skill.id}>
        <button type="button" className="plugin-info" onClick={() => setDetailId(skill.id)}>
          <span className="plugin-logo" aria-hidden="true"><Icon size={19} /></span>
          <span><strong>{skill.name}</strong><small>{skill.summary} · {packageVersionLabel(item)}</small></span>
        </button>
      </div>
    })}</div>}
    {!loading && !error && !legacyCount && !visible.length && <p className="plugin-empty">{term ? '没有匹配的插件' : '还没有已安装的插件'}</p>}
    {detail && <ManagedInstalledPluginDetails key={detail.skill.id} installation={detail} workspaceKey={workspaceKey}
      close={() => setDetailId(undefined)} />}
  </>
}
