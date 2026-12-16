import { useRef, useState } from 'react'
import { TriangleAlert } from 'lucide-react'
import type { MarketSource } from '@agent-server/protocol'
import { currentSessionRevision } from '../../api/client'
import { Modal } from '../../app/Modal'
import { scanPath } from './AdminMarketSourceForm'
import { deleteMarketSources } from './market-source-delete'

function protection(source: MarketSource) {
  switch (source.deletionBlocker) {
    case 'sync': return '同步任务正在排队或执行，请等同步完成后重新检查。'
    case 'history': return '该来源已保存本地版本，即使清空卡片也无法删除。要隐藏来源，请将其停用。'
    case 'managed': return '官方仓库仍关联托管作品、安装记录或待处理任务，请先核对这些引用。'
    case 'cards': return '已关联' + (source.skillCount ? ` ${source.skillCount} 张` : '') + '市场卡片。仅下架卡片无法解除关联。'
  }
}

function SourceSummary({ source, marketName, error }: { source: MarketSource; marketName?: string; error?: string }) {
  const reason = protection(source)
  const official = source.sourceType === 'official'
  const root = !official && scanPath(source.repoUrl, source.defaultBranch,
    source.kind === 'plugin' ? source.pluginsRoot : source.skillsRoot, source.gitProvider)
  return <li>
    <div className="source-delete-heading">
      <strong>{source.name}</strong><code>{source.sourceCode}</code>
      <span className={reason ? 'source-delete-protected' : 'source-delete-target'}>
        {reason ? '保留' : error ? '未完成' : '待删除'}
      </span>
    </div>
    <p>{marketName ?? (source.kind === 'plugin' ? '插件市场' : '技能市场')} · {official ? '官方来源' : '仓库来源'} · {source.enabled ? '已启用' : '已停用'}
      {source.skillCount !== undefined && <> · 卡片 {source.skillCount} 张{source.publishedCount !== undefined && `（已上架 ${source.publishedCount} 张）`}</>}
    </p>
    <p>仓库　{source.repoUrl || '未配置'}</p>
    <p>默认分支　{source.defaultBranch || '未指定'}{root && <>　·　扫描目录　{root}</>}</p>
    {reason && <p className="source-delete-reason">{reason}</p>}
    {error && <p className="market-admin-error" role="alert">{error}</p>}
  </li>
}

function DeletionImpact({ candidates }: { candidates: MarketSource[] }) {
  const official = candidates.some(source => source.sourceType === 'official')
  const repository = candidates.some(source => source.sourceType === 'repository')
  return <div className="source-delete-impact">
    <TriangleAlert size={17} aria-hidden="true" />
    <div>
      <strong>删除来源配置后无法撤销。</strong>
      {repository && <p>清除仓库来源的排除名单，保留同步记录。</p>}
      {official && <p>清除官方来源在平台保存的 Git 凭据，重新接入时需再次配置。</p>}
      <p>不会删除远端仓库或文件。{candidates.some(item => item.enabled) && '如需暂时隐藏，请停用来源。'}</p>
    </div>
  </div>
}

export function MarketSourceDelete({ targets, marketNames, close, complete }: {
  targets: MarketSource[]
  marketNames: ReadonlyMap<string, string>
  close: () => void
  complete: (remaining: string[] | null) => void
}) {
  const cancel = useRef<HTMLButtonElement>(null)
  const [session] = useState(currentSessionRevision)
  const [busy, setBusy] = useState(false)
  const [failures, setFailures] = useState<Map<string, string>>()
  const candidates = targets.filter(source => !source.deletionBlocker)
  const protectedCount = targets.length - candidates.length
  const canDelete = !failures && candidates.length > 0
  const remaining = (errors: Map<string, string>) =>
    targets.filter(source => source.deletionBlocker || errors.has(source.sourceCode))

  async function remove() {
    if (busy || !canDelete) return
    setBusy(true)
    const result = await deleteMarketSources(candidates.map(source => source.sourceCode), session)
    setBusy(false)
    if (!result) return complete(null)
    setFailures(result)
    complete(remaining(result).map(source => source.sourceCode))
  }

  function summary() {
    if (failures) {
      const result = [`已删除 ${candidates.length - failures.size} 个来源`]
      if (protectedCount) result.push(`保留 ${protectedCount} 个`)
      if (failures.size) result.push(`未完成 ${failures.size} 个`)
      return result.join('，') + '。'
    }
    if (!canDelete) return '所选来源均无法删除。请查看下方原因。'
    if (targets.length === 1) return `确认删除「${targets[0]!.name}」的来源配置？`
    if (!protectedCount) return `待删除 ${candidates.length} 个来源，请核对下方清单。`
    return `已选 ${targets.length} 个来源，待删除 ${candidates.length} 个，保留 ${protectedCount} 个。`
  }

  return <Modal title="删除市场来源" className="market-admin-modal market-source-delete" close={close} dismissible={!busy} initialFocus={cancel}>
    <p className="source-delete-summary" role="status">{summary()}</p>
    {canDelete && <DeletionImpact candidates={candidates} />}
    <ul className="market-source-delete-list" aria-label="来源清单">
      {(failures ? remaining(failures) : targets).map(source => <SourceSummary key={source.sourceCode} source={source}
        marketName={marketNames.get(source.kind)} error={failures?.get(source.sourceCode)} />)}
    </ul>
    <footer className="modal-footer market-admin-actions">
      <button type="button" className="market-admin-button" ref={cancel} disabled={busy} onClick={close}>
        {canDelete ? '取消' : '关闭'}
      </button>
      {canDelete && <button type="button" className="solid-button market-source-confirm-delete" disabled={busy}
        onClick={remove}>{busy ? '正在删除…' : `确认删除 ${candidates.length} 个来源`}</button>}
    </footer>
  </Modal>
}
