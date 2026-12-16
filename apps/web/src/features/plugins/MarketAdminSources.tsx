import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Plus, Search, Trash2 } from 'lucide-react'
import {
  dataDictionaryDetailSchema, marketKindSchema, marketSourceSchema, marketSourcesSchema,
  type AdminCreateMarketSourceInput, type MarketSource, type RepositoryMarketSource, marketSyncStatusSchema,
} from '@agent-server/protocol'
import { ApiError, currentSessionRevision, errorText, request, write } from '../../api/client'
import { Modal } from '../../app/Modal'
import { useProjectRequest } from '../projects/queries'
import { AdminMarketSourceForm, publicationHint, sourceTypeNames } from './AdminMarketSourceForm'
import { MarketSourceDelete } from './MarketSourceDelete'
import { MarketSourceSync } from './MarketSourceSync'
import { activeSync, syncStatus, syncTime } from './MarketSyncRecord'
import { MarketAdminPagination, MarketAdminSearch } from './MarketAdminDirectory'

const sourcesPath = '/admin/market/sources'
const emptyFilters = { keyword: '', kind: '', status: '' }
const titles = { create: '新增市场来源', detail: '市场来源详情', update: '修改市场来源', enable: '启用市场来源', disable: '停用市场来源' }
type Panel = { mode: 'create'; source?: undefined } | { mode: 'detail' | 'update'; source: MarketSource }
  | { mode: 'enable' | 'disable'; source: RepositoryMarketSource }

const loadSources = (signal: AbortSignal) => request(sourcesPath, marketSourcesSchema, { signal, cache: 'no-store' })

async function loadMarketKinds(signal: AbortSignal) {
  const dictionary = await request('/dictionaries/market_kinds', dataDictionaryDetailSchema, { signal, cache: 'no-store' })
  return dictionary.values.filter(value => marketKindSchema.safeParse(value.code).success)
}

function matches(source: MarketSource, { keyword, kind, status }: typeof emptyFilters) {
  return (!kind || source.kind === kind)
    && (!status || (source.enabled ? 'enabled' : 'disabled') === status)
    && (!keyword || [source.name, source.sourceCode, source.repoUrl].some(value => value?.toLowerCase().includes(keyword)))
}

function SourceStatus({ source }: { source: MarketSource }) {
  if (source.sourceType !== 'repository') return '—'
  const status = marketSyncStatusSchema.safeParse(source.syncStatus)
  return <>
    <span>{status.success ? syncStatus[status.data] : '未同步'}</span>
    {source.lastSyncedAt && <div className="admin-market-code"><time dateTime={source.lastSyncedAt}>{syncTime(source.lastSyncedAt)}</time></div>}
  </>
}

export function MarketAdminSources({ header }: { header: ReactNode }) {
  const sources = useProjectRequest(loadSources, '加载市场来源失败。')
  const marketKinds = useProjectRequest(loadMarketKinds, '加载市场字典失败。')
  const marketNames = new Map(marketKinds.data?.map(({ code, name }) => [code, name]))
  for (const { kind } of sources.data?.sources ?? []) {
    if (!marketNames.has(kind)) marketNames.set(kind, kind)
  }
  const [syncTarget, setSyncSource] = useState<RepositoryMarketSource>()
  const repositories = sources.data?.sources.filter(source => source.sourceType === 'repository')
  const syncSource = repositories?.find(source => source.sourceCode === syncTarget?.sourceCode) ?? syncTarget
  const [checked, setChecked] = useState<string[]>([])
  const [deleteTargets, setDeleteTargets] = useState<MarketSource[]>()
  const [panel, setPanel] = useState<Panel>()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const cancelConfirmation = useRef<HTMLButtonElement>(null)
  const [filters, setFilters] = useState(emptyFilters)
  const [requestedPage, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const table = useRef<HTMLDivElement>(null)
  const filtered = sources.data?.sources.filter(source => matches(source, filters)) ?? []
  const page = Math.min(requestedPage, Math.max(1, Math.ceil(filtered.length / pageSize)))
  const offset = (page - 1) * pageSize
  const rows = filtered.slice(offset, offset + pageSize)
  const selectable = rows.filter(source => source.sourceType === 'repository')
  const isSelected = (source: MarketSource) => source.sourceType === 'repository' && checked.includes(source.sourceCode)
  const selected = selectable.filter(isSelected)
  const allChecked = selectable.length > 0 && selected.length === selectable.length
  const locked = busy || sources.loading

  useEffect(() => {
    if (sources.loading || !sources.data?.sources.some(item =>
      item.sourceType === 'repository' && activeSync(item.syncStatus))) return
    const timer = window.setTimeout(sources.reload, 3000)
    return () => window.clearTimeout(timer)
  }, [sources.data, sources.loading, sources.reload])
  useEffect(() => {
    if (sources.data && !sources.loading && page < requestedPage) setPage(page)
  }, [page, requestedPage, sources.data, sources.loading])
  useLayoutEffect(() => {
    setChecked([])
    if (table.current) table.current.scrollTop = 0
  }, [filters, page, pageSize])

  function apply(filters: typeof emptyFilters) {
    setFilters(filters)
    setPage(1)
  }

  function open(next: Panel) {
    setError('')
    setNotice('')
    if (['create', 'detail', 'update'].includes(next.mode)) marketKinds.reload()
    setPanel(next)
  }

  async function change(action: () => Promise<unknown>, message: string) {
    if (pending.current) return
    const session = currentSessionRevision()
    pending.current = true
    setBusy(true)
    setError('')
    try {
      await action()
      if (session !== currentSessionRevision()) return
      setPanel(undefined)
      setNotice(message)
      sources.reload()
    } catch (failure) {
      if (session === currentSessionRevision()) {
        setError(errorText(failure, '操作失败，请重试。'))
        if (failure instanceof ApiError && failure.code === 'MARKET_SOURCE_KIND_INVALID') marketKinds.reload()
      }
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  function save(input: AdminCreateMarketSourceInput) {
    if (panel?.mode === 'create') {
      void change(() => request(sourcesPath, marketSourceSchema, write(input)), '已保存来源。')
    } else if (panel?.mode === 'update') {
      const original = panel.source
      const changed = Object.fromEntries(Object.entries(input).filter(([key, value]) =>
        key !== 'sourceCode' && original[key as keyof MarketSource] !== value &&
        !(value === '' && (key === 'skillsRoot' || key === 'pluginsRoot') && original.sourceType === 'repository' && !original[key])))
      if (!Object.keys(changed).length) {
        setPanel(undefined)
        sources.reload()
        return
      }
      void change(() => request(sourcesPath + '/' + encodeURIComponent(original.sourceCode), marketSourceSchema,
        write(changed, 'PATCH')), '已保存来源。')
    }
  }

  function toggle(source: RepositoryMarketSource) {
    open({ mode: source.enabled ? 'disable' : 'enable', source })
  }

  const confirmation = panel?.mode === 'enable' || panel?.mode === 'disable' ? panel : undefined
  const published = repositories?.find(source => source.sourceCode === confirmation?.source.sourceCode)?.publishedCount
  const confirming = !!confirmation

  function changeVisibility(source: RepositoryMarketSource, enabled: boolean) {
    void change(() => request(sourcesPath + '/' + encodeURIComponent(source.sourceCode), marketSourceSchema,
      write({ enabled }, 'PATCH')), enabled ? '已启用来源。' : '已停用来源。')
  }

  function finishDelete(failed: string[] | null) {
    setChecked(failed ?? [])
    if (!failed?.length) {
      if (failed && deleteTargets) setNotice('已删除 ' + deleteTargets.length + ' 个来源。')
      setDeleteTargets(undefined)
    }
    sources.reload()
  }

  return <section className="admin-market-workspace admin-market-table-workspace">
    {header}
    {notice && <p className="market-admin-notice" role="status">{notice}</p>}
    <section className="admin-market-directory" aria-label="市场来源管理">
      <MarketAdminSearch label="市场来源配置查询" locked={busy} apply={fields => apply({
        keyword: String(fields.get('keyword') ?? '').trim().toLowerCase(),
        kind: String(fields.get('kind') ?? ''), status: String(fields.get('status') ?? ''),
      })} reset={() => apply({ ...emptyFilters })}>
        <label>关键词<span className="search-field">
          <Search size={16} aria-hidden="true" />
          <input type="search" name="keyword" maxLength={120} placeholder="搜索名称、编码或仓库地址" />
        </span></label>
        <label>所属市场<select name="kind" defaultValue="">
          <option value="">全部市场</option>
          {Array.from(marketNames, ([code, name]) => <option key={code} value={code}>{name}</option>)}
        </select></label>
        <label>状态<select name="status" defaultValue="">
          <option value="">全部状态</option>
          <option value="enabled">已启用</option>
          <option value="disabled">已停用</option>
        </select></label>
      </MarketAdminSearch>
      <div className="admin-market-toolbar">
        <button type="button" className="solid-button" disabled={busy} onClick={() => open({ mode: 'create' })}>
          <Plus size={16} aria-hidden="true" />新增来源
        </button>
        <div className="market-source-selection">
          <span aria-live="polite">{selected.length > 0 && `已选 ${selected.length} 项`}</span>
          <button type="button" className="market-admin-button market-admin-delete" disabled={locked || !selected.length}
            onClick={() => { setNotice(''); setDeleteTargets(selected) }}>
            <Trash2 size={15} aria-hidden="true" />删除
          </button>
        </div>
      </div>
      <div ref={table} className="admin-market-table-scroll" role="region" aria-label="来源列表" tabIndex={0} aria-busy={sources.loading}>
        <table className="admin-market-table market-source-table" aria-label="市场来源配置">
          <thead><tr>
            <th scope="col"><input className="market-source-check" type="checkbox" aria-label="全选当前页"
              checked={allChecked} disabled={locked || !selectable.length}
              ref={input => { if (input) input.indeterminate = selected.length > 0 && !allChecked }}
              onChange={event => setChecked(event.target.checked ? selectable.map(source => source.sourceCode) : [])} /></th>
            <th scope="col">来源编码</th><th scope="col">来源名称</th><th scope="col">所属市场</th><th scope="col">官方类型</th>
            <th scope="col">仓库地址</th><th scope="col">默认分支</th><th scope="col">最近同步</th><th scope="col">市场状态</th><th scope="col">操作</th>
          </tr></thead>
          <tbody>
            {rows.map(source => <tr key={source.sourceCode} className={isSelected(source) ? 'market-source-selected' : undefined}>
              <td><input type="checkbox" className="market-source-check" aria-label={'选择 ' + source.name}
                title={source.sourceType === 'official' ? '官方来源不支持删除。' : undefined}
                disabled={locked || source.sourceType === 'official'} checked={isSelected(source)}
                onChange={event => setChecked(event.target.checked
                  ? [...checked, source.sourceCode] : checked.filter(code => code !== source.sourceCode))} /></td>
              <td><button type="button" className="admin-market-title text-button" disabled={locked}
                onClick={() => open({ mode: 'detail', source })}><code>{source.sourceCode}</code></button></td>
              <th scope="row">{source.name}</th>
              <td className="market-source-kind">{marketNames.get(source.kind) ?? source.kind}</td>
              <td>{sourceTypeNames[source.sourceType]}</td>
              <td className="admin-market-source-address">{source.repoUrl ?? '—'}</td>
              <td>{source.defaultBranch ?? '—'}</td>
              <td><SourceStatus source={source} /></td>
              <td><span className={'admin-market-status' + (source.enabled ? ' admin-market-status-active' : '')}>
                {source.enabled ? '已启用' : '已停用'}
              </span>
                {source.sourceType === 'repository' && <>
                  {!source.enabled && <div className="admin-market-code">市场不可见</div>}
                  <div className="admin-market-code">已上架 {source.publishedCount ?? '—'} / 总计 {source.skillCount ?? '—'}</div>
                </>}
              </td>
              <td><div className="market-admin-actions">
                {source.sourceType === 'repository' &&
                  <button type="button" className="market-admin-button" aria-label={(source.enabled ? '停用 ' : '启用 ') + source.name}
                    disabled={locked} onClick={() => toggle(source)}>{source.enabled ? '停用' : '启用'}</button>}
                {source.sourceType === 'repository' &&
                  <button type="button" className="market-admin-button" aria-label={(source.kind === 'plugin' ? '同步插件 ' : '同步技能 ') + source.name}
                    disabled={locked} onClick={() => setSyncSource(source)}>同步{source.kind === 'plugin' ? '插件' : '技能'}</button>}
                <button type="button" className="market-admin-button" aria-label={'修改 ' + source.name}
                  disabled={locked} onClick={() => open({ mode: 'update', source })}>修改</button>
              </div></td>
            </tr>)}
            {filtered.length === 0 && <tr><td colSpan={10} className="admin-market-table-message">
              {sources.loading ? <span role="status">正在加载来源…</span> : sources.error ? <span role="alert">{sources.error}{' '}
                <button type="button" className="text-button" onClick={sources.reload}>重试</button></span> : '暂无符合条件的来源'}
            </td></tr>}
          </tbody>
        </table>
      </div>
      <MarketAdminPagination label="市场来源配置分页" total={sources.data ? filtered.length : undefined} page={page} pageSize={pageSize} filters={filters}
        disabled={busy || sources.loading || !sources.data} selectPage={setPage} selectPageSize={size => { setPageSize(size); setPage(1) }} />
    </section>
    {syncSource && <MarketSourceSync source={syncSource} refresh={sources.reload} toggle={() => toggle(syncSource)} loading={sources.loading}
      close={() => { setSyncSource(undefined); sources.reload() }} />}
    {deleteTargets && <MarketSourceDelete targets={deleteTargets} marketNames={marketNames} close={() => setDeleteTargets(undefined)} complete={finishDelete} />}
    {panel && <Modal title={titles[panel.mode]}
      className={confirming ? 'market-admin-modal' : 'admin-drawer market-source-drawer'}
      close={() => setPanel(undefined)}
      dismissible={!busy} initialFocus={confirming ? cancelConfirmation : undefined}>
      {error && <p role="alert" className="market-admin-error">{error}</p>}
      {confirmation ? <>
        <p>确认{confirmation.source.enabled ? '停用' : '启用'}「{confirmation.source.name}」？</p>
        {confirmation.source.enabled
          ? <p>市场将立即隐藏该来源，用户无法下载、新装或更新。正在进行的同步和已安装的版本不受影响。</p>
          : <p>{publicationHint(published)}启用不会发起同步。后续同步成功会更新市场内容。</p>}
        <footer className="modal-footer market-admin-actions">
          <button type="button" className="market-admin-button" ref={cancelConfirmation} disabled={busy} onClick={() => setPanel(undefined)}>取消</button>
          <button type="button" className="solid-button" disabled={busy}
            onClick={() => changeVisibility(confirmation.source, confirmation.mode === 'enable')}>
            {busy ? '正在保存…' : confirmation.mode === 'enable' ? '确认启用' : '确认停用'}</button>
        </footer>
      </> : <AdminMarketSourceForm source={panel.source} readOnly={panel.mode === 'detail'} marketKinds={marketKinds}
        busy={busy} close={() => setPanel(undefined)} save={save} />}
    </Modal>}
  </section>
}
