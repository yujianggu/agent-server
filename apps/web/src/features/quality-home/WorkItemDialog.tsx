import { useRef, useState, type FormEvent } from 'react'
import type { CreateHomeWorkItem, HomeWorkItem } from '@agent-server/protocol'
import { ArrowRight, Sparkles } from 'lucide-react'
import { ApiError, errorText } from '../../api/client'
import { Modal } from '../../app/Modal'
import { completeWorkItem, createWorkItem } from './work-items'
import { workAnalysis, workKinds } from './work-activity'

export type WorkDialog = { mode: 'create' } | { mode: 'detail' | 'complete'; item: HomeWorkItem }

export function WorkItemDialog({ panel, change, close, saved, reload, analyze }: {
  panel: WorkDialog
  change: (next: WorkDialog) => void
  close: () => void
  saved: (item: HomeWorkItem) => void
  reload: () => void
  analyze: (text: string) => string | undefined
}) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [noLongerPending, setNoLongerPending] = useState(false)
  const sending = useRef(false)
  const attempt = useRef<{ payload: string; key: string }>(undefined)
  const title = panel.mode === 'create' ? '新建工作项' : panel.mode === 'complete' ? '登记处理结果' : panel.item.title

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (sending.current || noLongerPending || panel.mode === 'detail') return
    const data = new FormData(event.currentTarget)
    const field = (name: string) => String(data.get(name) ?? '').trim()
    setError('')
    sending.current = true
    setBusy(true)
    try {
      if (panel.mode === 'complete') {
        if (!field('note')) { setError('请填写处理记录。'); return }
        saved(await completeWorkItem(panel.item.id, field('note')))
      } else {
        const input: CreateHomeWorkItem = {
          kind: field('kind') as HomeWorkItem['kind'], title: field('title'),
          ...Object.fromEntries(['summary', 'source', 'reference', 'task', 'dueDate'].map(key => [key, field(key)]).filter(([, value]) => value)),
        }
        if (!input.title) { setError('请填写事项名称。'); return }
        if (input.dueDate && !input.task) { setError('请填写该截止日期对应的待办事项。'); return }
        const payload = JSON.stringify(input)
        if (attempt.current?.payload !== payload) attempt.current = { payload, key: crypto.randomUUID() }
        saved(await createWorkItem(input, attempt.current.key))
      }
    } catch (failure) {
      setError(errorText(failure, '保存失败，请稍后重试。'))
      if (panel.mode === 'complete' && failure instanceof ApiError && failure.code === 'WORK_ITEM_NOT_PENDING') {
        setNoLongerPending(true)
        reload()
      }
    } finally {
      sending.current = false
      setBusy(false)
    }
  }

  return <Modal title={title} close={close} className="quality-work-dialog" dismissible={!busy}>
    {panel.mode === 'detail' ? <>
      <p className="quality-work-tags">{[workKinds[panel.item.kind], panel.item.source || '工作台', panel.item.reference]
        .filter(Boolean).join(' · ')}</p>
      {panel.item.summary && <section><h3>工作进展</h3><p>{panel.item.summary}</p></section>}
      {panel.item.task && <section><h3>{panel.item.completedAt ? '已处理事项' : '待办事项'}</h3>
        <p>{panel.item.task}</p>{panel.item.dueDate && <small>截止日期 {panel.item.dueDate}</small>}
      </section>}
      {panel.item.completionNote && <section><h3>处理记录</h3><p>{panel.item.completionNote}</p></section>}
      <div className="quality-work-actions">
        <button className="solid-button" type="button" onClick={() => setError(analyze(workAnalysis(panel.item)) ?? '')}>
          <Sparkles size={16} aria-hidden="true" />分析此工作项
        </button>
        {panel.item.task && !panel.item.completedAt && <button type="button" className="quality-work-action"
          onClick={() => change({ mode: 'complete', item: panel.item })}>登记处理结果<ArrowRight size={15} aria-hidden="true" /></button>}
      </div>
    </> : <form onSubmit={submit}>
      <fieldset disabled={busy}>
        {panel.mode === 'create' ? <>
          <label>工作类型<select name="kind" defaultValue="issue">
            {Object.entries(workKinds).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
          </select></label>
          <label>事项名称<input name="title" required maxLength={200} /></label>
          <label>进展说明<textarea name="summary" maxLength={2000} rows={2} /></label>
          <div className="quality-work-form-pair">
            <label>来源系统<input name="source" maxLength={120} placeholder="如 PQCP" /></label>
            <label>业务编号<input name="reference" maxLength={120} /></label>
          </div>
          <label>待办事项<input name="task" maxLength={200} placeholder="填写后加入「待我处理」" /></label>
          <label>截止日期<input name="dueDate" type="date" /></label>
          <p className="quality-work-form-hint">保存到当前工作区的个人工作项。</p>
        </> : <>
          <p>{panel.item.title} · {panel.item.task}</p>
          <label>处理记录<textarea name="note" required maxLength={2000} rows={4} /></label>
        </>}
        <div className="quality-work-actions">
          <button type="submit" className="solid-button" disabled={noLongerPending}>{busy ? '正在保存…' : panel.mode === 'create' ? '保存工作项' : '完成此待办'}</button>
          <button type="button" className="text-button" onClick={() => {
            if (panel.mode === 'complete' && !noLongerPending) change({ mode: 'detail', item: panel.item })
            else close()
          }}>{noLongerPending ? '关闭' : '取消'}</button>
        </div>
      </fieldset>
    </form>}
    {error && <p role="alert" className="quality-work-error">{error}</p>}
  </Modal>
}
