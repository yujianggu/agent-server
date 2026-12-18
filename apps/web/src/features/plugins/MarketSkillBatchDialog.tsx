import { useRef, useState } from 'react'
import { TriangleAlert } from 'lucide-react'
import type { MarketItem } from '@agent-server/protocol'
import { currentSessionRevision } from '../../api/client'
import { Modal } from '../../app/Modal'
import { packageLabel } from '../admin/system-skills'
import { marketStatusLabels } from './MarketAdminDirectory'
import { canUnlistCard, deleteMarketCards, cardDeletionReason, unlistMarketCards } from './market-skill-batch'

export type CardBatchAction = 'delete' | 'unlist'
const labels = { delete: '删除', unlist: '下架' }

function skipReason(action: CardBatchAction, item: MarketItem) {
  if (action === 'delete') return cardDeletionReason(item)
  if (!canUnlistCard(item)) return '仅已上架的' + packageLabel[item.kind] + '需要下架。'
}

const refNames = { branch: '分支', tag: '标签', commit: '提交' }

function CardSummary({ action, item, failure }: { action: CardBatchAction; item: MarketItem; failure?: string }) {
  const reason = skipReason(action, item)
  const skipped = action === 'unlist' ? '跳过' : '保留'
  return <li>
    <div className="source-delete-heading">
      <strong>{item.title}</strong><code>{item.pluginCode ?? item.skillCode ?? '—'}</code>
      <span className={reason ? 'source-delete-protected' : 'source-delete-target'}>
        {reason ? skipped : failure ? '未完成' : '待' + labels[action]}
      </span>
    </div>
    <p>{item.sourceName}（{item.sourceCode}） · {marketStatusLabels[item.status]} · {item.syncManaged ? '同步管理' : '手工维护'}
      {item.version && ' · v' + item.version} · 安装 {item.installationCount ?? '—'}</p>
    <p>{item.repoPathType === 'file' ? '文件' : '目录'}　<code>{item.repoPath || '/'}</code> · {item.repoRefType
      ? refNames[item.repoRefType] + ' ' + item.repoRef : '来源分支'}</p>
    {reason && <p className="source-delete-reason">{reason}</p>}
    {failure && <p className="market-admin-error" role="alert">{failure}</p>}
  </li>
}

function ActionImpact({ action, candidates, noun }: { action: CardBatchAction; candidates: MarketItem[]; noun: string }) {
  if (action === 'unlist') return <div className="source-delete-impact">
    <TriangleAlert size={17} aria-hidden="true" />
    <p>下架后，{noun}将从市场隐藏，已安装的版本仍可使用。需要恢复时，可在列表中重新上架。</p>
  </div>
  return <div className="source-delete-impact">
    <TriangleAlert size={17} aria-hidden="true" />
    <div>
      <strong>删除无法撤销。不会删除上游仓库中的文件，保留本地 Git 历史。</strong>
      {candidates.some(item => !item.syncManaged && (item.pluginCode || item.skillCode)) && <p>手工维护的卡片删除后将释放该来源下的{noun}代号。</p>}
      {candidates.some(item => item.syncManaged) && <p>同步管理的{noun}代号将加入来源排除名单，下一次成功同步会清理内部目录。若要重新导入，请先在市场来源配置中解除排除。</p>}
    </div>
  </div>
}

export function MarketSkillBatchDialog({ action, targets, close, complete }: {
  action: CardBatchAction; targets: MarketItem[]; close: () => void
  complete: (result: { checked: string[]; notice?: string } | null) => void
}) {
  const cancel = useRef<HTMLButtonElement>(null)
  const [session] = useState(currentSessionRevision)
  const [busy, setBusy] = useState(false)
  const [failures, setFailures] = useState<Map<string, string>>()
  const candidates = targets.filter(item => !skipReason(action, item))
  const skipped = targets.length - candidates.length
  const noun = packageLabel[targets[0]!.kind]
  const label = labels[action]
  const skipLabel = action === 'unlist' ? '跳过' : '保留'
  const canSubmit = !failures && candidates.length > 0
  const remaining = (errors: Map<string, string>) => targets.filter(item => skipReason(action, item) || errors.has(item.id))

  async function submit() {
    if (busy || !canSubmit) return
    setBusy(true)
    const result = await (action === 'unlist' ? unlistMarketCards : deleteMarketCards)(candidates, session)
    setBusy(false)
    if (!result) return complete(null)
    setFailures(result)
    const checked = (action === 'unlist' ? targets : remaining(result)).map(item => item.id)
    if (result.size || (action === 'delete' && skipped)) return complete({ checked })
    const suffix = skipped ? `已跳过 ${skipped} 张未上架的卡片。` : ''
    complete({ checked, notice: `已${label} ${candidates.length} 张${noun}卡片。${suffix}` })
  }

  return <Modal title={label + noun + '卡片'} className="market-admin-modal market-source-delete" close={close} dismissible={!busy} initialFocus={cancel}>
    <p className="source-delete-summary" role="status">{failures
      ? `已${label} ${candidates.length - failures.size} 张${noun}卡片，${skipLabel} ${skipped} 张，未完成 ${failures.size} 张。`
      : `已选 ${targets.length} 张${noun}卡片，待${label} ${candidates.length} 张，${skipLabel} ${skipped} 张。`}</p>
    {canSubmit && <ActionImpact noun={noun} action={action} candidates={candidates} />}
    <ul className="market-source-delete-list" aria-label={noun + '卡片清单'}>
      {(failures ? remaining(failures) : targets).map(item =>
        <CardSummary key={item.id} action={action} item={item} failure={failures?.get(item.id)} />)}
    </ul>
    <footer className="modal-footer market-admin-actions">
      <button type="button" className="market-admin-button" ref={cancel} disabled={busy} onClick={close}>{canSubmit ? '取消' : '关闭'}</button>
      {canSubmit && <button type="button" className={action === 'delete' ? 'solid-button market-source-confirm-delete' : 'solid-button'}
        disabled={busy} onClick={submit}>{busy ? `正在${label}…` : `确认${label} ${candidates.length} 张${noun}卡片`}</button>}
    </footer>
  </Modal>
}
