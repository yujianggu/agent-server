import { useCallback, useRef, useState, type ReactNode } from 'react'
import { Settings2 } from 'lucide-react'
import {
  marketItemIdResponseSchema, marketItemSchema, marketItemsSchema, marketSourceSchema, marketSourcesSchema,
  type CreateMarketItemInput, type CreateMarketSourceInput, type MarketItem, type MarketItemStatus, type MarketKind, type RepositoryMarketSource,
} from '@agent-server/protocol'
import { currentSessionRevision, errorText, request, write } from '../../api/client'
import { Modal } from '../../app/Modal'
import { useProjectPages, useProjectRequest } from '../projects/queries'
import { MarketAdminCards } from './MarketAdminCards'
import { marketStatusLabels } from './MarketAdminDirectory'
import { MarketSkillCardDrawer } from './MarketSkillCardDrawer'
import { MarketAdminPreview, MarketItemForm, MarketSourceForm } from './MarketAdminForms'
import { MarketAdminSources } from './MarketAdminSources'
import './market-admin.css'

type Panel = { type: 'source'; source?: RepositoryMarketSource } | { type: 'item'; item?: MarketItem }
  | { type: 'preview' | 'delete' | 'detail'; item: MarketItem }
type MarketSection = 'items' | 'sources'
type Presentation = { mode: 'dialog'; close: () => void } | { mode: 'workspace'; header: ReactNode }

export function MarketAdmin({ kind, onChanged }: { kind: MarketKind; onChanged: () => void }) {
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" className="market-admin-trigger market-admin-button" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <Settings2 size={17} aria-hidden="true" />管理市场
    </button>
    {open && <MarketAdminContent kind={kind} presentation={{ mode: 'dialog', close: () => setOpen(false) }} onChanged={onChanged} />}
  </>
}

export function MarketAdminWorkspace({ section, header, kind }: { section: MarketSection; header: ReactNode; kind: MarketKind }) {
  if (section === 'sources') return <MarketAdminSources header={header} />
  return <MarketAdminContent kind={kind} presentation={{ mode: 'workspace', header }} />
}

function MarketAdminContent({ kind, presentation, onChanged }: {
  kind: MarketKind; presentation: Presentation; onChanged?: () => void
}) {
  const [dialogTab, setTab] = useState<MarketSection>('items')
  const [panel, setPanel] = useState<Panel>()
  const [status, setStatus] = useState<MarketItemStatus | ''>('')
  const [revision, setRevision] = useState(0)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const saving = useRef(false)
  const cancelDelete = useRef<HTMLButtonElement>(null)
  const root = presentation.mode === 'workspace' ? '/admin/' + kind + 's' : '/market/admin'
  const skillList = presentation.mode === 'workspace' && kind === 'skill'
  const sourcesPath = root + '/sources'
  const itemsPath = root + '/items'
  const section = presentation.mode === 'workspace' ? 'items' : dialogTab
  const loadSources = useCallback((signal: AbortSignal) => request(sourcesPath + '?' + new URLSearchParams({ kind }),
    marketSourcesSchema, { signal }), [kind, sourcesPath])
  const sources = useProjectRequest(loadSources, '加载市场来源失败。', revision)
  const loadItems = useCallback((cursor: string | undefined, signal: AbortSignal) => request(itemsPath + '?' + new URLSearchParams({
    kind, limit: '20', ...(cursor ? { cursor } : {}), ...(status ? { status } : {}),
  }), marketItemsSchema, { signal }), [itemsPath, kind, status])
  const cards = useProjectPages(loadItems, '加载市场卡片失败。', revision, presentation.mode === 'dialog')
  const availableSources = sources.data?.sources ?? []
  const repositorySources = availableSources.filter(source => source.sourceType === 'repository')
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
      onChanged?.()
    } catch (failure) {
      if (session === currentSessionRevision()) setError(errorText(failure, '保存失败，请重试。'))
    } finally {
      saving.current = false
      setBusy(false)
    }
  }

  const sourcePath = (sourceCode: string) => sourcesPath + '/' + encodeURIComponent(sourceCode)
  const itemPath = (id: string) => itemsPath + '/' + encodeURIComponent(id)

  function saveSource(input: CreateMarketSourceInput, source?: RepositoryMarketSource) {
    const { sourceCode, ...fields } = input
    void change(() => source
      ? request(sourcePath(source.sourceCode), marketSourceSchema, write(fields, 'PATCH'))
      : request(sourcesPath, marketSourceSchema, write(input)), '已保存来源。')
  }

  function saveItem(input: CreateMarketItemInput, item?: MarketItem) {
    const { kind: itemKind, status: itemStatus, ...fields } = input
    const { sourceCode, repoPath, repoPathType, repoRefType, repoRef, ...display } = fields
    void change(() => item
      ? request(itemPath(item.id), marketItemSchema, write(item.syncManaged ? display : fields, 'PATCH'))
      : request(itemsPath, marketItemSchema, write({ ...fields, kind: itemKind, status: itemStatus })), '已保存卡片。')
  }

  function toggleSource(source: RepositoryMarketSource) {
    const enabled = !source.enabled
    void change(() => request(sourcePath(source.sourceCode), marketSourceSchema, write({ enabled }, 'PATCH')),
      enabled ? '已启用来源。' : '已停用来源。')
  }

  function toggleItem(item: MarketItem) {
    const next = item.status === 'published' ? 'unlisted' : 'published'
    void change(() => request(itemPath(item.id), marketItemSchema, write({ status: next }, 'PATCH')),
      next === 'published' ? '已上架卡片。' : '已下架卡片。')
  }

  function deleteItem({ id, sourceCode, skillCode, pluginCode, title, status, repoPath, repoPathType, repoRefType, repoRef }: MarketItem) {
    const code = kind === 'plugin' ? { pluginCode: pluginCode ?? null } : { skillCode }
    const expected = { sourceCode, ...code, title, status, repoPath, repoPathType, repoRefType, repoRef }
    void change(() => request(itemPath(id), marketItemIdResponseSchema, write(expected, 'DELETE')), '已删除市场卡片。')
  }

  function sourceActions(source: RepositoryMarketSource) {
    const statusAction = source.enabled ? '停用' : '启用'
    return <div className="market-admin-actions">
      <button type="button" className="market-admin-button" disabled={busy || sources.loading} aria-label={`编辑 ${source.name}`}
        onClick={() => openPanel({ type: 'source', source })}>编辑</button>
      <button type="button" className="market-admin-button" disabled={busy || sources.loading}
        aria-label={`${statusAction} ${source.name}`} onClick={() => toggleSource(source)}>{statusAction}</button>
    </div>
  }

  function itemActions(item: MarketItem, loading: boolean, systemAction?: ReactNode) {
    const editLabel = skillList ? '修改' : '编辑'
    const publicationAction = item.status === 'published' ? '下架' : '上架'
    return <div className="market-admin-actions">
      <button type="button" className="market-admin-button" aria-label={editLabel + ' ' + item.title} disabled={busy || loading || sources.loading}
        onClick={() => openPanel({ type: 'item', item })}>{editLabel}</button>
      {systemAction}
      {!skillList && <button type="button" className="market-admin-button" aria-label={`预览 ${item.title}`} disabled={busy || loading}
        onClick={() => openPanel({ type: 'preview', item })}>预览</button>}
      {(!skillList || item.status !== 'published') && <button type="button" className="market-admin-button"
        disabled={busy || loading} onClick={() => toggleItem(item)}
        aria-label={`${publicationAction} ${item.title}`}>{publicationAction}</button>}
      {presentation.mode === 'workspace' && kind === 'plugin' && item.status !== 'published' &&
        <button type="button" className="market-admin-button market-admin-delete" disabled={busy || loading}
          aria-label={`删除 ${item.title}`} onClick={() => openPanel({ type: 'delete', item })}>删除</button>}
    </div>
  }

  const heading = panel?.type === 'source' ? (panel.source ? '编辑仓库来源' : '添加仓库来源')
    : panel?.type === 'delete' ? '删除市场卡片'
    : panel?.type === 'item' ? (panel.item ? '编辑卡片' : '新建卡片') : panel?.type === 'preview' ? '预览卡片' : `管理${kindLabel}市场`

  const actionError = error && <p className="market-admin-error" role="alert">{error}</p>
  const actionNotice = notice && <p className="market-admin-notice" role="status">{notice}</p>
  const canCreateItem = !busy && !sources.loading && repositorySources.length > 0
  const itemSourceStatus = <>
    {sources.error && <p role="alert">{sources.error} <button type="button" className="text-button" onClick={sources.reload}>重试</button></p>}
    {sources.data && !repositorySources.length && <p className="market-admin-hint">新建仓库卡片前，请先在「{presentation.mode === 'workspace' ? '市场来源配置' : '来源配置'}」中添加仓库来源。</p>}
  </>
  const directory = <>
    {presentation.mode === 'dialog' && <div className="market-admin-tabs" role="group" aria-label="管理内容">
      <button type="button" className="market-admin-button" aria-pressed={section === 'items'} disabled={busy}
        onClick={() => { openPanel(); setTab('items') }}>市场卡片</button>
      <button type="button" className="market-admin-button" aria-pressed={section === 'sources'} disabled={busy}
        onClick={() => { openPanel(); setTab('sources') }}>来源配置</button>
    </div>}
    {section === 'sources' && presentation.mode === 'dialog' && <section className="market-admin-section" aria-label="来源列表">
      <div className="market-admin-toolbar">
        <p className="market-admin-hint">官方来源由平台管理员维护，可在这里添加 GitHub 或 GitLab 仓库来源。</p>
        <button type="button" className="solid-button" disabled={busy} onClick={() => openPanel({ type: 'source' })}>添加仓库来源</button>
      </div>
      {sources.loading && <p role="status">正在加载来源…</p>}
      {sources.error && <p role="alert">{sources.error} <button type="button" className="text-button" onClick={sources.reload}>重试</button></p>}
      {sources.data && !availableSources.length && <p className="market-admin-hint">暂无来源</p>}
      {!!availableSources.length && <ul className="market-admin-list">{availableSources.map(source => <li key={source.sourceCode}>
        <div>
          <strong>{source.name}</strong> <code>{source.sourceCode}</code>
          {source.sourceType === 'official' ? <p>官方来源 · 只读</p> : <>
            <p>公开仓库，仅读取 · {source.gitProvider === 'github' ? 'GitHub' : 'GitLab'} · {source.enabled ? '已启用' : '已停用，市场不可见'}</p>
            <p>{source.repoUrl}</p>
          </>}
        </div>
        {source.sourceType === 'repository' && sourceActions(source)}
      </li>)}</ul>}
    </section>}
    {section === 'items' && presentation.mode === 'workspace' && <MarketAdminCards kind={kind} revision={revision} sources={repositorySources}
      sourceStatus={itemSourceStatus} busy={busy} canCreate={canCreateItem} create={() => openPanel({ type: 'item' })}
      inspect={item => openPanel({ type: skillList ? 'detail' : 'preview', item })} renderActions={itemActions}
      onBatchNotice={message => { setError(''); setNotice(message) }} />}
    {section === 'items' && presentation.mode === 'dialog' && <section className="market-admin-section" aria-label="卡片列表">
      <div className="market-admin-toolbar">
        <label className="market-admin-filter">上架状态<select aria-label="上架状态" value={status} disabled={busy}
          onChange={event => setStatus(event.target.value as MarketItemStatus | '')}>
          <option value="">全部状态</option>
          {Object.entries(marketStatusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
        <button type="button" className="solid-button" disabled={!canCreateItem}
          onClick={() => openPanel({ type: 'item' })}>新建卡片</button>
      </div>
      {itemSourceStatus}
      {cards.loading && <p role="status">正在加载卡片…</p>}
      {cards.error && <p role="alert">{cards.error} <button type="button" className="text-button" onClick={cards.reload}>重试</button></p>}
      {cards.page?.items.length === 0 && <p className="market-admin-hint">暂无符合条件的卡片</p>}
      {!!cards.page?.items.length && <ul className="market-admin-list">{cards.page.items.map(item => <li key={item.id}>
        <div>
          <strong>{item.title}</strong>
          <p>{item.sourceName} · {marketStatusLabels[item.status]}</p>
          {(item.pluginCode || item.skillCode) && <p>代号 <code>{item.pluginCode || item.skillCode}</code>{item.version && <> · v{item.version}</>}</p>}
        </div>
        {itemActions(item, cards.loading)}
      </li>)}</ul>}
      {cards.moreError && <p className="market-admin-error" role="alert">{cards.moreError}</p>}
      {cards.page?.nextCursor && <button type="button" className="market-admin-button" disabled={busy || cards.loading || cards.moreLoading}
        onClick={() => void cards.loadMore()}>{cards.moreLoading ? '正在加载…' : '加载更多'}</button>}
    </section>}
  </>
  const editor = <>
    {panel?.type === 'delete' && <>
      <div className="market-admin-delete-confirmation">
        <p>确认永久删除「{panel.item.title}」？</p>
        <p>来源 {panel.item.sourceName}（<code>{panel.item.sourceCode}</code>） · {kindLabel}代号 <code>{panel.item.pluginCode || panel.item.skillCode || '—'}</code></p>
        <p>仓库路径 <code>{panel.item.repoPath || '/'}</code>{panel.item.repoRef && <> · <code>{panel.item.repoRef}</code></>}</p>
        {panel.item.syncManaged ? <p>删除后，该{kindLabel}代号将加入此来源的排除名单。若要再次同步，请先在市场来源配置中解除排除。</p>
          : (panel.item.pluginCode || panel.item.skillCode) && <p>删除后将释放该来源下的{kindLabel}代号。</p>}
        <p>删除无法撤销。此操作不会删除上游仓库中的文件。</p>
      </div>
      <footer className="modal-footer market-admin-actions">
        <button type="button" className="market-admin-button" ref={cancelDelete} disabled={busy} onClick={() => openPanel()}>取消</button>
        <button type="button" className="solid-button dictionary-danger-button" disabled={busy}
          onClick={() => deleteItem(panel.item)}>{busy ? '正在删除…' : '确认删除'}</button>
      </footer>
    </>}
    {panel?.type === 'source' && <MarketSourceForm kind={panel.source?.kind ?? kind} source={panel.source} busy={busy}
      close={() => openPanel()}
      save={input => saveSource(input, panel.source)} />}
    {panel?.type === 'item' && <MarketItemForm kind={kind} item={panel.item} sources={repositorySources} busy={busy} close={() => openPanel()}
      save={input => saveItem(input, panel.item)} />}
    {panel?.type === 'preview' && <>
      <MarketAdminPreview item={panel.item} sourceName={panel.item.sourceName} />
      <footer className="modal-footer market-admin-actions">
        <button type="button" className="market-admin-button" autoFocus onClick={() => openPanel()}>返回列表</button>
      </footer>
    </>}
  </>
  if (presentation.mode === 'dialog') return <Modal title={heading} close={presentation.close} dismissible={!busy} className="market-admin-modal">
    {actionError}
    {actionNotice}
    {panel ? editor : directory}
  </Modal>
  return <section className="admin-market-workspace admin-market-table-workspace">
    {presentation.header}
    {!panel && actionError}
    {actionNotice}
    {directory}
    {skillList && (panel?.type === 'item' || panel?.type === 'detail')
      ? <MarketSkillCardDrawer item={panel.item} sources={repositorySources} busy={busy} readOnly={panel.type === 'detail'}
          error={error} close={() => openPanel()} save={input => saveItem(input, panel.item)} />
      : panel && <Modal title={heading} close={() => openPanel()} dismissible={!busy} className="market-admin-modal"
      initialFocus={panel.type === 'delete' ? cancelDelete : undefined}>
      {actionError}
      {editor}
    </Modal>}
  </section>
}
