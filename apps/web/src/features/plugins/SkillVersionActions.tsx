import { useRef, useState, type FormEvent } from 'react'
import type { ManagedSkillVersion } from '@agent-server/protocol'
import { errorText } from '../../api/client'
import { Modal } from '../../app/Modal'
import { managedSkillsApi } from './managed-skills-api'

export type SkillAction = 'version' | 'install' | 'publish' | 'unlist' | 'delete'

export function SkillVersionActionDialog({ action, id, name, commit, versions, selectedVersion, category, publicationLabel,
  close, onDone, remove }: {
  action: SkillAction; id: string; name: string; commit: string | null
  versions: ManagedSkillVersion[]; selectedVersion?: number; category?: string; publicationLabel: string
  close: () => void; onDone: () => void; remove: () => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const publication = useRef<{ key: string; requestId: string }>(undefined)
  const sending = useRef(false)
  const [confirmed, setConfirmed] = useState(false)
  const labels = {
    version: { title: '生成可用版本', complete: '生成版本' },
    install: { title: '安装技能', complete: '确认安装' },
    publish: { title: publicationLabel, complete: '发布到市场' },
    unlist: { title: '下架技能', complete: '确认下架' },
    delete: { title: '删除技能', complete: '删除技能' },
  }[action]

  async function downloadTrialPackage() {
    if (!commit || sending.current) return
    sending.current = true
    setBusy(true)
    setError('')
    try {
      const url = URL.createObjectURL(await managedSkillsApi.trialPackage(id, commit))
      const link = document.createElement('a')
      link.href = url
      link.download = id + '-' + commit.slice(0, 12) + '.zip'
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (failure) { setError(errorText(failure, '无法下载试跑包。')) }
    finally { sending.current = false; setBusy(false) }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (sending.current) return
    const form = new FormData(event.currentTarget)
    const version = Number(form.get('version'))
    sending.current = true
    setBusy(true)
    setError('')
    try {
      switch (action) {
        case 'version':
          if (!commit || !confirmed) throw new Error('请保存源文件并确认试跑结果。')
          await managedSkillsApi.makeVersion(id, { commit, scenario: String(form.get('scenario') ?? '').trim(),
            result: String(form.get('result') ?? '').trim() })
          break
        case 'install':
          await managedSkillsApi.install(id, { source: 'mine', version })
          break
        case 'publish': {
          const categoryName = String(form.get('category') ?? '').trim()
          const key = JSON.stringify([version, categoryName])
          if (publication.current?.key !== key) publication.current = { key, requestId: crypto.randomUUID() }
          await managedSkillsApi.publish(id, { category: categoryName, version, requestId: publication.current.requestId })
          break
        }
        case 'unlist': await managedSkillsApi.unlist(id); break
        case 'delete': await remove(); break
      }
      onDone()
    } catch (failure) { setError(errorText(failure, `${labels.title}失败，请重试。`)) }
    finally { sending.current = false; setBusy(false) }
  }

  return <Modal title={labels.title} close={close} dismissible={!busy}>
    <form className="plugin-add-form" onSubmit={event => void submit(event)}>
      {(action === 'install' || action === 'publish') && <label>可用版本
        <select name="version" defaultValue={selectedVersion ?? versions[0]?.version} disabled={busy} required>
          {versions.map(version => <option key={version.version} value={version.version}>v{version.version}</option>)}
        </select>
      </label>}
      {action === 'version' && <>
        <div className="skill-trial-download"><p>下载提交 <code>{commit?.slice(0, 12)}</code> 的试跑包，在使用此技能的客户端运行一个代表性示例。</p>
          <button type="button" className="skill-source-button" disabled={busy || !commit}
            onClick={() => void downloadTrialPackage()}>下载试跑包</button></div>
        <label>代表性试跑场景<textarea name="scenario" required maxLength={1000} rows={2} disabled={busy} /></label>
        <label>试跑结果<textarea name="result" required maxLength={1000} rows={2} disabled={busy} /></label>
        <label className="skill-trial-confirm"><input type="checkbox" checked={confirmed} disabled={busy}
          onChange={event => setConfirmed(event.currentTarget.checked)} />我确认该版本试跑通过</label>
      </>}
      {action === 'publish' && <>
        <label>分类<input name="category" maxLength={64} required defaultValue={category} disabled={busy} /></label>
        <p>发布到当前工作区的 AI Coding Skills 来源。</p>
      </>}
      {action === 'unlist' && <p>下架「{name}」后，已有安装仍可使用原版本。</p>}
      {action === 'delete' && <p>确认删除「{name}」？</p>}
      {error && <p role="alert" className="skill-error">{error}</p>}
      <footer className="modal-footer">
        <button type="button" onClick={close} disabled={busy}>取消</button>
        <button type="submit" className={`solid-button${action === 'delete' ? ' skill-delete-confirm' : ''}`}
          disabled={busy || (action === 'version' && !confirmed)}>{labels.complete}</button>
      </footer>
    </form>
  </Modal>
}
