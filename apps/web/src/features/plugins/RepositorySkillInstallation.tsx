import { useCallback, useRef, useState } from 'react'
import type { MarketItem, MarketKind, RepositorySkillInstallation } from '@agent-server/protocol'
import { ApiError, currentSessionRevision, errorText } from '../../api/client'
import { Modal } from '../../app/Modal'
import { ProjectStatus } from '../projects/ProjectStatus'
import { useProjectRequest } from '../projects/queries'
import { marketApi } from './market-api'
import { notifyManagedSkillsChanged, useManagedSkillUpdates } from './managed-skill-events'
import { decodeManagedSkillSources } from './managed-skill-sources'
import { ManagedPackageSources } from './ManagedMarketSkill'
import { isMarketVersionChanged, marketVersionChanged, RepositorySkillPreview, useRepositoryPreview } from './RepositorySkillPreview'
import { SkillInstallationTarget } from './SkillInstallationTarget'
import { useSkillReplacement } from './SkillReplacement'

export function useRepositorySkillInstallations(workspaceKey: string, enabled = true, kind: MarketKind = 'skill') {
  const noun = kind === 'plugin' ? '插件' : '技能'
  const loadPersonal = useCallback((signal: AbortSignal) => marketApi.personalInstallations(signal, kind), [kind])
  const loadProjects = useCallback((signal: AbortSignal) => marketApi.projectInstallations(signal, kind), [kind])
  const personal = useProjectRequest(loadPersonal, '无法读取个人安装的仓库' + noun + '。', 0, enabled)
  const projects = useProjectRequest(loadProjects, '无法读取项目安装的仓库' + noun + '。', 0, enabled)
  const reloadPersonal = personal.reload
  const reloadProjects = projects.reload
  useManagedSkillUpdates(workspaceKey, useCallback(change => {
    if (enabled && change.kind === 'directory') { reloadPersonal(); reloadProjects() }
  }, [enabled, reloadPersonal, reloadProjects]), kind)
  return { personal, projects }
}

export function RepositoryInstallDialog({ item, installations, workspaceKey, close, onInstalled, reloadMarket }: {
  item: MarketItem; installations: ReturnType<typeof useRepositorySkillInstallations>; workspaceKey: string; close: () => void
  reloadMarket: () => void; onInstalled: (installation: RepositorySkillInstallation) => void
}) {
  const [projectId, setProjectId] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submitting = useRef(false)
  const noun = item.kind === 'plugin' ? '插件' : '技能'
  const code = item.pluginCode || item.skillCode
  const preview = useRepositoryPreview(item.id, item.version, code || item.title, item.kind)
  const [changed, setChanged] = useState(false)
  const blocked = changed || !preview.data?.executable
  const replacement = useSkillReplacement(item.kind)
  const status = projectId ? installations.projects : installations.personal
  const installed = status.data?.items.find(row => row.itemId === item.id && row.projectId === projectId)
  const update = installed && item.version && item.version > (installed.version ?? 0)
  const directory = item.repoPathType === 'directory' ? item.repoPath : item.repoPath.split('/').slice(0, -1).join('/')

  async function install() {
    const version = item.version
    if (submitting.current || blocked || !version || (installed && !update) || !status.data || status.loading || status.error) return
    const session = currentSessionRevision()
    submitting.current = true
    setBusy(true)
    setError('')
    try {
      const installation = await replacement.run({ name: item.title, projectId },
        token => update ? marketApi.refresh(item.id, version, projectId, token) : marketApi.install(item.id, version, projectId, token))
      if (installation && currentSessionRevision() === session) {
        notifyManagedSkillsChanged(workspaceKey, { kind: 'directory' }, item.kind)
        onInstalled(installation)
        close()
      }
    } catch (failure) {
      if (session !== currentSessionRevision()) return
      if (isMarketVersionChanged(failure)) {
        setChanged(true)
        reloadMarket()
      } else setError(errorText(failure, '无法安装仓库' + noun + '。'))
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  return <Modal title={'安装' + noun} className="managed-market-modal" close={close} dismissible={!busy}>
    <div className="managed-market-details">
      <strong>{item.title} · v{item.version}</strong>
      <p>{item.summary}</p>
      {code && <p>{noun}代号 <code>{code}</code></p>}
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
      {item.version && <RepositorySkillPreview itemId={item.id} version={item.version} kind={item.kind} preview={preview} />}
      {changed && <p className="skill-error" role="alert">{marketVersionChanged}关闭后可重新打开最新卡片。</p>}
      {error && <p className="skill-error" role="alert">{error}</p>}
    </div>
    <footer className="modal-footer">
      <button type="button" className="line-button" onClick={close} disabled={busy}>关闭</button>
      <button type="button" className="solid-button" onClick={() => void install()}
        disabled={busy || blocked || !item.version || (!!installed && !update) || status.loading || !!status.error}>
        {busy ? '正在安装…' : blocked ? (preview.loading ? '检查' + noun + '…' : '暂不可安装') : update ? '更新到 v' + item.version : installed ? '已安装' : status.loading ? '读取安装状态…' : '确认安装'}
      </button>
    </footer>
    {replacement.dialog}
  </Modal>
}

export function InstalledRepositorySources({ installation, kind = 'skill', initialPath }: {
  installation: RepositorySkillInstallation; kind?: MarketKind; initialPath?: string
}) {
  const { itemId, projectId, commit } = installation
  const root = installation.pluginCode ?? installation.skillCode ?? installation.title
  const load = useCallback(async (signal: AbortSignal) => {
    const snapshot = await marketApi.installedSources(itemId, projectId, signal)
    if (snapshot.commit !== commit) throw new ApiError(409, 'PACKAGE_VERSION_CHANGED', '安装记录已更新，请刷新已安装列表。')
    return decodeManagedSkillSources(root, snapshot)
  }, [itemId, root, projectId, commit])
  const sources = useProjectRequest(load, '无法读取已安装版本的源文件。')
  return <ManagedPackageSources sources={sources} kind={kind} initialPath={initialPath} label="正在读取已安装版本…" />
}
