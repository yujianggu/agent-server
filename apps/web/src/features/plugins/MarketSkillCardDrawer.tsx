import { useCallback, useLayoutEffect } from 'react'
import type { CreateMarketItemInput, MarketItem, MarketKind, RepositoryMarketSource } from '@agent-server/protocol'
import { useProjectRequest } from '../projects/queries'
import { ManagedPackageSources } from './ManagedMarketSkill'
import { decodeManagedSkillSources } from './managed-skill-sources'
import { syncApi } from './market-sync-api'
import { Modal } from '../../app/Modal'
import { MarketSkillProfile } from './MarketSkillProfile'
import { MarketItemForm } from './MarketAdminForms'
import { syncTime } from './market-sync-format'
import './MarketSkillCardDrawer.css'

type DrawerProps = {
  kind?: MarketKind
  item?: MarketItem
  sources: RepositoryMarketSource[]
  readOnly?: boolean
  busy: boolean
  close: () => void
  save: (input: CreateMarketItemInput) => void
  error?: string
}

const referenceNames = { branch: '分支', tag: '标签', commit: '提交' }

function PackageFiles({ item, version }: { item: MarketItem; version: number }) {
  const load = useCallback(async (signal: AbortSignal) => {
    const snapshot = await syncApi.preview(item.sourceCode, item.id, version, signal)
    return decodeManagedSkillSources(item.title, snapshot)
  }, [item, version])
  const noun = item.kind === 'plugin' ? '插件' : '技能'
  const sources = useProjectRequest(load, `读取${noun}源文件失败，请刷新列表后重试。`)
  return <ManagedPackageSources sources={sources} kind={item.kind} label={`正在读取${noun}源文件…`} />
}

function CardDetails({ item, close }: { item?: MarketItem; close: () => void }) {
  return <div className="market-admin-form">
    {item ? <div className="skill-card-details">
      <MarketSkillProfile item={item} readOnly />
      <dl className="market-admin-source-details">
        <div className="market-admin-wide"><dt>简介</dt><dd>{item.summary}</dd></div>
        <div><dt>分类</dt><dd>{item.category ?? '—'}</dd></div>
        <div><dt>标签</dt><dd className="skill-card-tags">{item.tags.length
          ? item.tags.map((tag, index) => <span key={index}>{tag}</span>) : '—'}</dd></div>
      </dl>
      <h3 className="skill-card-section">仓库信息</h3>
      <dl className="market-admin-source-details">
        <div><dt>来源</dt><dd>{item.sourceName}</dd></div>
        <div><dt>来源编码</dt><dd>{item.sourceCode}</dd></div>
        <div><dt>仓库内路径</dt><dd>{item.repoPath || '仓库根目录'}</dd></div>
        <div><dt>路径类型</dt><dd>{item.repoPathType === 'directory' ? '目录' : '文件'}</dd></div>
        <div><dt>Git 引用类型</dt><dd>{item.repoRefType ? referenceNames[item.repoRefType] : '来源分支'}</dd></div>
        <div><dt>Git 引用</dt><dd>{item.repoRef ?? '—'}</dd></div>
      </dl>
      <h3 className="skill-card-section">市场信息</h3>
      <dl className="market-admin-source-details">
        <div><dt>管理方式</dt><dd>{item.syncManaged ? '同步管理' : '手工维护'}</dd></div>
        <div><dt>内部版本</dt><dd>{item.version ? 'v' + item.version : '—'}</dd></div>
        <div><dt>上架时间</dt><dd>{syncTime(item.publishedAt)}</dd></div>
        <div><dt>安装数量</dt><dd>{item.installationCount ?? '—'}</dd></div>
      </dl>
      {item.syncManaged && item.version && <PackageFiles item={item} version={item.version} />}
    </div> : <p className="market-admin-error" role="alert">无法读取卡片详情，请刷新列表后重试。</p>}
    <footer className="modal-footer market-admin-actions">
      <button type="button" className="market-admin-button" onClick={close}>关闭</button>
    </footer>
  </div>
}

export function MarketSkillCardDrawer({ item, kind = item?.kind ?? 'skill', sources, readOnly, busy, close, save, error }: DrawerProps) {
  useLayoutEffect(() => {
    const opener = document.activeElement
    return () => {
      requestAnimationFrame(() => {
        if (opener instanceof HTMLElement && opener.isConnected && document.activeElement === document.body) {
          opener.focus({ preventScroll: true })
        }
      })
    }
  }, [])

  return <Modal title={readOnly ? '卡片详情' : item ? '修改卡片' : '新建卡片'} close={close} dismissible={!busy}
    className="admin-drawer market-source-drawer market-skill-card-drawer">
    {readOnly ? <CardDetails item={item} close={close} /> :
      <MarketItemForm kind={kind} drawer item={item} sources={sources} busy={busy} close={close} save={save} submitError={error} />}
  </Modal>
}
