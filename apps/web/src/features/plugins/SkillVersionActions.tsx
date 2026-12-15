import { useCallback, useRef, useState, type FormEvent } from 'react'
import { Download, Package } from 'lucide-react'
import type { ManagedSkillDetail, ManagedSkillVersion } from '@agent-server/protocol'
import { ApiError, errorText } from '../../api/client'
import { Modal } from '../../app/Modal'
import { ProjectStatus } from '../projects/ProjectStatus'
import { useProjectRequest } from '../projects/queries'
import { managedPluginsApi, packageVersionLabel } from './managed-plugins-api'
import { managedSkillsApi } from './managed-skills-api'
import { SkillInstallationTarget } from './SkillInstallationTarget'
import { useSkillReplacement } from './SkillReplacement'

export type SkillAction = 'version' | 'install' | 'publish' | 'unlist' | 'delete' | 'archive'

export function SkillVersionActionDialog({ action, id, name, commit, versions, selectedVersion, category, categoryId, publicationLabel,
  close, onDone, remove, personalInstalledVersion, workId, usage, removeBlocked, kind = 'skill' }: {
  action: SkillAction; id: string; name: string; commit: string | null
  versions: ManagedSkillVersion[]; selectedVersion?: number; category?: string; categoryId?: string; publicationLabel: string
  personalInstalledVersion?: number
  workId?: string; usage?: ManagedSkillDetail['usage']; removeBlocked: string
  close: () => void; onDone: (notice?: string) => void; remove: (action: 'delete' | 'archive') => Promise<void>
  kind?: 'skill' | 'plugin'
}) {
  const plugin = kind === 'plugin'
  const installing = action === 'install'
  const publishingSkill = action === 'publish' && !plugin
  const categories = useProjectRequest(managedSkillsApi.marketCategories, '无法读取技能市场分类。', 0, publishingSkill)
  const [chosenCategoryId, setChosenCategoryId] = useState(categoryId)
  const availableCategories = categories.data?.items ?? []
  const selectedCategory = availableCategories.find(item => item.id === chosenCategoryId)
  const categoryRequired = publishingSkill && (categories.loading || !selectedCategory)
  const noun = plugin ? '插件' : '技能'
  const downloadName = installing ? '技能文件包' : '试跑包'
  const api = plugin ? managedPluginsApi : managedSkillsApi
  const replacement = useSkillReplacement()
  const [project, setProject] = useState<{ id: string; name: string }>()
  const projectId = project?.id
  const loadInstallation = useCallback(async (signal: AbortSignal) => {
    const detail = await managedSkillsApi.detail(id, signal, projectId)
    if (detail.skill.workId !== workId) throw new Error('技能已变更，请刷新页面。')
    return detail.installation?.source === 'mine' ? detail.installation : null
  }, [id, projectId, workId])
  const projectInstall = useProjectRequest(loadInstallation, '无法读取此项目的技能安装记录。', 0, !!projectId)
  const projectNotReady = !!projectId && (projectInstall.loading || projectInstall.data === undefined)
  const installedVersion = projectId ? projectInstall.data?.version : personalInstalledVersion
  const locationName = project ? '该项目' : '当前账号'
  const installationStatus = installedVersion ? `${locationName}已安装 v${installedVersion}。` : `${locationName}尚未安装。`
  const [pending, setPending] = useState<'download' | 'submit'>()
  const busy = pending !== undefined
  const [error, setError] = useState('')
  const publication = useRef<{ key: string; requestId: string }>(undefined)
  const sending = useRef(false)
  const [confirmed, setConfirmed] = useState(false)
  const [trial, setTrial] = useState({ scenario: '', result: '' })
  const distributes = installing || action === 'publish'
  const offersDraft = !plugin && installing && !!commit
  const [selection, setSelection] = useState(() => versions.some(item => item.version === selectedVersion)
    ? String(selectedVersion) : offersDraft ? 'draft' : String(versions[0]?.version ?? ''))
  const selected = versions.find(item => String(item.version) === selection)
  const alreadyInstalled = installing && !plugin && !!selected && selected.version === installedVersion
  const needsTrial = action === 'version' || (offersDraft && selection === 'draft')
  const choosesVersion = distributes && (plugin || versions.length + Number(offersDraft) > 1)
  const approvalReady = !!commit && confirmed && !!trial.scenario.trim() && !!trial.result.trim()
  const labels = {
    version: { title: '生成可用版本', complete: '生成版本' },
    install: { title: `安装${noun}`, complete: '确认安装' },
    publish: { title: publicationLabel, complete: '发布到市场' },
    unlist: { title: `下架${noun}`, complete: '确认下架' },
    delete: { title: `删除${noun}`, complete: plugin ? '删除插件' : '永久删除' },
    archive: { title: '归档技能', complete: '确认归档' },
  }[action]
  const blocked = (action === 'delete' || action === 'archive') && removeBlocked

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
    if (sending.current || alreadyInstalled || projectNotReady || categoryRequired || blocked) return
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
      function requestIdFor(version: number, category: string) {
        const key = JSON.stringify([version, category])
        if (publication.current?.key !== key) publication.current = { key, requestId: crypto.randomUUID() }
        return publication.current.requestId
      }
      switch (action) {
        case 'version':
          await api.makeVersion(id, readApproval(), workId)
          break
        case 'install': {
          const input = { source: 'mine' as const, ...distributionTarget() }
          if (plugin) await managedPluginsApi.install(id, input)
          else if (!await replacement.run({ name, projectId },
            replacementToken => managedSkillsApi.install(id, { ...input, replacementToken }, projectId, workId))) return
          break
        }
        case 'publish': {
          if (!selected) throw new Error('请选择可用版本。')
          const version = selected.version
          if (plugin) {
            const category = String(form.get('category') ?? '').trim()
            await managedPluginsApi.publish(id, { version, category, requestId: requestIdFor(version, category) })
          } else {
            if (!selectedCategory) throw new Error('请选择分类。')
            const categoryId = selectedCategory.id
            await managedSkillsApi.publish(id, { version, categoryId, requestId: requestIdFor(version, categoryId) }, workId)
          }
          break
        }
        case 'unlist': await api.unlist(id, workId); break
        case 'archive':
        case 'delete': await remove(action); return
      }
      onDone(installing && project ? `已将「${name}」安装到项目「${project.name}」。` : undefined)
    } catch (failure) {
      if (publishingSkill && failure instanceof ApiError && failure.code === 'SKILL_MARKET_CATEGORY_UNAVAILABLE') {
        setChosenCategoryId(undefined)
        categories.reload()
      }
      setError(errorText(failure, `${labels.title}失败，请重试。`))
    }
    finally { sending.current = false; setPending(undefined) }
  }

  return <Modal title={labels.title} close={close} dismissible={!busy} className={installing ? 'skill-install-dialog' : undefined}>
    <form className={installing ? 'plugin-add-form skill-install-form' : 'plugin-add-form'} onSubmit={event => void submit(event)}>
      {installing && <div className="skill-install-target">
        <span className="skill-install-icon"><Package size={19} aria-hidden="true" /></span>
        <div><strong>{name}</strong>
          {needsTrial ? <p>确认安装后，草稿将生成新版本号并加入「已安装技能」。</p>
            : !choosesVersion && selected && <p>安装版本 {packageVersionLabel(selected)}</p>}
        </div>
      </div>}
      {installing && !plugin && <div className="skill-install-location">
        <SkillInstallationTarget projectId={project?.id} disabled={busy} onChange={(id, name) => {
          setProject(id ? { id, name } : undefined)
          setError('')
        }} />
        <div className="skill-install-location-note">
          <p>仅当前账号可管理此安装。</p>
          {project && projectInstall.error
            ? <ProjectStatus error={projectInstall.error} loading={false} label="" reload={projectInstall.reload} />
            : <p role="status">{project && projectInstall.loading ? '正在读取此项目的安装记录…' : installationStatus}</p>}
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
        {plugin ? <label>分类<input name="category" maxLength={64} required defaultValue={category} disabled={busy} /></label> : <>
          <label>分类<select name="categoryId" value={selectedCategory?.id ?? ''} required
            disabled={busy || categories.loading || !availableCategories.length} onChange={event => {
              setChosenCategoryId(event.currentTarget.value)
              setError('')
            }}>
            <option value="" disabled>{categories.loading ? '正在加载分类…'
              : categories.data && !availableCategories.length ? '暂无可用分类' : '请选择分类'}</option>
            {availableCategories.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select></label>
          {categories.error && <ProjectStatus error={categories.error} reload={categories.reload} loading={false} label="" />}
          {categories.data && !categories.loading && category && !selectedCategory && !availableCategories.some(item => item.id === categoryId) &&
            <p>原分类「{category}」已停用，请选择新的分类。</p>}
        </>}
        <p>上架后，此{noun}将归入{noun}市场的官方来源。</p>
      </>}
      {action === 'unlist' && <p>下架「{name}」后，已有安装仍可使用原版本。</p>}
      {action === 'delete' && <p>确认删除「{name}」？</p>}
      {action === 'delete' && !plugin && <p>将永久删除草稿目录和全部版本记录，释放你名下的代号「{id}」。Git 历史会保留，平台无法恢复此技能。</p>}
      {action === 'archive' && usage && <>
        <p>确认归档「{name}」？当前有 {usage.users} 位用户和 {usage.projects} 个项目安装了此技能。</p>
        <p>源码、历史和已有安装都会保留。你名下和官方市场来源中的代号「{id}」仍会被占用。恢复后仍为下架状态。</p>
      </>}
      {blocked && <p role="alert" className="skill-error">{blocked}</p>}
      {error && <p role="alert" className="skill-error">{error}</p>}
      <footer className="modal-footer">
        <button type="button" onClick={close} disabled={busy}>取消</button>
        <button type="submit" className={`solid-button${action === 'delete' ? ' skill-delete-confirm' : ''}`}
          disabled={busy || !!blocked || categoryRequired || projectNotReady || alreadyInstalled || (needsTrial && !approvalReady) || (distributes && !needsTrial && !selected)}>
          {alreadyInstalled ? `已安装 v${selected.version}` : installing && pending === 'submit' ? '正在安装…' : labels.complete}</button>
      </footer>
    </form>
    {replacement.dialog}
  </Modal>
}
