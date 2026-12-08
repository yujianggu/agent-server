import { useRef, useState, type ReactNode } from 'react'
import { ArrowRight, ClipboardList, GitPullRequest, ListChecks, MessageSquare, Plus, ScanLine, Search } from 'lucide-react'
import type { Home, HomeWorkItem } from '@agent-server/protocol'
import { InternalLink, type Navigate } from '../../app/navigation'
import { chatUrl } from '../chat/routes'
import { WorkItemDialog, type WorkDialog } from './WorkItemDialog'
import { activityDate, pendingItems, workActivities, workFilters, type WorkFilter } from './work-activity'
import { useWorkItems } from './work-items'
import './work-area.css'

const glyphs = { issue: GitPullRequest, 'work-order': ClipboardList, verification: ScanLine, conversation: MessageSquare, draft: MessageSquare }
const initialPendingLimit = 3

type WorkPanelsProps = {
  navigate: Navigate
  startTask?: (text: string) => string | undefined
  home?: Home
  homeError?: string
  reloadHome?: () => void
  draftText?: string
  draftUpdatedAt?: string
  children: ReactNode
}

function LoadError({ message, retry }: { message: string; retry?: () => void }) {
  return <div className="quality-work-load-error">
    <p role="alert">{message}</p>
    <button type="button" className="quality-section-link" onClick={retry}>重新加载</button>
  </div>
}

export function WorkPanels({ navigate, startTask, home, homeError, reloadHome, draftText, draftUpdatedAt, children }: WorkPanelsProps) {
  const [filter, setFilter] = useState<WorkFilter>('全部')
  const [query, setQuery] = useState('')
  const [recentLimit, setRecentLimit] = useState(6)
  const [pendingLimit, setPendingLimit] = useState(initialPendingLimit)
  const [panel, setPanel] = useState<WorkDialog>()
  const opener = useRef<HTMLButtonElement | null>(null)
  const pendingHeading = useRef<HTMLHeadingElement>(null)
  const pendingControl = useRef<HTMLButtonElement>(null)
  const work = useWorkItems(!!startTask)
  const pending = pendingItems(work.items ?? [])
  const hasMorePending = pending.length > pendingLimit
  const pendingExpanded = pendingLimit > initialPendingLimit
  const needle = query.trim().toLowerCase()
  const recent = workActivities(work.items ?? [], home?.recent ?? [], draftText, draftUpdatedAt)
    .filter(row => (filter === '全部' || row.type === filter)
      && [row.title, row.type, row.metadata].join(' ').toLowerCase().includes(needle))

  function open(next: WorkDialog, button: HTMLButtonElement) {
    opener.current = button
    setPanel(next)
  }
  function collapsePending() {
    setPendingLimit(initialPendingLimit)
    pendingControl.current?.focus()
  }
  function close() {
    setPanel(undefined)
    requestAnimationFrame(() => (opener.current?.isConnected ? opener.current : pendingHeading.current)?.focus({ preventScroll: true }))
  }
  function saved(item: HomeWorkItem) {
    work.saved(item)
    setFilter('全部')
    setQuery('')
    setRecentLimit(6)
    close()
  }

  const loading = !!startTask && ((!home && !homeError) || (!work.items && !work.error))

  return <div className="quality-work-grid">
    <section className="quality-work-panel quality-work-recent" aria-labelledby="quality-recent-title">
      <header className="quality-work-heading">
        <h2 id="quality-recent-title">最近工作</h2>
        <span className="quality-work-caption">按最近活动排序</span>
      </header>
      {startTask && <div className="quality-work-toolbar">
        <div className="quality-work-filters" role="group" aria-label="工作类型">
          {workFilters.map(type => <button type="button" key={type} aria-pressed={filter === type}
            onClick={() => { setFilter(type); setRecentLimit(6) }}>{type}</button>)}
        </div>
        <label className="quality-work-search"><Search size={14} aria-hidden="true" />
          <input type="search" aria-label="搜索工作项" placeholder="搜索工作项" value={query}
            onChange={event => { setQuery(event.target.value); setRecentLimit(6) }} />
        </label>
      </div>}
      {homeError && <LoadError message={homeError} retry={reloadHome} />}
      {work.error && <LoadError message={work.error} retry={work.reload} />}
      {recent.length > 0 ? <ul className="quality-activity-list">
        {recent.slice(0, recentLimit).map(row => {
          const Icon = glyphs[row.kind]
          const body = <>
            <span className="quality-activity-icon" data-kind={row.kind}><Icon size={18} aria-hidden="true" /></span>
            <span className="quality-activity-copy"><strong>{row.title}</strong><small>{row.type} · {row.metadata}</small></span>
            {row.updatedAt && <time dateTime={row.updatedAt}>{activityDate(row.updatedAt)}</time>}
          </>
          const target = row.destination
          return <li key={row.key}>{'href' in target
            ? <InternalLink className="quality-activity-row" href={target.href} navigate={navigate}>{body}</InternalLink>
            : <button className="quality-activity-row" type="button" aria-haspopup="dialog"
              onClick={event => open({ mode: 'detail', item: target.item }, event.currentTarget)}>{body}</button>}
          </li>
        })}
      </ul> : !homeError && !work.error && <p className="quality-work-empty" role="status">{!startTask ? '登录后查看最近工作'
        : loading ? '正在加载最近工作…' : query || filter !== '全部' ? '没有匹配的工作项。' : '暂无最近工作'}</p>}
      {recent.length > recentLimit && <button className="quality-work-more" type="button"
        onClick={() => setRecentLimit(recentLimit + 6)}>显示更多工作项</button>}
      <footer className="quality-work-footer">
        {startTask && <button className="quality-section-link" type="button"
          onClick={event => open({ mode: 'create' }, event.currentTarget)}><Plus size={14} aria-hidden="true" />新建工作项</button>}
        <InternalLink className="quality-section-link" href={chatUrl()} navigate={navigate}>打开聊天 <ArrowRight size={14} aria-hidden="true" /></InternalLink>
      </footer>
    </section>

    <div className="quality-work-side">
      <section className="quality-work-panel quality-work-pending" aria-labelledby="quality-pending-title">
        <header className="quality-work-heading">
          <h2 id="quality-pending-title" ref={pendingHeading} tabIndex={-1}>待我处理</h2>
          {work.items && !work.error && <span className="quality-pending-count">{pending.length}</span>}
        </header>
        {work.error && <LoadError message={work.error} retry={work.reload} />}
        {pending.length > 0 ? <ul className="quality-pending-list" id="quality-pending-list">
          {pending.slice(0, pendingLimit).map(item => <li key={item.id}><button type="button" aria-haspopup="dialog"
            onClick={event => open({ mode: 'detail', item }, event.currentTarget)}>
            <span className="quality-work-due">{item.dueDate || '无截止日期'}</span>
            <strong>{item.task}</strong><small>{item.source || '工作台'} · {item.title}</small>
          </button></li>)}
        </ul> : !work.error && <div className="quality-pending-empty"><ListChecks size={22} aria-hidden="true" />
          <p role="status">{!startTask ? '登录后查看待办事项' : work.items ? '暂无个人待办事项' : '正在加载待办事项…'}</p>
        </div>}
        {pending.length > initialPendingLimit && <>
          <button type="button" className="quality-work-more" ref={pendingControl}
            aria-controls="quality-pending-list" aria-expanded={pendingExpanded}
            onClick={hasMorePending ? () => setPendingLimit(limit => limit + 6) : collapsePending}>
            {hasMorePending ? '显示更多待办' : '收起待办'}
          </button>
          {pendingExpanded && hasMorePending && <button type="button" className="quality-work-more"
            aria-controls="quality-pending-list" aria-expanded={true} onClick={collapsePending}>收起待办</button>}
        </>}
      </section>
      {children}
    </div>
    {panel && startTask && <WorkItemDialog key={panel.mode} panel={panel} change={setPanel} close={close}
      saved={saved} reload={work.reload} analyze={startTask} />}
  </div>
}
