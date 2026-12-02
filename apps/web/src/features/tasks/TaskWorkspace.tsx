import { useRef, useState } from 'react'
import { ArrowRight, CalendarClock, Clock3, History, Pause, Play, Plus, Settings2 } from 'lucide-react'
import type { ScheduledTask, TaskDetail, Turn } from '@agent-server/protocol'
import { ApiError, errorText } from '../../api/client'
import { Modal } from '../../app/Modal'
import { InternalLink, type Navigate } from '../../app/navigation'
import { runStatuses, taskDate, taskFrequencies, taskStatuses, taskUrl } from './model'
import { taskApi } from './task-api'
import './tasks.css'

export function TaskOverview({ items, error, navigate, create, retry }: {
  items?: ScheduledTask[]; error?: string; navigate: Navigate; create: () => void; retry: () => void
}) {
  return <div className="task-overview">
    <header className="task-overview-heading">
      <div className="task-overview-icon"><CalendarClock size={25} /></div>
      <div><h1>定时任务</h1><p>安排工作按时运行，在对应会话中查看结果。</p></div>
      <button type="button" className="solid-button task-button" onClick={create}><Plus size={16} />新建任务</button>
    </header>
    {error && <p className="task-error" role="alert">{error} <button type="button" className="text-button" onClick={retry}>重试</button></p>}
    {!items && !error && <p role="status" className="task-overview-message">正在加载任务…</p>}
    {items?.length === 0 && <div className="task-overview-empty">
      <Clock3 size={25} aria-hidden="true" />
      <h2>还没有定时任务</h2>
      <p>填写任务说明、首次运行时间和重复频率即可开始。</p>
    </div>}
    {!!items?.length && <section className="task-overview-directory" aria-label="所有任务">
      <h2>所有任务</h2>
      {items.map(task => <InternalLink key={task.id} className="task-overview-row" href={taskUrl(task.id)} navigate={navigate}>
        <CalendarClock size={19} aria-hidden="true" />
        <span className="task-overview-row-info"><strong>{task.name}</strong>
          <small>{task.nextRunAt ? taskDate(task.nextRunAt, task.timeZone) : taskFrequencies[task.frequency]}</small></span>
        <TaskStatus task={task} />
        <ArrowRight size={16} aria-hidden="true" />
      </InternalLink>)}
    </section>}
  </div>
}

function TaskStatus({ task }: { task: ScheduledTask }) {
  return <span className="task-status" data-status={task.status}><span className="task-list-dot" data-status={task.status} />{taskStatuses[task.status]}</span>
}

export function TaskHeader({ detail, edit, changed, active, turns, error }: {
  detail: TaskDetail
  edit: () => void
  changed: () => void
  active: boolean
  turns?: Turn[]
  error?: string
}) {
  const { task } = detail
  const runs = detail.runs.map(run => ({ ...run, status: turns?.find(turn => turn.id === run.turnId)?.status ?? run.status }))
  const [history, setHistory] = useState(false)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState('')
  const runKey = useRef<string | undefined>(undefined)
  const paused = task.status === 'paused'
  const running = active || runs.some(run => ['queued', 'running', 'stopping'].includes(run.status))

  async function update(operation: 'run' | 'toggle') {
    if (busy) return
    setBusy(true)
    setActionError('')
    try {
      if (operation === 'run') {
        runKey.current ??= crypto.randomUUID()
        await taskApi.run(task.id, runKey.current)
        runKey.current = undefined
      } else {
        await taskApi.update(task.id, { status: paused ? 'enabled' : 'paused' })
      }
      changed()
    } catch (failure) {
      if (operation === 'run' && failure instanceof ApiError && failure.status < 500 && failure.code !== 'AUTH_CONTEXT_CHANGED') runKey.current = undefined
      setActionError(errorText(failure, '任务操作失败，请重试。'))
      changed()
    } finally {
      setBusy(false)
    }
  }

  return <>
    <header className="thread-header task-thread-header">
      <div className="thread-identity"><CalendarClock size={20} /><div><h1 title={task.name}>{task.name}</h1><p>{taskFrequencies[task.frequency]} · {taskStatuses[task.status]}</p></div></div>
      <div className="thread-actions">
        <button type="button" className="icon-button" title="运行记录" aria-label="运行记录" onClick={() => setHistory(true)}><History size={19} /></button>
        <button type="button" className="icon-button" title="任务设置" aria-label="任务设置" onClick={edit} disabled={busy}><Settings2 size={19} /></button>
      </div>
    </header>
    <div className="task-summary-wrap">
      <div className="reading-width task-summary">
        <div className="task-schedule"><Clock3 size={20} aria-hidden="true" /><div>
          {task.nextRunAt ? <><strong>下次运行</strong><time dateTime={task.nextRunAt} title={task.timeZone}>
            {taskDate(task.nextRunAt, task.timeZone)} <span className="task-schedule-zone">{task.timeZone}</span>
          </time></> : <><strong>{taskStatuses[task.status]}</strong><p>{paused ? '恢复后继续按计划运行' : '单次任务已触发'}</p></>}
        </div></div>
        <div className="task-summary-actions">
          {task.status !== 'completed' && <button type="button" className="task-button" disabled={busy} onClick={() => void update('toggle')}>
            {paused ? <Play size={15} /> : <Pause size={15} />}{paused ? '恢复任务' : '暂停任务'}
          </button>}
          <button type="button" className="solid-button task-button" disabled={busy || running} onClick={() => void update('run')}>
            <Play size={15} />立即运行
          </button>
        </div>
        {(actionError || error) && <p className="task-error" role="alert">{actionError || error}</p>}
      </div>
    </div>
    {history && <Modal title="运行记录" close={() => setHistory(false)}>
      {runs.length ? <ul className="task-runs">{runs.map(run => <li key={run.turnId}>
        <span><strong>{run.trigger === 'scheduled' ? '定时运行' : '手动运行'}</strong>
          <time dateTime={run.startedAt}>{taskDate(run.startedAt, task.timeZone)} · {task.timeZone}</time></span>
        <span className="task-run-status" data-status={run.status}>{runStatuses[run.status]}</span>
      </li>)}</ul> : <p className="task-history-empty">这个任务还没有运行记录。</p>}
    </Modal>}
  </>
}
