import { useRef, useState, type FormEvent } from 'react'
import { Download, Package } from 'lucide-react'
import type { ManagedSkillVersion } from '@agent-server/protocol'
import { errorText } from '../../api/client'
import { Modal } from '../../app/Modal'
import { managedPluginsApi, packageVersionLabel } from './managed-plugins-api'
import { managedSkillsApi } from './managed-skills-api'

export type SkillAction = 'version' | 'install' | 'publish' | 'unlist' | 'delete'

export function SkillVersionActionDialog({ action, id, name, commit, versions, selectedVersion, category, publicationLabel,
  close, onDone, remove, kind = 'skill' }: {
  action: SkillAction; id: string; name: string; commit: string | null
  versions: ManagedSkillVersion[]; selectedVersion?: number; category?: string; publicationLabel: string
  close: () => void; onDone: () => void; remove: () => Promise<void>
  kind?: 'skill' | 'plugin'
}) {
  const plugin = kind === 'plugin'
  const installing = action === 'install'
  const noun = plugin ? '插件' : '技能'
  const downloadName = installing ? '技能文件包' : '试跑包'
  const api = plugin ? managedPluginsApi : managedSkillsApi
  const [pending, setPending] = useState<'download' | 'submit'>()
  const busy = pending !== undefined
  const [error, setError] = useState('')
  const publication = useRef<{ key: string; requestId: string }>(undefined)
  const sending = useRef(false)
  const [confirmed, setConfirmed] = useState(false)
  const [trial, setTrial] = useState({ scenario: '', result: '' })
  const distributes = installing || action === 'publish'
  const offersDraft = !plugin && distributes && !!commit
  const [selection, setSelection] = useState(() => versions.some(item => item.version === selectedVersion)
    ? String(selectedVersion) : offersDraft ? 'draft' : String(versions[0]?.version ?? ''))
  const selected = versions.find(item => String(item.version) === selection)
  const needsTrial = action === 'version' || (offersDraft && selection === 'draft')
  const choosesVersion = distributes && (plugin || versions.length + Number(offersDraft) > 1)
  const approvalReady = !!commit && confirmed && !!trial.scenario.trim() && !!trial.result.trim()
  const labels = {
    version: { title: '生成可用版本', complete: '生成版本' },
    install: { title: `安装${noun}`, complete: '确认安装' },
    publish: { title: publicationLabel, complete: '发布到市场' },
    unlist: { title: `下架${noun}`, complete: '确认下架' },
    delete: { title: `删除${noun}`, complete: `删除${noun}` },
  }[action]

  async function downloadTrialPackage() {
    if (!commit || sending.current) return
    sending.current = true
    setPending('download')
    setError('')
    try {
      const url = URL.createObjectURL(await api.trialPackage(id, commit))
      const link = document.createElement('a')
      link.href = url
      link.download = id + '-' + commit.slice(0, 12) + '.zip'
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (failure) { setError(errorText(failure, `无法下载${downloadName}。`)) }
    finally { sending.current = false; setPending(undefined) }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (sending.current) return
    const form = new FormData(event.currentTarget)
    sending.current = true
    setPending('submit')
    setError('')
    try {
      function readApproval() {
        if (!commit || !approvalReady) throw new Error('请填写试跑场景和结果，并确认试跑通过。')
        return { commit, scenario: trial.scenario.trim(), result: trial.result.trim() }
      }
      function distributionTarget() {
        if (needsTrial) return { approval: readApproval() }
        if (!selected) throw new Error('请选择可用版本。')
        return { version: selected.version }
      }
      switch (action) {
        case 'version':
          await api.makeVersion(id, readApproval())
          break
        case 'install':
          await api.install(id, { source: 'mine', ...distributionTarget() })
          break
        case 'publish': {
          const categoryName = String(form.get('category') ?? '').trim()
          const target = distributionTarget()
          const key = JSON.stringify([target, categoryName])
          if (publication.current?.key !== key) publication.current = { key, requestId: crypto.randomUUID() }
          await api.publish(id, { category: categoryName, ...target, requestId: publication.current.requestId })
          break
        }
        case 'unlist': await api.unlist(id); break
        case 'delete': await remove(); break
      }
      onDone()
    } catch (failure) { setError(errorText(failure, `${labels.title}失败，请重试。`)) }
    finally { sending.current = false; setPending(undefined) }
  }

  return <Modal title={labels.title} close={close} dismissible={!busy} className={installing ? 'skill-install-dialog' : undefined}>
    <form className={installing ? 'plugin-add-form skill-install-form' : 'plugin-add-form'} onSubmit={event => void submit(event)}>
      {installing && <div className="skill-install-target">
        <span className="skill-install-icon"><Package size={19} aria-hidden="true" /></span>
        <div><strong>{name}</strong>
          {needsTrial ? <p>确认安装后，草稿将生成版本并加入「已安装技能」。</p>
            : !choosesVersion && selected && <p>安装版本 {packageVersionLabel(selected)}</p>}
        </div>
      </div>}
      {choosesVersion && <label>{plugin ? '可用版本' : '源文件版本'}
        <select name="version" value={selection} disabled={busy} required onChange={event => {
          setSelection(event.currentTarget.value)
          setConfirmed(false)
          setTrial({ scenario: '', result: '' })
          setError('')
        }}>
          {offersDraft && <option value="draft">已保存的草稿</option>}
          {versions.map(version => <option key={version.version} value={version.version}>{packageVersionLabel(version)}</option>)}
        </select>
      </label>}
      {!installing && !plugin && distributes && selected && !choosesVersion && <p>源文件版本：{packageVersionLabel(selected)}</p>}
      {needsTrial && <>
        {action === 'publish' && offersDraft && <p>确认后将为已保存的草稿创建版本，并上架到技能市场。</p>}
        <div className="skill-trial-download">
          {installing ? <div className="skill-install-trial-description">
            <div><strong>本地试跑</strong><code title="草稿提交">{commit?.slice(0, 12)}</code></div>
            <p>解压 ZIP 后，在本地客户端加载技能并试跑。完成后回到此处填写场景和结果。</p>
          </div> : <p>下载提交 <code>{commit?.slice(0, 12)}</code> 的试跑包，在使用此{noun}的客户端运行一个代表性示例。</p>}
          {plugin && <p>插件版本号取自已保存的清单。生成新版前，请更新清单中的 <code>version</code>。</p>}
          <button type="button" className="skill-source-button" disabled={busy || !commit}
            onClick={() => void downloadTrialPackage()}>{installing && <Download size={15} aria-hidden="true" />}
            {pending === 'download' ? '正在下载…' : `下载${downloadName}`}</button>
        </div>
        <div className="skill-trial-fields">
          <label>{installing ? '试跑场景' : '代表性试跑场景'}<textarea name="scenario" required maxLength={1000} rows={2} disabled={busy}
            placeholder={installing ? '记录测试输入和预期行为' : undefined} value={trial.scenario}
            onChange={event => setTrial({ ...trial, scenario: event.currentTarget.value })} /></label>
          <label>试跑结果<textarea name="result" required maxLength={1000} rows={2} disabled={busy}
            placeholder={installing ? '记录实际输出及是否符合预期' : undefined} value={trial.result}
            onChange={event => setTrial({ ...trial, result: event.currentTarget.value })} /></label>
        </div>
        <label className="skill-trial-confirm"><input type="checkbox" checked={confirmed} disabled={busy}
          onChange={event => setConfirmed(event.currentTarget.checked)} />
          <span>{installing ? '我已在本地试跑并确认通过' : '我确认该版本试跑通过'}</span></label>
      </>}
      {action === 'publish' && <>
        <label>分类<input name="category" maxLength={64} required defaultValue={category} disabled={busy} /></label>
        <p>发布到当前工作区的 {plugin ? 'AI Coding Plugins' : 'AI Coding Skills'} 来源。</p>
      </>}
      {action === 'unlist' && <p>下架「{name}」后，已有安装仍可使用原版本。</p>}
      {action === 'delete' && <p>确认删除「{name}」？</p>}
      {error && <p role="alert" className="skill-error">{error}</p>}
      <footer className="modal-footer">
        <button type="button" onClick={close} disabled={busy}>取消</button>
        <button type="submit" className={`solid-button${action === 'delete' ? ' skill-delete-confirm' : ''}`}
          disabled={busy || (needsTrial && !approvalReady) || (distributes && !needsTrial && !selected)}>
          {installing && pending === 'submit' ? '正在安装…' : labels.complete}</button>
      </footer>
    </form>
  </Modal>
}
