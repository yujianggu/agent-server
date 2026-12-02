import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { ScheduledTask, TaskInput } from '@agent-server/protocol'
import { errorText } from '../../api/client'
import { Modal } from '../../app/Modal'
import { localDateTime, taskFrequencies } from './model'
import { taskApi } from './task-api'

export function TaskEditor({ task, close, saved }: {
  task?: ScheduledTask
  close: () => void
  saved: (task: ScheduledTask) => void
}) {
  const [name, setName] = useState(task?.name ?? '')
  const [prompt, setPrompt] = useState(task?.prompt ?? '')
  const [frequency, setFrequency] = useState<TaskInput['frequency']>(task?.frequency ?? 'daily')
  const [initialStart] = useState(() => localDateTime(new Date(task?.startAt ?? Date.now() + 3_600_000)))
  const [start, setStart] = useState(initialStart)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const nameInput = useRef<HTMLInputElement>(null)
  const attempt = useRef<{ payload: string; key: string } | undefined>(undefined)
  const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const unchangedStart = !!task && start === initialStart
  const timeZone = unchangedStart ? task.timeZone : localZone

  useEffect(() => { nameInput.current?.focus() }, [])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    if (!name.trim() || !prompt.trim()) {
      setError('请填写任务名称和任务说明。')
      return
    }
    const date = new Date(start)
    if (!unchangedStart && (!Number.isFinite(date.getTime()) || localDateTime(date) !== start)) {
      setError('这个时间在你当前的时区不可用，请重新选择。')
      return
    }
    const input: TaskInput = {
      name: name.trim(), prompt: prompt.trim(), frequency, timeZone, startAt: unchangedStart ? task.startAt : date.toISOString(),
    }
    const payload = JSON.stringify(input)
    const key = attempt.current?.payload === payload ? attempt.current.key : crypto.randomUUID()
    attempt.current = { payload, key }
    setError('')
    setBusy(true)
    try {
      saved(task ? await taskApi.update(task.id, input) : await taskApi.create(input, key))
    } catch (failure) {
      setError(errorText(failure, '任务保存失败，请重试。'))
    } finally {
      setBusy(false)
    }
  }

  const cancel = () => { if (!busy) close() }
  return <Modal title={task ? '任务设置' : '新建任务'} close={cancel}>
    <form className="task-form" onSubmit={(event) => void submit(event)}>
      <label>任务名称<input ref={nameInput} value={name} onChange={(e) => setName(e.target.value)}
        placeholder="例如，每周工程简报" maxLength={100} required disabled={busy} /></label>
      <label>任务说明<textarea value={prompt} onChange={(e) => setPrompt(e.target.value)}
        placeholder="描述每次运行时要完成的工作" rows={4} maxLength={4000} required disabled={busy} /></label>
      <div className="task-form-schedule">
        <label>重复频率<select value={frequency} disabled={busy} onChange={(e) => setFrequency(e.target.value as TaskInput['frequency'])}>
          {Object.entries(taskFrequencies).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
        <label>首次运行<input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)}
          aria-describedby="task-form-zone" required disabled={busy} /></label>
      </div>
      <p className="task-form-zone" id="task-form-zone">
        {timeZone === localZone ? `时区 ${localZone}` : `上方时间按 ${localZone} 显示，当前任务时区为 ${timeZone}。修改时间则使用 ${localZone}。`}
      </p>
      {error && <p className="task-error" role="alert">{error}</p>}
      <div className="modal-footer">
        <button type="button" className="task-button" onClick={cancel} disabled={busy}>取消</button>
        <button type="submit" className="solid-button" disabled={busy}>{busy ? '正在保存…' : task ? '保存更改' : '创建任务'}</button>
      </div>
    </form>
  </Modal>
}
