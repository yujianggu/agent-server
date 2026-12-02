import { useState } from 'react'
import { CalendarClock, ChevronDown, ListFilter, PanelLeftClose, Plus, Search } from 'lucide-react'
import type { ScheduledTask } from '@agent-server/protocol'
import { InternalLink, type Navigate } from '../../app/navigation'
import { taskFrequencies, taskStatuses, taskUrl } from './model'

type TaskStatus = ScheduledTask['status']
const sectionTitles = { enabled: '运行计划', paused: '已暂停', completed: '已完成' } satisfies Record<TaskStatus, string>

export function TaskSidebar({ items, error, selectedId, navigate, collapse, create, retry }: {
  items?: ScheduledTask[]
  error?: string
  selectedId?: string
  navigate: Navigate
  collapse: () => void
  create: () => void
  retry: () => void
}) {
  const [searchOpen, setSearchOpen] = useState(false)
  const [filterOpen, setFilterOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState<TaskStatus | 'all'>('all')
  const queryText = query.trim().toLocaleLowerCase()
  const matches = items?.filter(task => (status === 'all' || status === task.status)
    && (task.name.toLocaleLowerCase().includes(queryText) || task.prompt.toLocaleLowerCase().includes(queryText)))

  return <aside className="sidebar" aria-label="定时任务菜单">
    <header className="sidebar-header task-sidebar-header">
      <h2>定时任务</h2>
      <div className="sidebar-actions">
        <button type="button" className="icon-button" title="筛选定时任务" aria-label="筛选定时任务"
          aria-expanded={filterOpen} aria-pressed={status !== 'all'} onClick={() => setFilterOpen(value => !value)}><ListFilter size={17} /></button>
        <button type="button" className="icon-button" title="搜索定时任务" aria-label="搜索定时任务"
          aria-expanded={searchOpen} onClick={() => { setSearchOpen(value => !value); setQuery('') }}><Search size={17} /></button>
        <button type="button" className="icon-button" title="收起二级菜单" aria-label="收起二级菜单" onClick={collapse}><PanelLeftClose size={17} /></button>
      </div>
    </header>
    <div className="sidebar-scroll">
      <button type="button" className="sidebar-item new-link task-new-link" onClick={create}><Plus size={17} />新建任务</button>
      <InternalLink className="sidebar-item" href={taskUrl()} navigate={navigate} aria-current={!selectedId ? 'page' : undefined}>
        <CalendarClock size={17} />任务总览
      </InternalLink>
      {searchOpen && <div className="task-sidebar-controls">
        <input autoFocus type="search" aria-label="搜索定时任务" placeholder="搜索名称或说明" value={query} onChange={e => setQuery(e.target.value)} />
      </div>}
      {filterOpen && <label className="task-sidebar-controls">任务状态<select value={status} onChange={e => setStatus(e.target.value as TaskStatus | 'all')}>
        <option value="all">全部</option>
        {Object.entries(taskStatuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>}
      {error && <p className="sidebar-empty" role="alert">{error} <button type="button" className="text-button" onClick={retry}>重试</button></p>}
      {!items && !error && <p className="sidebar-empty" role="status">正在加载任务…</p>}
      {matches?.length === 0 && <p className="sidebar-empty">{status !== 'all' || queryText ? '没有符合条件的任务' : '还没有定时任务'}</p>}
      {(Object.keys(sectionTitles) as TaskStatus[]).map(key => {
        const rows = matches?.filter(task => task.status === key) ?? []
        return rows.length > 0 ? <TaskGroup key={key} status={key} items={rows} selectedId={selectedId} navigate={navigate} /> : null
      })}
    </div>
  </aside>
}

function TaskGroup({ status, items, selectedId, navigate }: {
  status: TaskStatus; items: ScheduledTask[]; selectedId?: string; navigate: Navigate
}) {
  const [expanded, setExpanded] = useState(true)
  return <section className="sidebar-section task-sidebar-section" aria-label={sectionTitles[status]}>
    <button type="button" className="section-toggle" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
      <ChevronDown size={13} />{sectionTitles[status]}
    </button>
    {expanded && items.map(task => <InternalLink key={task.id} className="sidebar-item task-sidebar-item" href={taskUrl(task.id)} navigate={navigate}
      aria-current={task.id === selectedId ? 'page' : undefined} title={task.name}>
      <span className="task-list-dot" data-status={task.status} aria-hidden="true" />
      <span><strong>{task.name}</strong><small>{taskFrequencies[task.frequency]}</small></span>
    </InternalLink>)}
  </section>
}
