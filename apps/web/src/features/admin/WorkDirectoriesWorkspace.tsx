import { useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Plus, Search } from 'lucide-react'
import type { WorkDirectory, WorkDirectoryType } from '@agent-server/protocol'
import { ApiError, currentSessionRevision, errorText } from '../../api/client'
import { Modal } from '../../app/Modal'
import { useProjectRequest } from '../projects/queries'
import { MarketAdminPagination, MarketAdminSearch } from '../plugins/MarketAdminDirectory'
import { workDirectoryApi } from './work-directories-api'
import './work-directories.css'

type DirectoryEdit = { mode: 'create' } | { mode: 'update' | 'delete'; row: WorkDirectory }

function DirectoryDialog({ edit, types, close, saved, reload }: {
  edit: DirectoryEdit; types: WorkDirectoryType[]; close: () => void; saved: () => void; reload: () => void
}) {
  const row = edit.mode === 'create' ? undefined : edit.row
  const [code, setCode] = useState(row?.dirTypeCode ?? (types.length === 1 ? types[0]!.code : ''))
  const [path, setPath] = useState(row?.directoryPath ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const lock = useRef(false)
  const typeField = useRef<HTMLSelectElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const deleting = edit.mode === 'delete'
  const valid = deleting || (types.some(type => type.code === code) && path.trim().length > 0)
  const titles = { create: '新增工作目录', update: '编辑工作目录', delete: '删除工作目录' }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (lock.current || !valid) return
    const session = currentSessionRevision()
    lock.current = true
    setBusy(true)
    setError('')
    try {
      if (edit.mode === 'delete') await workDirectoryApi.remove(edit.row.id)
      else if (edit.mode === 'update') await workDirectoryApi.update(edit.row.id, code, path)
      else await workDirectoryApi.create(code, path)
      if (currentSessionRevision() === session) saved()
    } catch (failure) {
      if (currentSessionRevision() === session) {
        setError(errorText(failure, '无法保存工作目录变更。'))
        if (failure instanceof ApiError && (failure.status === 404 || failure.code === 'WORK_DIRECTORY_TYPE_INVALID')) reload()
      }
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  return <Modal title={titles[edit.mode]} className="dictionary-modal" dismissible={!busy}
    initialFocus={deleting ? cancel : typeField} close={close}>
    <form className="dictionary-form" onSubmit={submit}>
      {edit.mode === 'delete' ? <p className="work-directory-path">确认删除「{edit.row.name}」下的 <code>{edit.row.directoryPath}</code> 记录？</p> : <>
        <label className="dictionary-form-field">目录类型
          <select ref={typeField} className="work-directory-type" required value={code} disabled={busy}
            onChange={event => { setCode(event.target.value); setError('') }}>
            <option value="" disabled>请选择目录类型</option>
            {types.map(type => <option key={type.code} value={type.code}>{type.name}（{type.code}）</option>)}
          </select>
        </label>
        <label className="dictionary-form-field">目录路径
          <input type="text" required maxLength={4096} value={path} disabled={busy} autoComplete="off" spellCheck={false}
            onChange={event => setPath(event.target.value)} />
        </label>
      </>}
      {error && <p role="alert" className="dictionary-error">{error}</p>}
      <footer className="modal-footer dictionary-form-actions">
        <button ref={cancel} className="dictionary-button" disabled={busy} type="button" onClick={close}>取消</button>
        <button className={'solid-button' + (deleting ? ' dictionary-danger-button' : '')} type="submit" disabled={busy || !valid}>
          {busy ? '处理中…' : deleting ? '确认删除' : '保存'}
        </button>
      </footer>
    </form>
  </Modal>
}

const initialFilters = { keyword: '', type: '' }

export function WorkDirectoriesWorkspace({ header }: { header: ReactNode }) {
  const { data, error, loading, reload } = useProjectRequest(workDirectoryApi.list, '无法加载工作目录。')
  const [edit, setEdit] = useState<DirectoryEdit>()
  const [filters, setFilters] = useState(initialFilters)
  const [requestedPage, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const table = useRef<HTMLDivElement>(null)
  const types = data?.types ?? []
  const filtered = (data?.items ?? []).filter(row =>
    (!filters.type || filters.type === row.dirTypeCode) &&
    (!filters.keyword || [row.name, row.dirTypeCode, row.directoryPath].some(value => value.toLowerCase().includes(filters.keyword))))
  const page = Math.min(requestedPage, Math.max(1, Math.ceil(filtered.length / pageSize)))
  const offset = (page - 1) * pageSize

  useLayoutEffect(() => {
    if (data && !loading && page < requestedPage) setPage(page)
  }, [data, loading, page, requestedPage])
  useLayoutEffect(() => {
    if (table.current) table.current.scrollTop = 0
  }, [page, pageSize, filters])

  function apply(next: typeof initialFilters) {
    setFilters(next)
    setPage(1)
  }

  return <section className="admin-market-workspace admin-market-table-workspace">
    {header}
    <div className="admin-market-directory work-directories-directory">
      <MarketAdminSearch label="工作目录搜索" locked={!data} apply={fields => apply({
        keyword: String(fields.get('keyword') ?? '').trim().toLowerCase(), type: String(fields.get('type') ?? ''),
      })} reset={() => apply({ ...initialFilters })}>
        <label>关键词<span className="search-field">
          <Search size={16} aria-hidden="true" />
          <input type="search" name="keyword" placeholder="搜索类型名称、编码或目录路径" />
        </span></label>
        <label>目录类型<select name="type" defaultValue="">
          <option value="">全部类型</option>
          {types.map(type => <option key={type.code} value={type.code}>{type.name}</option>)}
        </select></label>
      </MarketAdminSearch>
      <div className="admin-market-toolbar">
        <button type="button" className="solid-button" disabled={loading || !types.length}
          title={data && !types.length ? '请在 sys_server_dir_type 字典中启用目录类型' : undefined}
          onClick={() => setEdit({ mode: 'create' })}><Plus size={16} aria-hidden="true" />新增</button>
      </div>
      <div className="admin-market-table-scroll" ref={table} tabIndex={0} role="region" aria-label="目录配置列表" aria-busy={loading}>
        <table className="admin-market-table work-directories-table" aria-label="工作目录">
          <thead><tr>{['序号', '目录类型', '目录路径', '操作'].map(title => <th key={title} scope="col">{title}</th>)}</tr></thead>
          <tbody>{filtered.slice(offset, offset + pageSize).map((row, index) => <tr key={row.id}>
            <td>{offset + index + 1}</td>
            <th scope="row">{row.name}<code>{row.dirTypeCode}</code></th>
            <td className="work-directory-path">{row.directoryPath}</td>
            <td className="work-directory-action-cell"><div className="work-directory-actions">
              <button className="text-button" type="button" onClick={() => setEdit({ row, mode: 'update' })}>编辑</button>
              <button className="text-button work-directory-delete" type="button" onClick={() => setEdit({ row, mode: 'delete' })}>删除</button>
            </div></td>
          </tr>)}
            {!filtered.length && <tr><td colSpan={4} className="admin-market-table-message">
              {loading ? <span role="status">正在加载工作目录…</span> : error ? <span role="alert">{error}{' '}
                <button type="button" className="text-button" onClick={reload}>重试</button></span>
                : data?.items.length ? '暂无符合条件的工作目录' : '暂无工作目录记录'}
            </td></tr>}
          </tbody>
        </table>
      </div>
      <MarketAdminPagination label="工作目录分页" total={data ? filtered.length : undefined} page={page} pageSize={pageSize}
        filters={filters} disabled={loading || !data} selectPage={setPage} selectPageSize={size => { setPageSize(size); setPage(1) }} />
    </div>
    {edit && <DirectoryDialog edit={edit} types={types} reload={reload} close={() => setEdit(undefined)} saved={() => { setEdit(undefined); reload() }} />}
  </section>
}
