import { useCallback, useEffect, useRef, useState } from 'react'
import type { RepositoryMarketSource } from '@agent-server/protocol'
import { currentSessionRevision, errorText } from '../../api/client'
import { Modal } from '../../app/Modal'
import { useProjectRequest } from '../projects/queries'
import { ProjectStatus } from '../projects/ProjectStatus'
import { scanPath } from './AdminMarketSourceForm'
import { MarketAdminPagination } from './MarketAdminDirectory'
import { syncStatus } from './market-sync-format'
import { activeSync, SyncRecord, SyncSummary } from './MarketSyncRecord'
import { syncApi, type SyncAction, type TaskQuery } from './market-sync-api'
import './market-sync.css'

const initialQuery: TaskQuery = { page: 1, limit: 20, status: '', operator: '', from: '', to: '' }
const isoTime = (value: string) => value ? new Date(value).toISOString() : ''

function TaskFilters({ apply }: { apply: (next: TaskQuery) => void }) {
  const [error, setError] = useState('')
  return <form role="search" aria-label="同步记录筛选" className="market-admin-form" onSubmit={event => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const read = (key: string) => String(data.get(key) ?? '').trim()
    const from = isoTime(read('from'))
    const to = isoTime(read('to'))
    if (from && to && from > to) return setError('开始时间不能晚于结束时间。')
    setError('')
    apply({ ...initialQuery, status: read('status'), operator: read('operator'), from, to })
  }} onReset={() => { setError(''); apply({ ...initialQuery }) }}>
    <fieldset>
      <label>同步状态<select name="status">
        <option value="">全部状态</option>
        {Object.entries(syncStatus).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <label>操作人<input name="operator" type="search" placeholder="登录用户名" maxLength={64} /></label>
      <label>开始时间<input type="datetime-local" name="from" /></label>
      <label>结束时间<input type="datetime-local" name="to" /></label>
    </fieldset>
    {error && <p className="market-admin-error" role="alert">{error}</p>}
    <div className="market-admin-actions">
      <button type="submit" className="market-admin-button">查询</button>
      <button type="reset" className="text-button">重置</button>
    </div>
  </form>
}

function Exclusions({ code, noun, refresh }: { code: string; noun: string; refresh: () => void }) {
  const load = useCallback((signal: AbortSignal) => syncApi.exclusions(code, signal), [code])
  const list = useProjectRequest(load, '排除名单加载失败。')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [query, setQuery] = useState('')
  const items = list.data?.items.filter(item => item.skillCode.toLowerCase().includes(query.trim().toLowerCase()))
  async function change(skillCode: string, form?: HTMLFormElement) {
    if (busy) return
    setError('')
    setNotice('')
    if (!skillCode) return setError('请输入' + noun + '代号。')
    const session = currentSessionRevision()
    setBusy(true)
    try {
      if (form) await syncApi.exclude(code, skillCode, String(new FormData(form).get('reason') ?? '').trim())
      else await syncApi.restore(code, skillCode)
      if (currentSessionRevision() !== session) return
      form?.reset()
      setNotice(form ? '已加入排除名单。' : '已解除排除，下次同步时将重新检查该' + noun + '。')
      list.reload()
      refresh()
    } catch (failure) {
      if (currentSessionRevision() === session) setError(errorText(failure, '保存排除名单失败，请重试。'))
    } finally { setBusy(false) }
  }
  return <section className="market-admin-section" aria-label="排除名单">
    <p className="market-admin-hint">加入后，该来源中已上架的同代号{noun}会立即下架，后续同步将跳过该{noun}。解除后可再次同步。</p>
    <form className="market-admin-form" onSubmit={event => {
      event.preventDefault()
      const form = event.currentTarget
      void change(String(new FormData(form).get('skillCode') ?? '').trim(), form)
    }}>
      <fieldset disabled={busy}>
        <label>{noun}代号<input required name="skillCode" maxLength={255} /></label>
        <label>排除原因<input name="reason" maxLength={500} placeholder="选填" /></label>
      </fieldset>
      <div><button className="market-admin-button" type="submit" disabled={busy}>加入排除名单</button></div>
    </form>
    {error && <p className="market-admin-error" role="alert">{error}</p>}
    {notice && <p className="market-admin-notice" role="status">{notice}</p>}
    <ProjectStatus {...list} label="正在加载排除名单…" />
    {!!list.data?.items.length && <div className="market-admin-form">
      <input type="search" aria-label="搜索排除名单" placeholder={'搜索' + noun + '代号'} value={query} onChange={e => setQuery(e.target.value)} />
    </div>}
    <ul className="market-admin-list">
      {items?.map(({ skillCode, reason }) => <li key={skillCode}>
        <div><strong>{skillCode}</strong>{reason && <p>{reason}</p>}</div>
        <button className="market-admin-button" type="button" disabled={busy || list.loading}
          onClick={() => void change(skillCode)} aria-label={'解除排除 ' + skillCode}>解除排除</button>
      </li>)}
    </ul>
    {!items?.length && list.data && <p className="market-admin-hint">{query ? '没有匹配的' + noun : '暂无排除项'}</p>}
  </section>
}

export function MarketSourceSync({ source, close, refresh, toggle, loading }: {
  source: RepositoryMarketSource; close: () => void; refresh: () => void; toggle: () => void; loading: boolean
}) {
  const code = source.sourceCode
  const noun = source.kind === 'plugin' ? '插件' : '技能'
  const root = source.kind === 'plugin' ? source.pluginsRoot : source.skillsRoot
  const [tab, setTab] = useState<'records' | 'exclusions'>('records')
  const [query, setQuery] = useState(initialQuery)
  const [selected, setSelected] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const running = useRef(false)
  const loadList = useCallback((signal: AbortSignal) => syncApi.tasks(code, query, signal), [code, query])
  const loadRecord = useCallback((signal: AbortSignal) => syncApi.record(code, selected, signal), [code, selected])
  const history = useProjectRequest(loadList, '同步记录加载失败。', 0, !selected && tab === 'records')
  const record = useProjectRequest(loadRecord, '同步详情加载失败。', 0, !!selected && tab === 'records')
  const task = record.data?.task
  const waiting = selected ? activeSync(task?.status) : history.data?.items.some(item => activeSync(item.status))
  const syncing = waiting || activeSync(source.syncStatus)
  const startDisabled = busy || syncing || (history.loading && !history.data)
  const completed = ['success', 'partial_success'].includes(task?.status ?? source.syncStatus ?? '')
  const current = selected ? record : history
  useEffect(() => {
    if (!waiting || current.loading || tab !== 'records') return
    const timer = window.setTimeout(current.reload, 1800)
    return () => window.clearTimeout(timer)
  }, [waiting, current.loading, current.reload, tab])
  useEffect(() => {
    if (task && !activeSync(task.status)) refresh()
  }, [task, refresh])

  async function start(action?: SyncAction) {
    if (running.current || syncing) return
    const session = currentSessionRevision()
    running.current = true
    setBusy(true)
    setError('')
    try {
      const next = await syncApi.start(code, action)
      if (session !== currentSessionRevision()) return
      setSelected(next.id)
      refresh()
    } catch (failure) {
      if (session === currentSessionRevision()) setError(errorText(failure, '同步任务提交失败，请重试。'))
    } finally {
      running.current = false
      setBusy(false)
    }
  }

  return <Modal title={'同步' + noun + ' · ' + source.name} className="admin-drawer" close={close} dismissible={!busy}>
    <div className="market-sync-body">
      <div className="market-admin-tabs">
        <button type="button" className="market-admin-button" aria-pressed={tab === 'records'} disabled={busy}
          onClick={() => { setTab('records'); setSelected(''); setError('') }}>同步记录</button>
        <button type="button" className="market-admin-button" aria-pressed={tab === 'exclusions'} disabled={busy}
          onClick={() => { setTab('exclusions'); setError('') }}>排除名单</button>
      </div>
      {tab === 'exclusions' && <Exclusions noun={noun} code={code} refresh={refresh} />}
      <section className="market-sync-records" hidden={tab !== 'records'}>
        <div className="market-admin-toolbar">
          <div className="market-admin-hint">
            <p>公开仓库，仅读取。</p>
            <p>扫描 {source.defaultBranch} · {scanPath(source.repoUrl, source.defaultBranch, root, source.gitProvider)}</p>
          </div>
          {!selected && <div className="market-admin-actions">
            <button className="market-admin-button" type="button" disabled={startDisabled}
              onClick={() => void start({ force: true })}>强制同步</button>
            <button className="solid-button" type="button" disabled={startDisabled}
              onClick={() => void start()}>{busy ? '正在提交…' : syncing ? '同步中…' : '开始同步'}</button>
          </div>}
          {selected && <button className="market-admin-button" type="button" disabled={busy}
            onClick={() => { setSelected(''); setError('') }}>返回记录</button>}
        </div>
        <div className="market-admin-toolbar">
          <p className="market-admin-hint">{source.enabled ? '市场已启用。同步成功会更新市场内容，已安装的版本保持不变。'
            : selected && task?.noChanges ? '来源仍未启用，市场不可见。'
            : completed && !syncing
              ? '同步已完成，来源仍未启用。市场不可见，可先预览已同步的文件。'
              : '市场不可见。可先同步并检查内容，启用后用户才能看到已上架卡片。'}</p>
          <button type="button" className="market-admin-button" disabled={busy || loading} onClick={toggle}>
            {source.enabled ? '停用来源' : '启用来源'}</button>
        </div>
        {!selected && <p className="market-admin-hint">默认先检查变化，无变化时跳过扫描。强制同步会重新扫描全部{noun}。同步会自动下架上游已移除的{noun}。</p>}
        {error && <p className="market-admin-error" role="alert">{error}</p>}
        <div hidden={!!selected}><TaskFilters apply={next => setQuery({ ...next, limit: query.limit })} /></div>
        <ProjectStatus {...current} loading={current.loading && !current.data} label="正在加载同步记录…" />
        {selected ? record.data && <>
          {task && ['failed', 'partial_success'].includes(task.status) &&
            <div><button type="button" className="market-admin-button" disabled={busy || syncing}
              onClick={() => void start({ retryId: task.id })}>重试同步</button></div>}
          <SyncRecord source={source} key={record.data.task.id} record={record.data} />
        </> : history.data && <>
          {history.data.items.map(item => <article key={item.id} className="sync-task">
            <SyncSummary noun={noun} task={item} />
            <button type="button" className="text-button" disabled={busy}
              onClick={() => { setSelected(item.id); setError('') }}>查看详情</button>
          </article>)}
          {!history.data.items.length && <p className="market-admin-hint">暂无符合条件的同步记录</p>}
          <MarketAdminPagination label="同步记录分页" total={history.data.total} page={query.page} pageSize={query.limit} filters={query}
            disabled={history.loading || busy} selectPage={page => setQuery({ ...query, page })}
            selectPageSize={limit => setQuery({ ...query, limit, page: 1 })} />
        </>}
      </section>
    </div>
  </Modal>
}
