import { useRef, useState } from 'react'
import { systemSkillChangeResultSchema, type AdminSystemSkill, type MarketKind, type SystemSkillCandidate } from '@agent-server/protocol'
import { currentSessionRevision, request } from '../../api/client'
import { Modal } from '../../app/Modal'
import { systemAction, systemChangeRequest, systemSkillFailure, packageLabel, systemPath, type SystemAction } from './system-skills'

type Change = { item: AdminSystemSkill; action: SystemAction }

export function SystemSkillActions({ item, view, disabled, review }: {
  item: AdminSystemSkill; view: 'shortcut' | 'installed' | 'market'; disabled: boolean; review: (change: Change) => void
}) {
  const action = systemAction(item)
  const label = view === 'shortcut' ? '系统' + action : action
  return <>
    {action && item.candidate && <button type="button" className="market-admin-button" aria-haspopup="dialog"
      aria-label={label + ' ' + item.candidate.title} disabled={disabled} onClick={() => review({ item, action })}>{label}</button>}
    {!action && view === 'market' && <span className="admin-market-status admin-market-status-active">已安装</span>}
    {view === 'installed' && item.installed && <button type="button" aria-haspopup="dialog"
      className="market-admin-button market-admin-delete" disabled={disabled} aria-label={'卸载 ' + item.installed.title}
      onClick={() => review({ item, action: '卸载' })}>卸载</button>}
  </>
}

function VersionSummary({ item }: { item: SystemSkillCandidate }) {
  return <>
    {item.title} · {item.sourceName}（{item.sourceCode}） · v{item.version}
    {item.packageVersion && <> · 清单版本 {item.packageVersion}</>}
    {item.pluginSkills && <> · 内置技能 {item.pluginSkills.length} 个</>}
  </>
}

function ConfirmChange({ kind, change, close, complete }: {
  kind: MarketKind; change: Change; close: (reload: boolean) => void; complete: (message: string) => void
}) {
  const label = packageLabel[kind]
  const { item, action } = change
  const { installed, candidate, skillCode } = item
  const remove = action === '卸载'
  const cancel = useRef<HTMLButtonElement>(null)
  const submitting = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ReturnType<typeof systemSkillFailure>>()
  const refresh = error?.refresh ?? false

  async function submit() {
    if (submitting.current || refresh) return
    submitting.current = true
    const session = currentSessionRevision()
    setBusy(true)
    setError(undefined)
    try {
      await request(systemPath(kind), systemSkillChangeResultSchema, systemChangeRequest(item, action))
      if (session === currentSessionRevision()) complete('已' + action + '系统' + label + '「' + skillCode + '」。')
    } catch (failure) {
      if (session !== currentSessionRevision()) return
      setError(systemSkillFailure(failure, action, kind))
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  return <Modal title={action + '系统' + label} close={() => close(refresh)} className="market-admin-modal"
    initialFocus={cancel} dismissible={!busy}>
    <div className="market-admin-delete-confirmation">
      <p>{label}代号 <code>{skillCode}</code></p>
      {installed && <p>当前安装　<VersionSummary item={installed} /></p>}
      {!remove && candidate && <p>目标版本　<VersionSummary item={candidate} /></p>}
      {kind === 'plugin' && !remove && <p>整包安装插件，内置技能随包管理，不会自动运行脚本或启动服务。</p>}
      <p className="source-delete-impact">{remove ? '卸载后，所有用户将无法再使用该系统版本。个人和项目安装不受影响。'
        : '此操作对所有平台用户生效。同代号的项目和个人安装仍优先生效。'}</p>
    </div>
    {error && <p className="market-admin-error" role="alert">{error.message}</p>}
    <footer className="modal-footer">
      <button ref={cancel} type="button" className="market-admin-button" disabled={busy}
        onClick={() => close(refresh)}>{refresh ? '刷新列表' : '取消'}</button>
      {!refresh && <button type="button" disabled={busy} className={remove ? 'solid-button dictionary-danger-button' : 'solid-button'}
        onClick={submit}>{busy ? '正在' + action + '…' : '确认' + action}</button>}
    </footer>
  </Modal>
}

export function useSystemSkillChanges(reload: () => void, notice: (message: string) => void, kind: MarketKind) {
  const [change, setChange] = useState<Change>()
  function close(refresh: boolean) {
    setChange(undefined)
    if (refresh) reload()
  }
  return {
    review(next: Change) { notice(''); setChange(next) },
    dialog: change && <ConfirmChange kind={kind} change={change} close={close} complete={message => { notice(message); close(true) }} />,
  }
}
