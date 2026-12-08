import { useCallback } from 'react'
import { Box, Puzzle, UserRound } from 'lucide-react'
import { managedSkillSourceCode, type ManagedSkillMarketItem, type MarketKind } from '@agent-server/protocol'
import { ApiError } from '../../api/client'
import { Modal } from '../../app/Modal'
import { directoryIconOptions } from '../../app/directory-icons'
import { ProjectStatus } from '../projects/ProjectStatus'
import { useProjectRequest } from '../projects/queries'
import { managedPluginsApi, packageVersionLabel } from './managed-plugins-api'
import { managedSkillsApi } from './managed-skills-api'
import { decodeManagedSkillSources } from './managed-skill-sources'
import { pluginEntryPath } from './plugin-sources'
import { ReadonlySkillSources } from './SkillSourceBrowser'
import './managed-market-skill.css'

export const managedMarketSources = {
  skill: { code: managedSkillSourceCode, name: 'AI Coding Skills' },
  plugin: { code: 'ai-coding-plugins', name: 'AI Coding Plugins' },
} as const

const publicationDate = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium' })

type PackageActions = {
  kind: MarketKind
  item: ManagedSkillMarketItem
  pending?: 'install' | 'uninstall'
  locked?: boolean
  install: () => void
}

function versionLabel(kind: MarketKind, version: { version: number; packageVersion?: string }) {
  return kind === 'plugin' ? packageVersionLabel(version) : `v${version.version}`
}

function InstallButton({ kind, item, pending, locked, install }: PackageActions) {
  const { publication, installation } = item
  const isInstalled = installation?.version === publication.version
  const version = versionLabel(kind, publication)
  const label = isInstalled ? `已安装 ${version}` : !installation ? '安装'
    : installation.version < publication.version ? `更新到 ${version}` : `切换到 ${version}`
  return <button type="button" className="market-card-link" disabled={isInstalled || !!pending || locked} onClick={install}>
    {pending === 'install' ? '正在安装…' : label}
  </button>
}

export function ManagedMarketCard({ kind, item, pending, locked, install, inspect }: PackageActions & { inspect: () => void }) {
  const { skill, publication, installation } = item
  const Icon = skill.icon ? directoryIconOptions[skill.icon].icon : kind === 'plugin' ? Puzzle : Box
  return <article className="market-card" aria-label={skill.name}>
    <header className="market-card-heading">
      <span className="market-card-icon" aria-hidden="true"><Icon size={22} /></span>
      <div>
        <h2>{skill.name}</h2>
        {skill.authorName && <p className="market-card-author">
          <span className="market-card-avatar" aria-hidden="true"><UserRound size={12} /></span>
          <span>{skill.authorName}</span>
        </p>}
      </div>
    </header>
    <p className="market-card-description">{skill.summary}</p>
    <ul className="market-card-labels" aria-label="分类和版本">
      <li className="market-card-category">{publication.category}</li>
      <li>{versionLabel(kind, publication)}</li>
      {installation && installation.version !== publication.version && <li>已安装 {versionLabel(kind, installation)}</li>}
    </ul>
    <footer className="market-card-footer">
      <div className="market-card-meta">
        <span>{managedMarketSources[kind].name}</span>
        <time dateTime={publication.publishedAt}>{publicationDate.format(new Date(publication.publishedAt))}上架</time>
      </div>
      <div className="market-card-actions managed-market-actions">
        <button type="button" className="market-card-link" onClick={inspect}>查看详情</button>
        <InstallButton kind={kind} item={item} pending={pending} locked={locked} install={install} />
      </div>
    </footer>
  </article>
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

export function ManagedPackageSources({ sources, kind, label }: {
  sources: ReturnType<typeof useManagedPackageSources>; kind: MarketKind; label: string
}) {
  return <section className="skill-source-section" aria-label="源文件">
    <h3>源文件</h3>
    <ProjectStatus error={sources.error} loading={sources.loading} label={label} reload={sources.reload} />
    {sources.data && <ReadonlySkillSources sources={sources.data} entryPath={kind === 'plugin' ? pluginEntryPath : undefined} />}
  </section>
}

export function ManagedMarketDetails({ kind, item, pending, locked, install, uninstall, error, close }: PackageActions & {
  uninstall: () => void; error: string; close: (refresh: boolean) => void
}) {
  const { skill, publication, installation } = item
  const sources = useManagedPackageSources(kind, skill.id, 'market', publication.version, publication.commit)

  return <Modal title={skill.name} close={() => close(!!sources.error)} className="managed-market-modal" dismissible={!pending}>
    <div className="managed-market-details">
      <p>{skill.summary}</p>
      <ul className="market-card-labels" aria-label="来源和版本">
        <li>{skill.id}</li><li>{managedMarketSources[kind].name}</li><li>{versionLabel(kind, publication)}</li>
        {skill.authorName && <li>{skill.authorName}</li>}
        {installation && installation.version !== publication.version && <li>已安装 {versionLabel(kind, installation)}</li>}
      </ul>
      <ManagedPackageSources sources={sources} kind={kind} label="正在读取上架版本…" />
    </div>
    <footer className="modal-footer managed-market-footer">
      {error && <p className="skill-error" role="alert">{error}</p>}
      {installation && <button type="button" className="market-card-link" disabled={locked} onClick={uninstall}>
        {pending === 'uninstall' ? '正在卸载…' : '卸载'}
      </button>}
      <InstallButton kind={kind} item={item} pending={pending} locked={locked} install={install} />
    </footer>
  </Modal>
}
