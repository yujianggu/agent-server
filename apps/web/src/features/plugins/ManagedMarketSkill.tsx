import { useCallback } from 'react'
import type { ManagedSkillMarketItem, MarketKind } from '@agent-server/protocol'
import { ApiError } from '../../api/client'
import { Modal } from '../../app/Modal'
import { SkillCard } from './SkillCard'
import { ProjectStatus } from '../projects/ProjectStatus'
import { useProjectRequest } from '../projects/queries'
import { managedPluginsApi, packageVersionLabel } from './managed-plugins-api'
import { managedSkillsApi } from './managed-skills-api'
import { decodeManagedSkillSources } from './managed-skill-sources'
import { pluginEntryPath } from './plugin-sources'
import { SkillInstallationTarget } from './SkillInstallationTarget'
import { ReadonlySkillSources } from './SkillSourceBrowser'
import './managed-market-skill.css'

const publicationDate = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium' })

type PackageActions = {
  kind: MarketKind
  item: ManagedSkillMarketItem
  pending?: 'install' | 'uninstall'
  locked?: boolean
  install: () => void
}

function InstallButton({ item, pending, locked, statusLabel, title, install }: PackageActions & { statusLabel?: string; title?: string }) {
  const { publication, installation } = item
  const isInstalled = installation?.version === publication.version
  const version = packageVersionLabel(publication)
  const label = isInstalled ? `已安装 ${version}` : !installation ? '安装'
    : installation.version < publication.version ? `更新到 ${version}` : `切换到 ${version}`
  return <button type="button" className="market-card-link market-skill-install"
    title={title} disabled={!!statusLabel || isInstalled || !!pending || locked} onClick={install}>
    <span>{statusLabel ?? (pending === 'install' ? '正在安装…' : label)}</span>
  </button>
}

export function ManagedMarketCard({ kind, item, sourceName, pending, locked, install, inspect }: PackageActions & { sourceName: string; inspect: () => void }) {
  const { skill, publication, installation } = item
  return <SkillCard skill={skill} kind={kind} inspect={inspect}
    labels={<>
      <li>代号 <code>{skill.id}</code></li>
      <li className="market-card-category">{publication.category}</li>
      <li>{packageVersionLabel(publication)}</li>
      {installation && installation.version !== publication.version && <li>
        已安装 {packageVersionLabel(installation)}
      </li>}
    </>}
    meta={<>
      <span>{sourceName}</span>
      <time dateTime={publication.publishedAt}>{publicationDate.format(new Date(publication.publishedAt))}上架</time>
    </>}
    actions={<InstallButton kind={kind} item={item} pending={pending} locked={locked} install={install}
      title="安装到当前账号，可在详情中选择项目" />}
  />
}

export function useManagedPackageSources(kind: MarketKind, id: string, view: 'market' | 'installed', version: number, commit: string) {
  const label = view === 'market' ? '上架版本' : '已安装版本'
  const api = kind === 'plugin' ? managedPluginsApi : managedSkillsApi
  const load = useCallback(async (signal: AbortSignal) => {
    const snapshot = await api.sources(id, { view, version }, signal)
    if (snapshot.commit !== commit) throw new ApiError(409, 'PACKAGE_VERSION_CHANGED', `${label}已变更，请重新打开详情。`)
    return decodeManagedSkillSources(id, snapshot)
  }, [api, id, view, version, commit, label])
  return useProjectRequest(load, `${label}的源文件读取失败。`)
}

export function ManagedPackageSources({ sources, kind, label, initialPath }: {
  sources: Pick<ReturnType<typeof useManagedPackageSources>, 'data' | 'error' | 'loading' | 'reload'>
  kind: MarketKind; label: string; initialPath?: string
}) {
  return <section className="skill-source-section" aria-label="源文件">
    <h3>源文件</h3>
    <ProjectStatus error={sources.error} loading={sources.loading} label={label} reload={sources.reload} />
    {sources.data && <ReadonlySkillSources sources={sources.data} initialPath={initialPath} entryPath={kind === 'plugin' ? pluginEntryPath : undefined} />}
  </section>
}

export function ManagedMarketDetails({ kind, item, sourceName, pending, locked, install, uninstall, error, close,
  projectId, onTargetChange, projectStatus, refreshStatus }: PackageActions & {
  sourceName: string; uninstall: () => void; error: string; close: (refresh: boolean) => void
  projectId?: string; onTargetChange: (id?: string) => void
  projectStatus?: { loading: boolean; error: string; reload: () => void }
  refreshStatus: { loading: boolean; error: string; reload: () => void }
}) {
  const { skill, publication, installation } = item
  const sources = useManagedPackageSources(kind, skill.id, 'market', publication.version, publication.commit)

  const statusLabel = projectStatus?.loading ? '读取中…' : projectStatus?.error ? '状态不可用' : undefined

  return <Modal title={skill.name} close={() => close(!!sources.error)} className="managed-market-modal" dismissible={!pending}>
    <div className="managed-market-details">
      <p>{skill.summary}</p>
      <ul className="market-card-labels" aria-label="来源和版本">
        <li>{skill.id}</li><li>{sourceName}</li><li>{packageVersionLabel(publication)}</li>
        {publication.packageVersion && <li>清单版本 {publication.packageVersion}</li>}
        {skill.authorName && <li>{skill.authorName}</li>}
        {installation && installation.version !== publication.version && <li>已安装 {packageVersionLabel(installation)}</li>}
      </ul>
      <div className="skill-install-location">
        <ProjectStatus {...refreshStatus} label="正在刷新市场信息…" />
        <SkillInstallationTarget projectId={projectId} onChange={onTargetChange} disabled={locked} />
        {projectStatus?.error && <ProjectStatus error={projectStatus.error} reload={projectStatus.reload} loading={false} label="" />}
      </div>
      <ManagedPackageSources sources={sources} kind={kind} label="正在读取上架版本…" />
    </div>
    <footer className="modal-footer managed-market-footer">
      {error && <p className="skill-error" role="alert">{error}</p>}
      {installation && <button type="button" className="market-card-link" disabled={locked || !!statusLabel} onClick={uninstall}>
        {pending === 'uninstall' ? '正在卸载…' : '卸载'}
      </button>}
      <InstallButton kind={kind} item={item} pending={pending} locked={locked} statusLabel={statusLabel} install={install} />
    </footer>
  </Modal>
}
