import { useCallback, useRef, useState, type ReactNode, type Ref } from 'react'
import { ChevronDown, ChevronRight, Copy, PencilLine, Plus, Search, Trash2 } from 'lucide-react'
import type { DataDictionaryDetail, DataDictionarySummary } from '@agent-server/protocol'
import { currentSessionRevision, errorText } from '../../api/client'
import { directoryGlyph } from '../../app/directory-icons'
import { useProjectRequest } from '../projects/queries'
import {
  DictionaryDeleteDialog,
  DictionaryExportDialog,
  DictionaryImportDialog,
  DictionaryTypeDialog,
  DictionaryValueDialog,
} from './DictionaryDialogs'
import { dictionaryApi } from './dictionary-api'
import { dictionaryRows } from './dictionary-view'
import './dictionary-workspace.css'

type DictionaryValue = DataDictionaryDetail['values'][number]
type Panel =
  | { mode: 'type'; dictionary?: DataDictionaryDetail }
  | { mode: 'value'; dictionary: DataDictionaryDetail; value?: DictionaryValue; parentCode?: string }
  | { mode: 'delete-value'; dictionary: DataDictionaryDetail; value: DictionaryValue }
  | { mode: 'delete-type'; dictionary: DataDictionaryDetail; revision: string }
  | { mode: 'import' }
  | { mode: 'export'; json: string }

const structureLabel = { flat: '一层结构', two_level: '两层结构' } as const

function DictionaryIcon({ icon }: { icon: DataDictionarySummary['icon'] }) {
  const Glyph = directoryGlyph(icon ?? undefined)
  return <span className="dictionary-icon"><Glyph size={18} aria-hidden="true" /></span>
}

function DictionaryStatus({ enabled }: { enabled: boolean }) {
  return <span className={'dictionary-state' + (enabled ? ' dictionary-state-enabled' : '')}>{enabled ? '启用' : '停用'}</span>
}

function DictionarySearch({ label, placeholder, query, change, inputRef }: {
  label: string; placeholder: string; query: string; change: (value: string) => void; inputRef?: Ref<HTMLInputElement>
}) {
  return <label className="search-field dictionary-search">
    <Search size={16} aria-hidden="true" />
    <input ref={inputRef} type="search" aria-label={label} placeholder={placeholder} value={query} onChange={event => change(event.target.value)} />
  </label>
}

function DictionaryRequestStatus({ loading, error, reload, pending }: {
  loading: boolean; error: string; reload: () => void; pending: string
}) {
  if (error) return <div className="dictionary-request-status" role="alert">
    {error} <button className="text-button" type="button" onClick={reload}>重试</button>
  </div>
  return loading ? <p className="dictionary-request-status" role="status">{pending}</p> : null
}

function DictionaryValueTable({ dictionary, open, collapsed, toggle, search }: {
  dictionary: DataDictionaryDetail
  open: (panel: Panel) => void
  collapsed: ReadonlySet<string>
  toggle: (code: string) => void
  search: string
}) {
  const rows = dictionaryRows(dictionary.values, collapsed, search)
  const hasConfig = dictionary.values.some(value => value.valueJson !== null)
  return <div className="dictionary-table-wrap" role="region" aria-label="字典值列表" tabIndex={0}>
    <table className="dictionary-table">
      <thead><tr>
        <th scope="col" className="dictionary-code-cell">字典值编码</th>
        <th scope="col">字典值名称</th>
        {hasConfig && <th scope="col" className="dictionary-config-cell">配置值</th>}
        <th scope="col" className="dictionary-sort-cell">排序</th>
        <th scope="col">状态</th>
        <th scope="col" className="dictionary-table-actions">操作</th>
      </tr></thead>
      <tbody>{rows.map(({ entry, hasChildren, expanded }) => {
        const Chevron = expanded ? ChevronDown : ChevronRight
        return <tr key={entry.code}>
          <td className="dictionary-code-cell"><code>{entry.code}</code></td>
          <td>
            <div className={'dictionary-value-name' + (entry.parentCode !== null ? ' dictionary-child' : '')}>
              {hasChildren && !search.trim() && <button
                type="button" className="icon-button dictionary-expand-entry" aria-expanded={expanded}
                aria-label={`${expanded ? '收起' : '展开'} ${entry.name}`} onClick={() => toggle(entry.code)}
              ><Chevron size={15} aria-hidden="true" /></button>}
              <div>
                <strong>{entry.name}</strong>
                <code className="dictionary-narrow-code">{entry.code}</code>
                {hasConfig && entry.valueJson !== null && <code className="dictionary-narrow-code">{JSON.stringify(entry.valueJson)}</code>}
              </div>
            </div>
          </td>
          {hasConfig && <td className="dictionary-config-cell">{entry.valueJson !== null ? <code>{JSON.stringify(entry.valueJson)}</code> : '—'}</td>}
          <td className="dictionary-sort-cell">{entry.sortOrder}</td>
          <td><DictionaryStatus enabled={entry.enabled} /></td>
          <td><div className="dictionary-row-actions">
            <button type="button" aria-haspopup="dialog" onClick={() => open({ mode: 'value', dictionary, value: entry })}>编辑</button>
            <button type="button" className="dictionary-danger" onClick={() => open({ mode: 'delete-value', dictionary, value: entry })}>删除</button>
            {dictionary.structure === 'two_level' && entry.parentCode === null && <button type="button"
              onClick={() => open({ mode: 'value', dictionary, parentCode: entry.code })}>新增子项</button>}
          </div></td>
        </tr>
      })}</tbody>
    </table>
    {!rows.length && <p className="dictionary-empty">{search.trim() ? '没有匹配的字典值。' : '暂无字典值。'}</p>}
  </div>
}

export function DictionaryWorkspace({ menuControl }: { menuControl?: ReactNode } = {}) {
  const [selected, setSelected] = useState<string>()
  const [version, setVersion] = useState(0)
  const [typeSearch, setTypeSearch] = useState('')
  const [valueSearch, setValueSearch] = useState('')
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  const [panel, setPanel] = useState<Panel>()
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [exporting, setExporting] = useState(false)
  const exportLock = useRef(false)
  const typeSearchInput = useRef<HTMLInputElement>(null)
  const deleteTypeButton = useRef<HTMLButtonElement>(null)
  const list = useProjectRequest(dictionaryApi.list, '无法加载字典类型。', version)
  const [afterDelete, setAfterDelete] = useState<{ before: typeof list.data; items: DataDictionarySummary[] }>()
  const types = afterDelete && afterDelete.before === list.data ? afterDelete.items : list.data?.items ?? []
  const activeCode = selected ?? types[0]?.code
  const loadDetail = useCallback((signal: AbortSignal) => dictionaryApi.detail(activeCode ?? '', signal), [activeCode])
  const detail = useProjectRequest(loadDetail, '无法加载字典详情。', version, Boolean(activeCode))
  const dictionary = detail.data
  const query = typeSearch.trim().toLowerCase()
  const visibleTypes = types.filter(type => type.name.toLowerCase().includes(query) || type.code.toLowerCase().includes(query))

  function choose(code?: string) {
    setSelected(code)
    setValueSearch('')
    setCollapsed(new Set())
    setNotice('')
    setError('')
  }

  function open(next: Panel) {
    setPanel(next)
    setError('')
    setNotice('')
  }

  function saved(result: DataDictionaryDetail) {
    if (result.code !== activeCode) {
      choose(result.code)
      setTypeSearch('')
    }
    if (panel?.mode === 'value' && panel.parentCode) {
      const parent = panel.parentCode
      setCollapsed(previous => new Set([...previous].filter(code => code !== parent)))
    }
    setPanel(undefined)
    setNotice(panel?.mode === 'import' ? '字典已导入。' : panel?.mode === 'delete-value' ? '字典值已删除。' : '字典已保存。')
    setVersion(value => value + 1)
  }

  function deleted(code: string) {
    setAfterDelete({ before: list.data, items: types.filter(type => type.code !== code) })
    choose(visibleTypes.find(type => type.code !== code)?.code)
    setPanel(undefined)
    setNotice('字典类型已删除。')
    setVersion(value => value + 1)
    requestAnimationFrame(() => typeSearchInput.current?.focus({ preventScroll: true }))
  }

  function toggle(code: string) {
    setCollapsed(previous => previous.has(code)
      ? new Set([...previous].filter(item => item !== code))
      : new Set([...previous, code]))
  }

  async function copy(dictionaryCode: string) {
    if (exportLock.current) return
    const session = currentSessionRevision()
    exportLock.current = true
    setExporting(true)
    setError('')
    setNotice('')
    try {
      const document = await dictionaryApi.export(dictionaryCode)
      if (currentSessionRevision() !== session) return
      const json = JSON.stringify(document, null, 2)
      try {
        await navigator.clipboard.writeText(json)
        if (currentSessionRevision() === session) setNotice('字典 JSON 已复制。')
      } catch {
        if (currentSessionRevision() === session) open({ mode: 'export', json })
      }
    } catch (failure) {
      if (currentSessionRevision() === session) setError(errorText(failure, '无法复制字典。'))
    } finally {
      exportLock.current = false
      setExporting(false)
    }
  }

  function close() {
    setPanel(undefined)
    if (panel?.mode === 'delete-type') {
      requestAnimationFrame(() => {
        const trigger = deleteTypeButton.current
        const focusTarget = trigger && !trigger.disabled ? trigger : typeSearchInput.current
        focusTarget?.focus({ preventScroll: true })
      })
    }
  }
  return <section className="dictionary-workspace" aria-label="数据字典">
    <div className="dictionary-layout">
      <aside className="dictionary-browser" aria-label="字典类型">
        <header className="dictionary-browser-heading">
          <div>{menuControl}<h2>字典类型</h2></div>
          <button type="button" className="dictionary-button" disabled={list.loading || Boolean(list.error) || exporting}
            onClick={() => open({ mode: 'import' })}>导入字典</button>
        </header>
        <DictionarySearch label="搜索字典类型" placeholder="搜索字典类型" query={typeSearch} change={setTypeSearch} inputRef={typeSearchInput} />
        <DictionaryRequestStatus {...list} pending="正在加载字典类型…" />
        {list.data && <div className="dictionary-types" role="group" aria-label="字典类型列表">
          {visibleTypes.map(type => <button type="button" key={type.code} aria-pressed={activeCode === type.code}
            disabled={exporting} onClick={() => choose(type.code)} aria-label={type.name}>
            <DictionaryIcon icon={type.icon} />
            <span className="dictionary-type-label"><strong>{type.name}</strong><code>{type.code}</code></span>
            <span className="dictionary-type-count" aria-label={`${type.valueCount} 项`}>{type.valueCount}</span>
          </button>)}
        </div>}
        {list.data && !visibleTypes.length && <p className="dictionary-muted">{query ? '没有匹配的字典类型。' : '暂无字典类型。'}</p>}
        <button type="button" className="dictionary-button dictionary-create" disabled={list.loading || Boolean(list.error) || exporting}
          onClick={() => open({ mode: 'type' })}><Plus size={16} aria-hidden="true" />新增字典类型</button>
      </aside>
      <section className="dictionary-detail" aria-label="当前字典">
        <DictionaryRequestStatus {...detail} pending="正在加载字典详情…" />
        {error && <p className="dictionary-error" role="alert">{error}</p>}
        {notice && <p className="dictionary-notice" role="status">{notice}</p>}
        {dictionary && <>
          <header className="dictionary-detail-heading">
            <div className="dictionary-summary">
              <DictionaryIcon icon={dictionary.icon} />
              <div className="dictionary-summary-text">
                <div className="dictionary-title"><h1>{dictionary.name}</h1><DictionaryStatus enabled={dictionary.enabled} /></div>
                <p className="dictionary-meta"><code>{dictionary.code}</code><span>{structureLabel[dictionary.structure]}</span></p>
                {dictionary.description && <p className="dictionary-description">{dictionary.description}</p>}
              </div>
            </div>
            <div className="dictionary-heading-actions">
              <button type="button" className="dictionary-button" disabled={exporting} onClick={() => void copy(dictionary.code)}>
                <Copy size={15} aria-hidden="true" />{exporting ? '正在复制…' : '复制字典'}
              </button>
              <button type="button" className="dictionary-button" aria-haspopup="dialog" disabled={exporting}
                onClick={() => open({ mode: 'type', dictionary })}><PencilLine size={15} aria-hidden="true" />编辑字典</button>
              <button ref={deleteTypeButton} type="button" className="dictionary-button dictionary-danger"
                disabled={!dictionary.revision || exporting || list.loading || detail.loading || Boolean(list.error || detail.error)}
                onClick={() => {
                  if (dictionary.revision) open({ mode: 'delete-type', dictionary, revision: dictionary.revision })
                }}><Trash2 size={15} aria-hidden="true" />删除字典</button>
            </div>
          </header>
          <div className="dictionary-list-heading">
            <DictionarySearch label="搜索字典值" placeholder="搜索编码或名称" query={valueSearch} change={setValueSearch} />
            <button type="button" className="solid-button dictionary-button" disabled={exporting}
              onClick={() => open({ mode: 'value', dictionary })}><Plus size={16} aria-hidden="true" />
              {dictionary.structure === 'two_level' ? '新增一级分类' : '新增字典值'}
            </button>
          </div>
          <DictionaryValueTable dictionary={dictionary} open={open} collapsed={collapsed} toggle={toggle} search={valueSearch} />
        </>}
        {!activeCode && list.data && <p className="dictionary-empty dictionary-muted">新增或导入字典后，可在此维护字典值。</p>}
      </section>
    </div>
    {panel?.mode === 'type' && <DictionaryTypeDialog dictionary={panel.dictionary} close={close} saved={saved} />}
    {panel?.mode === 'value' && <DictionaryValueDialog dictionary={panel.dictionary} value={panel.value} parentCode={panel.parentCode} close={close} saved={saved} />}
    {panel?.mode === 'delete-value' && <DictionaryDeleteDialog dictionary={panel.dictionary} value={panel.value} close={close} saved={saved} />}
    {panel?.mode === 'delete-type' && <DictionaryDeleteDialog dictionary={panel.dictionary} revision={panel.revision}
      close={close} saved={deleted} reload={detail.reload} />}
    {panel?.mode === 'import' && <DictionaryImportDialog close={close} saved={saved} />}
    {panel?.mode === 'export' && <DictionaryExportDialog json={panel.json} close={close} />}
  </section>
}
