import { useCallback, useRef, useState } from 'react'
import type { MarketItem, RepositorySkillInstallation } from '@agent-server/protocol'
import { ApiError, currentSessionRevision, errorText } from '../../api/client'
import { Modal } from '../../app/Modal'
import { ProjectStatus } from '../projects/ProjectStatus'
import { useProjectRequest } from '../projects/queries'
import { marketApi } from './market-api'
import { notifyManagedSkillsChanged, useManagedSkillUpdates } from './managed-skill-events'
import { decodeManagedSkillSources } from './managed-skill-sources'
import { ManagedPackageSources } from './ManagedMarketSkill'
import { RepositorySkillPreview } from './RepositorySkillPreview'
import { SkillInstallationTarget } from './SkillInstallationTarget'
import { useSkillReplacement } from './SkillReplacement'

export function useRepositorySkillInstallations(workspaceKey: string, enabled = true) {
  const personal = useProjectRequest(marketApi.personalInstallations, '无法读取个人安装的仓库技能。', 0, enabled)
  const projects = useProjectRequest(marketApi.projectInstallations, '无法读取项目安装的仓库技能。', 0, enabled)
  const reloadPersonal = personal.reload
  const reloadProjects = projects.reload
  useManagedSkillUpdates(workspaceKey, useCallback(change => {
    if (enabled && change.kind === 'directory') { reloadPersonal(); reloadProjects() }
  }, [enabled, reloadPersonal, reloadProjects]))
  return { personal, projects }
}

export function RepositoryInstallDialog({ item, installations, workspaceKey, close, onInstalled }: {
  item: MarketItem; installations: ReturnType<typeof useRepositorySkillInstallations>; workspaceKey: string; close: () => void
  onInstalled: (installation: RepositorySkillInstallation) => void
}) {
  const [projectId, setProjectId] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submitting = useRef(false)
  const replacement = useSkillReplacement()
  const status = projectId ? installations.projects : installations.personal
  const installed = status.data?.items.find(row => row.itemId === item.id && row.projectId === projectId)
  const update = installed && item.version && item.version > (installed.version ?? 0)
  const directory = item.repoPathType === 'directory' ? item.repoPath : item.repoPath.split('/').slice(0, -1).join('/')

  async function install() {
    if (submitting.current || !item.version || (installed && !update) || !status.data || status.loading || status.error) return
    const session = currentSessionRevision()
    submitting.current = true
    setBusy(true)
    setError('')
    try {
      const installation = await replacement.run({ name: item.title, projectId },
        token => update ? marketApi.refresh(item.id, projectId, token) : marketApi.install(item.id, projectId, token))
      if (installation && currentSessionRevision() === session) {
        notifyManagedSkillsChanged(workspaceKey)
        onInstalled(installation)
        close()
      }
    } catch (failure) {
      if (session === currentSessionRevision()) setError(errorText(failure, '无法安装仓库技能。'))
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  return <Modal title="安装技能" className="managed-market-modal" close={close} dismissible={!busy}>
    <div className="managed-market-details">
      <strong>{item.title} · v{item.version}</strong>
      <p>{item.summary}</p>
      {item.skillCode && <p>技能代号 <code>{item.skillCode}</code></p>}
      <p>{item.sourceName} · {directory ? <>仓库内路径 <code>{directory}</code></> : '来源根目录'}</p>
      <a href={item.browseUrl} target="_blank" rel="noopener noreferrer">
        {item.repoPathType === 'file' ? '查看入口文件' : '查看来源目录'}
      </a>
      <div className="skill-install-location">
        <SkillInstallationTarget projectId={projectId} disabled={busy}
          onChange={id => { setProjectId(id); setError('') }} />
      </div>
      <ProjectStatus error={status.error} loading={false} reload={status.reload} label="" />
      {installed && <p>此位置已安装 {installed.version ? 'v' + installed.version : '旧版'}。{update && '更新仅影响所选安装位置。'}</p>}
      {item.version && <RepositorySkillPreview itemId={item.id} version={item.version} name={item.skillCode || item.title} />}
      {error && <p className="skill-error" role="alert">{error}</p>}
    </div>
    <footer className="modal-footer">
      <button type="button" className="line-button" onClick={close} disabled={busy}>关闭</button>
      <button type="button" className="solid-button" onClick={() => void install()}
        disabled={busy || !item.version || (!!installed && !update) || status.loading || !!status.error}>
        {busy ? '正在安装…' : update ? '更新到 v' + item.version : installed ? '已安装' : status.loading ? '读取安装状态…' : '确认安装'}
      </button>
    </footer>
    {replacement.dialog}
  </Modal>
}

export function InstalledRepositorySources({ installation }: { installation: RepositorySkillInstallation }) {
  const { itemId, title, projectId, commit } = installation
  const load = useCallback(async (signal: AbortSignal) => {
    const snapshot = await marketApi.installedSources(itemId, projectId, signal)
    if (snapshot.commit !== commit) throw new ApiError(409, 'PACKAGE_VERSION_CHANGED', '安装记录已更新，请刷新技能列表。')
    return decodeManagedSkillSources(title, snapshot)
  }, [itemId, title, projectId, commit])
  const sources = useProjectRequest(load, '无法读取已安装版本的源文件。')
  return <ManagedPackageSources sources={sources} kind="skill" label="正在读取已安装版本…" />
}
