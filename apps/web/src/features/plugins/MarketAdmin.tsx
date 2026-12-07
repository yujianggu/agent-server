import { useCallback, useRef, useState } from 'react'
import { Settings2 } from 'lucide-react'
import {
  marketItemSchema, marketItemsSchema, marketSourceSchema, marketSourcesSchema,
  type CreateMarketItemInput, type CreateMarketSourceInput, type MarketItem, type MarketItemStatus, type MarketKind, type MarketSource,
} from '@agent-server/protocol'
import { currentSessionRevision, errorText, request, write } from '../../api/client'
import { Modal } from '../../app/Modal'
import { useProjectPages, useProjectRequest } from '../projects/queries'
import { MarketAdminPreview, MarketItemForm, MarketSourceForm } from './MarketAdminForms'
import './market-admin.css'

const sourcesPath = '/market/admin/sources'
const itemsPath = '/market/admin/items'
const statusLabels = { draft: '草稿', published: '已上架', unlisted: '已下架' } as const
type Panel = { type: 'source'; source?: MarketSource } | { type: 'item'; item?: MarketItem } | { type: 'preview'; item: MarketItem }

function sourcePath(sourceCode: string) {
  return `${sourcesPath}/${encodeURIComponent(sourceCode)}`
}

function itemPath(id: string) {
  return `${itemsPath}/${encodeURIComponent(id)}`
}

export function MarketAdmin({ kind, onChanged }: { kind: MarketKind; onChanged: () => void }) {
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" className="market-admin-trigger market-admin-button" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <Settings2 size={17} aria-hidden="true" />管理市场
    </button>
    {open && <MarketAdminDialog kind={kind} close={() => setOpen(false)} onChanged={onChanged} />}
  </>
}

function MarketAdminDialog({ kind, close, onChanged }: { kind: MarketKind; close: () => void; onChanged: () => void }) {
  const [tab, setTab] = useState<'items' | 'sources'>('items')
  const [panel, setPanel] = useState<Panel>()
  const [status, setStatus] = useState<MarketItemStatus | ''>('')
  const [revision, setRevision] = useState(0)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const saving = useRef(false)
  const loadSources = useCallback((signal: AbortSignal) => request(sourcesPath + '?' + new URLSearchParams({ kind }),
    marketSourcesSchema, { signal }), [kind])
  const sources = useProjectRequest(loadSources, '加载市场来源失败。', revision)
  const loadItems = useCallback((cursor: string | undefined, signal: AbortSignal) => request(itemsPath + '?' + new URLSearchParams({
    kind, limit: '20', ...(cursor ? { cursor } : {}), ...(status ? { status } : {}),
  }), marketItemsSchema, { signal }), [kind, status])
  const cards = useProjectPages(loadItems, '加载市场卡片失败。', revision)
  const availableSources = sources.data?.sources ?? []
  const kindLabel = kind === 'plugin' ? '插件' : '技能'

  function openPanel(next?: Panel) {
    setError('')
    setNotice('')
    setPanel(next)
  }

  async function change(action: () => Promise<unknown>, done: string) {
    if (saving.current) return
    const session = currentSessionRevision()
    saving.current = true
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await action()
      if (session !== currentSessionRevision()) return
      setPanel(undefined)
      setRevision(value => value + 1)
      setNotice(done)
      onChanged()
    } catch (failure) {
      if (session === currentSessionRevision()) setError(errorText(failure, '保存失败，请重试。'))
    } finally {
      saving.current = false
      setBusy(false)
    }
  }

  function saveSource(input: CreateMarketSourceInput, source?: MarketSource) {
    const { sourceCode, ...fields } = input
    void change(() => source
      ? request(sourcePath(source.sourceCode), marketSourceSchema, write(fields, 'PATCH'))
      : request(sourcesPath, marketSourceSchema, write({ sourceCode, ...fields })), '已保存来源。')
  }

  function saveItem(input: CreateMarketItemInput, item?: MarketItem) {
    const { kind: itemKind, status: itemStatus, ...fields } = input
    void change(() => item
      ? request(itemPath(item.id), marketItemSchema, write(fields, 'PATCH'))
      : request(itemsPath, marketItemSchema, write({ ...fields, kind: itemKind, status: itemStatus })), '已保存卡片。')
  }

  function toggleSource(source: MarketSource) {
    const enabled = !source.enabled
    void change(() => request(sourcePath(source.sourceCode), marketSourceSchema, write({ enabled }, 'PATCH')),
      enabled ? '已启用来源。' : '已停用来源。')
  }

  function toggleItem(item: MarketItem) {
    const next = item.status === 'published' ? 'unlisted' : 'published'
    void change(() => request(itemPath(item.id), marketItemSchema, write({ status: next }, 'PATCH')),
      next === 'published' ? '已上架卡片。' : '已下架卡片。')
  }

  const heading = panel?.type === 'source' ? (panel.source ? '编辑来源' : '添加来源')
    : panel?.type === 'item' ? (panel.item ? '编辑卡片' : '新建卡片') : panel?.type === 'preview' ? '预览卡片' : `管理${kindLabel}市场`

  return <Modal title={heading} close={close} dismissible={!busy} className="market-admin-modal">
    {error && <p className="market-admin-error" role="alert">{error}</p>}
    {notice && <p className="market-admin-notice" role="status">{notice}</p>}
    {!panel && <div className="market-admin-tabs" role="group" aria-label="管理内容">
      <button type="button" className="market-admin-button" aria-pressed={tab === 'items'} disabled={busy}
        onClick={() => { openPanel(); setTab('items') }}>市场卡片</button>
      <button type="button" className="market-admin-button" aria-pressed={tab === 'sources'} disabled={busy}
        onClick={() => { openPanel(); setTab('sources') }}>来源配置</button>
    </div>}
    {!panel && tab === 'sources' && <section className="market-admin-section" aria-label="来源列表">
      <div className="market-admin-toolbar">
        <p className="market-admin-hint">每个来源对应一个 GitHub 或 GitLab 仓库。</p>
        <button type="button" className="solid-button" disabled={busy} onClick={() => openPanel({ type: 'source' })}>添加来源</button>
      </div>
      {sources.loading && <p role="status">正在加载来源…</p>}
      {sources.error && <p role="alert">{sources.error} <button type="button" className="text-button" onClick={sources.reload}>重试</button></p>}
      {sources.data && !availableSources.length && <p className="market-admin-hint">暂无来源</p>}
      {!!availableSources.length && <ul className="market-admin-list">{availableSources.map(source => <li key={source.sourceCode}>
        <div>
          <strong>{source.name}</strong> <code>{source.sourceCode}</code>
          <p>{source.gitProvider === 'github' ? 'GitHub' : 'GitLab'} · {source.enabled ? '已启用' : '已停用'}</p>
          <p>{source.repoUrl}</p>
        </div>
        <div className="market-admin-actions">
          <button type="button" className="market-admin-button" disabled={busy || sources.loading} aria-label={`编辑 ${source.name}`}
            onClick={() => openPanel({ type: 'source', source })}>编辑</button>
          <button type="button" className="market-admin-button" disabled={busy || sources.loading}
            aria-label={`${source.enabled ? '停用' : '启用'} ${source.name}`} onClick={() => toggleSource(source)}>{source.enabled ? '停用' : '启用'}</button>
        </div>
      </li>)}</ul>}
    </section>}
    {!panel && tab === 'items' && <section className="market-admin-section" aria-label="卡片列表">
      <div className="market-admin-toolbar">
        <label className="market-admin-filter">上架状态<select aria-label="上架状态" value={status} disabled={busy}
          onChange={event => setStatus(event.target.value as MarketItemStatus | '')}>
          <option value="">全部状态</option>
          {Object.entries(statusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
        <button type="button" className="solid-button" disabled={busy || sources.loading || !availableSources.length}
          onClick={() => openPanel({ type: 'item' })}>新建卡片</button>
      </div>
      {sources.error && <p role="alert">{sources.error} <button type="button" className="text-button" onClick={sources.reload}>重试</button></p>}
      {sources.data && !availableSources.length && <p className="market-admin-hint">请先在「来源配置」添加来源。</p>}
      {cards.loading && <p role="status">正在加载卡片…</p>}
      {cards.error && <p role="alert">{cards.error} <button type="button" className="text-button" onClick={cards.reload}>重试</button></p>}
      {cards.page?.items.length === 0 && <p className="market-admin-hint">暂无符合条件的卡片</p>}
      {!!cards.page?.items.length && <ul className="market-admin-list">{cards.page.items.map(item => <li key={item.id}>
        <div><strong>{item.title}</strong><p>{item.sourceName} · {statusLabels[item.status]}</p></div>
        <div className="market-admin-actions">
          <button type="button" className="market-admin-button" aria-label={`编辑 ${item.title}`} disabled={busy || cards.loading || sources.loading}
            onClick={() => openPanel({ type: 'item', item })}>编辑</button>
          <button type="button" className="market-admin-button" aria-label={`预览 ${item.title}`} disabled={busy}
            onClick={() => openPanel({ type: 'preview', item })}>预览</button>
          <button type="button" className="market-admin-button" disabled={busy || cards.loading} onClick={() => toggleItem(item)}
            aria-label={`${item.status === 'published' ? '下架' : '上架'} ${item.title}`}>
            {item.status === 'published' ? '下架' : '上架'}
          </button>
        </div>
      </li>)}</ul>}
      {cards.moreError && <p className="market-admin-error" role="alert">{cards.moreError}</p>}
      {cards.page?.nextCursor && <button type="button" className="market-admin-button" disabled={busy || cards.loading || cards.moreLoading}
        onClick={() => void cards.loadMore()}>{cards.moreLoading ? '正在加载…' : '加载更多'}</button>}
    </section>}
    {panel?.type === 'source' && <MarketSourceForm kind={kind} source={panel.source} busy={busy} close={() => openPanel()}
      save={input => saveSource(input, panel.source)} />}
    {panel?.type === 'item' && <MarketItemForm kind={kind} item={panel.item} sources={availableSources} busy={busy} close={() => openPanel()}
      save={input => saveItem(input, panel.item)} />}
    {panel?.type === 'preview' && <>
      <MarketAdminPreview item={panel.item} sourceName={panel.item.sourceName} />
      <footer className="modal-footer market-admin-actions">
        <button type="button" className="market-admin-button" autoFocus onClick={() => openPanel()}>返回列表</button>
      </footer>
    </>}
  </Modal>
}
