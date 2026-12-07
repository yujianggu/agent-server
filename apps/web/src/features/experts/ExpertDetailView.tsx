import type { ReactNode } from 'react'
import { MessageSquare, Pin, PinOff } from 'lucide-react'
import type { Expert } from '@agent-server/protocol'
import { expertGlyph } from '../../app/directory-icons'
import { InternalLink, type Navigate } from '../../app/navigation'
import { expertTabs, type ExpertTab } from './model'

export function ExpertDetailView({ expert, metadata, actions, back, statusError, tab, tabUrl, navigate, overview, bindings }: {
  expert: Pick<Expert, 'name' | 'icon' | 'enabled'>
  metadata?: ReactNode
  actions: ReactNode
  back?: ReactNode
  statusError?: string
  tab: ExpertTab
  tabUrl: (tab: ExpertTab) => string
  navigate: Navigate
  overview: ReactNode
  bindings: ReactNode
}) {
  const Icon = expertGlyph(expert.icon)
  return <>
    {back}
    <header className="expert-page-header">
      <div className="expert-directory-heading">
        <span className="expert-glyph"><Icon size={22} aria-hidden="true" /></span>
        <div className="expert-detail-heading">
          <h1>{expert.name}</h1>
          {metadata && <p className="expert-code">{metadata}</p>}
        </div>
        {!expert.enabled && <span className="expert-state">已停用</span>}
      </div>
      <div className="expert-actions">{actions}</div>
    </header>
    {statusError && <p className="expert-error" role="alert">{statusError}</p>}
    <nav className="workspace-tabs" aria-label="专家详情">
      {expertTabs.map(([value, label]) => <InternalLink key={value} href={tabUrl(value)} navigate={navigate}
        aria-current={tab === value ? 'page' : undefined}>{label}</InternalLink>)}
    </nav>
    <section className="expert-detail-block" aria-label={tab === 'overview' ? '基本信息' : '技能与插件'}>
      {tab === 'overview' ? overview : bindings}
    </section>
  </>
}

export function ExpertDetailResources({ label, items, empty = '未绑定' }: {
  label: string
  items: readonly { key: string; name: string; caption?: string }[]
  empty?: string
}) {
  return <section>
    <h2>{label}</h2>
    {items.length ? <ul className="expert-resources">{items.map(({ key, name, caption }) => (
      <li key={key}><span>{name}</span>{caption && <small>{caption}</small>}</li>
    ))}</ul> : <p className="expert-no-resources">{empty}</p>}
  </section>
}

export function ExpertPinButton({ pinned, pending, onClick }: { pinned: boolean; pending: boolean; onClick: () => void }) {
  const Icon = pinned ? PinOff : Pin
  return <button type="button" className="expert-button" disabled={pending} onClick={onClick}>
    <Icon size={16} aria-hidden="true" />{pinned ? '取消置顶' : '置顶'}
  </button>
}

export function ExpertStartChatButton({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
  return <button type="button" className="expert-button solid-button" disabled={disabled} onClick={onClick}>
    <MessageSquare size={16} aria-hidden="true" />开始对话
  </button>
}
