import { useRef, useState } from 'react'
import type { MarketSource } from '@agent-server/protocol'
import { currentSessionRevision } from '../../api/client'
import { Modal } from '../../app/Modal'
import { deleteMarketSources } from './market-source-delete'

export function MarketSourceDelete({ targets, close, complete }: {
  targets: MarketSource[]
  close: () => void
  complete: (failed: string[] | null) => void
}) {
  const cancel = useRef<HTMLButtonElement>(null)
  const [session] = useState(currentSessionRevision)
  const [busy, setBusy] = useState(false)
  const [failures, setFailures] = useState<Map<string, string>>()

  async function remove() {
    if (busy || failures) return
    setBusy(true)
    const result = await deleteMarketSources(targets.map(source => source.sourceCode), session)
    setBusy(false)
    if (!result) return complete(null)
    setFailures(result)
    complete([...result.keys()])
  }

  return <Modal title="删除市场来源" className="market-admin-modal" close={close} dismissible={!busy} initialFocus={cancel}>
    {failures
      ? <p>已删除 {targets.length - failures.size} 个来源，以下 {failures.size} 个来源未能确认删除。</p>
      : <p>确认删除以下 {targets.length} 个市场来源？删除后无法撤销，仍在使用的来源会保留。</p>}
    <ul className="market-source-delete-list" role={failures ? 'alert' : undefined}>
      {targets.filter(source => !failures || failures.has(source.sourceCode)).map(source =>
        <li key={source.sourceCode}>
          <code>{source.sourceCode}</code>　{source.name}
          {failures && <div className="market-admin-error">{failures.get(source.sourceCode)}</div>}
        </li>)}
    </ul>
    <footer className="modal-footer market-admin-actions">
      <button type="button" className="market-admin-button" ref={cancel} disabled={busy} onClick={close}>
        {failures ? '关闭' : '取消'}
      </button>
      {!failures && <button type="button" className="solid-button market-source-confirm-delete" disabled={busy}
        onClick={remove}>{busy ? '正在删除…' : '确认删除'}</button>}
    </footer>
  </Modal>
}
