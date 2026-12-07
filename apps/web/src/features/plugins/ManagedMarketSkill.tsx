import { useCallback } from 'react'
import { Box, UserRound } from 'lucide-react'
import { managedSkillSourceCode, type ManagedSkillMarketItem } from '@agent-server/protocol'
import { ApiError } from '../../api/client'
import { Modal } from '../../app/Modal'
import { directoryIconOptions } from '../../app/directory-icons'
import { ProjectStatus } from '../projects/ProjectStatus'
import { useProjectRequest } from '../projects/queries'
import { managedSkillsApi } from './managed-skills-api'
import { decodeManagedSkillSources } from './managed-skill-sources'
import { ReadonlySkillSources } from './SkillSourceBrowser'
import './managed-market-skill.css'

export const managedMarketSource = { code: managedSkillSourceCode, name: 'AI Coding Skills' } as const

const publicationDate = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium' })

type SkillActions = {
  item: ManagedSkillMarketItem
  pending?: 'install' | 'uninstall'
  locked?: boolean
  install: () => void
}

function InstallButton({ item, pending, locked, install }: SkillActions) {
  const { publication, installation } = item
  const isInstalled = installation?.version === publication.version
  const label = isInstalled ? `已安装 v${publication.version}` : !installation ? '安装'
    : installation.version < publication.version ? `更新到 v${publication.version}` : `切换到 v${publication.version}`
  return <button type="button" className="market-card-link" disabled={isInstalled || !!pending || locked} onClick={install}>
    {pending === 'install' ? '正在安装…' : label}
  </button>
}

export function ManagedMarketCard({ item, pending, locked, install, inspect }: SkillActions & { inspect: () => void }) {
  const { skill, publication, installation } = item
  const Icon = skill.icon ? directoryIconOptions[skill.icon].icon : Box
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
      <li>v{publication.version}</li>
      {installation && installation.version !== publication.version && <li>已安装 v{installation.version}</li>}
    </ul>
    <footer className="market-card-footer">
      <div className="market-card-meta">
        <span>{managedMarketSource.name}</span>
        <time dateTime={publication.publishedAt}>{publicationDate.format(new Date(publication.publishedAt))}上架</time>
      </div>
      <div className="market-card-actions managed-market-actions">
        <button type="button" className="market-card-link" onClick={inspect}>查看详情</button>
        <InstallButton item={item} pending={pending} locked={locked} install={install} />
      </div>
    </footer>
  </article>
}

export function ManagedMarketDetails({ item, pending, locked, install, uninstall, error, close }: SkillActions & {
  uninstall: () => void; error: string; close: (refresh: boolean) => void
}) {
  const { skill, publication, installation } = item
  const load = useCallback(async (signal: AbortSignal) => {
    const snapshot = await managedSkillsApi.sources(skill.id, { view: 'market', version: publication.version }, signal)
    if (snapshot.commit !== publication.commit) throw new ApiError(409, 'SKILL_MARKET_VERSION_CHANGED', '市场版本已变更，请重新打开详情。')
    return decodeManagedSkillSources(skill.id, snapshot)
  }, [skill.id, publication.commit, publication.version])
  const sources = useProjectRequest(load, '上架版本的源文件读取失败。')

  return <Modal title={skill.name} close={() => close(!!sources.error)} className="managed-market-modal" dismissible={!pending}>
    <div className="managed-market-details">
      <p>{skill.summary}</p>
      <ul className="market-card-labels" aria-label="来源和版本">
        <li>{skill.id}</li><li>{managedMarketSource.name}</li><li>v{publication.version}</li>
        {skill.authorName && <li>{skill.authorName}</li>}
        {installation && installation.version !== publication.version && <li>已安装 v{installation.version}</li>}
      </ul>
      <section className="skill-source-section" aria-label="源文件">
        <h3>源文件</h3>
        <ProjectStatus error={sources.error} loading={sources.loading} label="正在读取上架版本…" reload={sources.reload} />
        {sources.data && <ReadonlySkillSources sources={sources.data} />}
      </section>
    </div>
    <footer className="modal-footer managed-market-footer">
      {error && <p className="skill-error" role="alert">{error}</p>}
      {installation && <button type="button" className="market-card-link" disabled={locked} onClick={uninstall}>
        {pending === 'uninstall' ? '正在卸载…' : '卸载'}
      </button>}
      <InstallButton item={item} pending={pending} locked={locked} install={install} />
    </footer>
  </Modal>
}
