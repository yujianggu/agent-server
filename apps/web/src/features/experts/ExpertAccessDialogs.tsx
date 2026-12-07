import { useRef, useState } from 'react'
import type { Expert } from '@agent-server/protocol'
import { currentSessionRevision, errorText } from '../../api/client'
import { Modal } from '../../app/Modal'
import { expertApi } from './api'
import { useExpertMarketTaxonomy, useExpertRequest, type useExpertPublication } from './queries'

type ExpertDialogProps = { expert: Expert; close: () => void; changed: () => void }
type ExpertPublicationDialogProps = ExpertDialogProps & { request: ReturnType<typeof useExpertPublication> }

const publicationLabel = {
  unpublished: '未发布',
  listed: '已上架',
  unlisted: '已下架',
}

export function ExpertShareDialog({ expert, close, changed }: ExpertDialogProps) {
  const request = useExpertRequest(true, expert.id, expertApi.shares, '分享设置加载失败。')
  const { busy, error, save } = useSaveSetting(request.update, changed)
  const [query, setQuery] = useState('')
  const filter = query.trim().toLowerCase()
  const members = request.data?.filter(member => member.name.toLowerCase().includes(filter))
  const sharedMembers = members?.filter(member => member.shared) ?? []
  const availableMembers = members?.filter(member => !member.shared) ?? []

  return <Modal title="分享" close={close} dismissible={!busy}>
    <p className="expert-dialog-name">{expert.name}</p>
    {request.error && <ExpertSettingsError error={request.error} retry={request.reload} />}
    {!request.data && !request.error && <p className="expert-empty" role="status">正在加载分享设置…</p>}
    {members && <div className="expert-settings">
      <label className="expert-field">查找工作区成员
        <input type="search" value={query} placeholder="输入成员名称" onChange={event => setQuery(event.target.value)} />
      </label>
      {members.length === 0 ? <p className="expert-no-resources">
        {filter ? '未找到匹配的成员' : '暂无可分享的成员'}
      </p> : <ul className="expert-share-members">
        {[...sharedMembers, ...availableMembers].map(member => <li key={member.id}>
          <span>{member.name}</span>
          <button type="button" className="expert-button" disabled={busy}
            aria-label={member.shared ? `撤销分享给${member.name}` : `分享给${member.name}`}
            onClick={() => void save(() => expertApi.share(expert.id, member.id, !member.shared))}>
            {member.shared ? '撤销' : '分享'}
          </button>
        </li>)}
      </ul>}
    </div>}
    {error && <p className="expert-error" role="alert">{error}</p>}
    <div className="modal-footer expert-actions">
      <button className="expert-button" type="button" disabled={busy} onClick={close}>完成</button>
    </div>
  </Modal>
}

export function ExpertPublicationDialog({ expert, close, changed, request }: ExpertPublicationDialogProps) {
  const taxonomy = useExpertMarketTaxonomy()
  const { busy, error, save } = useSaveSetting(request.update, changed)
  const [draft, setDraft] = useState<{ domainId: string; categoryId: string }>()
  const publication = request.data
  const classification = publication?.classification
  const listed = publication?.state === 'listed'
  const hasListing = !!publication && publication.state !== 'unpublished'
  const needsPublication = !listed || publication?.version !== expert.version
  const domain = taxonomy.data?.find(item => item.id === (draft?.domainId ?? classification?.domain.id))
  const category = domain?.categories.find(item => item.id === (draft?.categoryId ?? classification?.category.id))
  const savedCategoryAvailable = taxonomy.data?.some(item => item.id === classification?.domain.id
    && item.categories.some(option => option.id === classification.category.id))

  return <Modal title="上架" close={close} dismissible={!busy}>
    <p className="expert-dialog-name">{expert.name}</p>
    {request.error && <ExpertSettingsError error={request.error} retry={request.reload} />}
    {taxonomy.error && <ExpertSettingsError error={taxonomy.error} retry={taxonomy.reload} />}
    {!publication && !request.error && <p className="expert-empty" role="status">正在加载上架设置…</p>}
    {publication && <div className="expert-settings">
      <p className="expert-code">{publicationLabel[publication.state]}
        {publication.version !== null && ` · 已发布 v${publication.version}`}
        {` · 当前 v${expert.version}`}
      </p>
      {!taxonomy.data && !taxonomy.error && <p className="expert-code" role="status">正在加载市场分类…</p>}
      {taxonomy.data && <>
        {classification && !savedCategoryAvailable && <p className="expert-code">
          原分类 {classification.domain.name} / {classification.category.name}，请选择新的分类。
        </p>}
        <div className="expert-market-classification">
          <label className="expert-field">所属领域
            <select required value={domain?.id ?? ''} disabled={busy || taxonomy.data.length === 0}
              onChange={event => setDraft({ domainId: event.target.value, categoryId: '' })}>
              <option value="">{taxonomy.data.length === 0 ? '暂无可选领域' : '请选择领域'}</option>
              {taxonomy.data.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
          <label className="expert-field">业务分类
            <select required value={category?.id ?? ''} disabled={busy || !domain?.categories.length}
              onChange={event => { if (domain) setDraft({ domainId: domain.id, categoryId: event.target.value }) }}>
              <option value="">{!domain ? '请先选择领域' : domain.categories.length ? '请选择业务分类' : '暂无可选业务分类'}</option>
              {domain?.categories.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
        </div>
      </>}
      {!expert.enabled && <p className="expert-code">停用期间暂停发布、安装和更新。</p>}
      <div className="expert-actions">
        {hasListing && <button type="button" className="expert-button"
          disabled={busy || !category || classification?.category.id === category.id}
          onClick={() => { if (category) void save(() => expertApi.savePublicationClassification(expert.id, category.id)) }}>
          {classification ? '保存分类' : '补齐分类'}
        </button>}
        {needsPublication && <button type="button" className="expert-button solid-button"
          disabled={busy || !expert.enabled || !category} onClick={() => {
            if (category) void save(() => expertApi.publish(expert.id, { listed: true, version: expert.version, categoryId: category.id }))
          }}>
          {listed ? `发布 v${expert.version}` : `上架 v${expert.version}`}
        </button>}
      </div>
    </div>}
    {error && <p className="expert-error" role="alert">{error}</p>}
    <div className="modal-footer expert-actions">
      <button className="expert-button" type="button" disabled={busy} onClick={close}>完成</button>
    </div>
  </Modal>
}

function ExpertSettingsError({ error, retry }: { error: string; retry: () => void }) {
  return <div className="expert-empty"><p role="alert">{error}</p>
    <button className="text-button" type="button" onClick={retry}>重新加载</button>
  </div>
}

export function ExpertDelistDialog({ expert, close, changed, request }: ExpertPublicationDialogProps) {
  const { busy, error, save } = useSaveSetting(request.update, () => {
    changed()
    close()
  }, '下架失败，请重试。')

  return <Modal title="下架" close={close} dismissible={!busy}>
    <p className="expert-delete-description">下架「{expert.name}」后，专家会从市场移除，已安装的成员仍可继续使用。</p>
    {error && <p className="expert-error" role="alert">{error}</p>}
    <div className="modal-footer expert-actions">
      <button type="button" className="expert-button" disabled={busy} onClick={close}>取消</button>
      <button type="button" className="expert-button expert-delete-confirm" disabled={busy}
        onClick={() => void save(() => expertApi.publish(expert.id, { listed: false }))}>
        {busy ? '正在下架…' : '确认下架'}
      </button>
    </div>
  </Modal>
}

function useSaveSetting<T>(update: (apply: (previous: T) => T) => void, changed: () => void, fallback = '操作失败，请重试。') {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const inFlight = useRef(false)

  async function save(action: () => Promise<T>) {
    if (inFlight.current) return
    const revision = currentSessionRevision()
    inFlight.current = true
    setBusy(true)
    setError('')
    try {
      const updated = await action()
      if (revision !== currentSessionRevision()) return
      update(() => updated)
      changed()
    } catch (failure) {
      if (revision === currentSessionRevision()) setError(errorText(failure, fallback))
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  return { busy, error, save }
}
