import { useLayoutEffect } from 'react'
import type { CreateMarketItemInput, MarketItem, RepositoryMarketSource } from '@agent-server/protocol'
import { Modal } from '../../app/Modal'
import { MarketSkillProfile } from './MarketSkillProfile'
import { MarketItemForm } from './MarketAdminForms'
import { syncTime } from './market-sync-format'
import './MarketSkillCardDrawer.css'

type DrawerProps = {
  item?: MarketItem
  sources: RepositoryMarketSource[]
  readOnly?: boolean
  busy: boolean
  close: () => void
  save: (input: CreateMarketItemInput) => void
  error?: string
}

const referenceNames = { branch: '分支', tag: '标签', commit: '提交' }

function SkillCardDetails({ item, close }: { item?: MarketItem; close: () => void }) {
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
    </div> : <p className="market-admin-error" role="alert">无法读取卡片详情，请刷新列表后重试。</p>}
    <footer className="modal-footer market-admin-actions">
      <button type="button" className="market-admin-button" onClick={close}>关闭</button>
    </footer>
  </div>
}

export function MarketSkillCardDrawer({ item, sources, readOnly, busy, close, save, error }: DrawerProps) {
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
    {readOnly ? <SkillCardDetails item={item} close={close} /> :
      <MarketItemForm kind="skill" skillDrawer item={item} sources={sources} busy={busy} close={close} save={save} submitError={error} />}
  </Modal>
}
