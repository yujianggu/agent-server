import { useCallback, useRef, useState, type FormEvent } from 'react'
import { Download, Package } from 'lucide-react'
import type { ManagedSkillDetail, ManagedSkillVersion, PublicationOperation } from '@agent-server/protocol'
import { ApiError, errorText } from '../../api/client'
import { Modal } from '../../app/Modal'
import { Select } from '../../app/Select'
import { ProjectStatus } from '../projects/ProjectStatus'
import { useProjectRequest } from '../projects/queries'
import { managedPluginsApi, packageVersionLabel } from './managed-plugins-api'
import { managedSkillsApi } from './managed-skills-api'
import { SkillInstallationTarget } from './SkillInstallationTarget'
import { useSkillReplacement } from './SkillReplacement'

export type SkillAction = 'install' | 'publish' | 'unlist' | 'delete' | 'archive'

export function SkillVersionActionDialog({ action, id, name, commit, versions, selectedVersion, category, categoryId, publicationLabel,
  close, onDone, onPublication, checkPublication, publishingActive, remove, personalInstalledVersion, workId, usage, removeBlocked, kind = 'skill' }: {
  action: SkillAction; id: string; name: string; commit: string | null
  versions: ManagedSkillVersion[]; selectedVersion?: number; category?: string; categoryId?: string; publicationLabel: string
  onPublication: (operation: PublicationOperation) => void; checkPublication: () => void; publishingActive: boolean
  personalInstalledVersion?: number
  workId?: string; usage?: ManagedSkillDetail['usage']; removeBlocked: string
  close: () => void; onDone: (notice?: string) => void; remove: (action: 'delete' | 'archive') => Promise<void>
  kind?: 'skill' | 'plugin'
}) {
  const plugin = kind === 'plugin'
  const noun = plugin ? '插件' : '技能'
  const api = plugin ? managedPluginsApi : managedSkillsApi
  const installing = action === 'install'
  const publishing = action === 'publish'
  const categories = useProjectRequest(api.marketCategories, `无法读取${noun}市场分类。`, 0, publishing)
  const [chosenCategoryId, setChosenCategoryId] = useState(categoryId)
  const availableCategories = categories.data?.items ?? []
  const selectedCategory = availableCategories.find(item => item.id === chosenCategoryId)
  const categoryRequired = publishing && (categories.loading || !selectedCategory || publishingActive)
  const replacement = useSkillReplacement(kind)
  const [project, setProject] = useState<{ id: string; name: string }>()
  const projectId = project?.id
  const loadInstallation = useCallback(async (signal: AbortSignal) => {
    const detail = await api.detail(id, signal, projectId)
    if (detail.skill.workId !== workId) throw new Error(`${noun}已变更，请刷新页面。`)
    return detail.installation?.source === 'mine' ? detail.installation : null
  }, [api, id, projectId, workId, noun])
  const projectInstall = useProjectRequest(loadInstallation, `无法读取此项目的${noun}安装记录。`, 0, !!projectId)
  const projectNotReady = !!projectId && (projectInstall.loading || projectInstall.data === undefined)
  const installedVersion = projectId ? projectInstall.data?.version : personalInstalledVersion
  const [pending, setPending] = useState<'download' | 'submit'>()
  const busy = pending !== undefined
  const [error, setError] = useState('')
  const publication = useRef<{ key: string; requestId: string }>(undefined)
  const sending = useRef(false)
  const distributes = installing || action === 'publish'
  const offersDraft = installing && !!commit
  const [selection, setSelection] = useState(() => versions.some(item => item.version === selectedVersion)
    ? String(selectedVersion) : offersDraft ? 'draft' : String(versions[0]?.version ?? ''))
  const selected = versions.find(item => String(item.version) === selection)
  const alreadyInstalled = installing && !!selected && selected.version === installedVersion
  const draftCommit = installing && selection === 'draft' ? commit : null
  const choosesVersion = distributes && versions.length + Number(offersDraft) > 1
  const labels = {
    install: { title: `安装${noun}`, complete: '确认安装' },
    publish: { title: publicationLabel, complete: '发布到市场' },
    unlist: { title: `下架${noun}`, complete: '确认下架' },
    delete: { title: `删除${noun}`, complete: '永久删除' },
    archive: { title: '归档' + noun, complete: '确认归档' },
  }[action]
  const blocked = (action === 'delete' || action === 'archive') && removeBlocked

  function submitLabel() {
    if (!installing) return labels.complete
    if (pending === 'submit') return '正在安装…'
    if (project && projectInstall.loading) return '检查中…'
    if (alreadyInstalled) return `已安装 v${installedVersion}`
    return labels.complete
  }

  async function downloadTrialPackage() {
    if (!draftCommit || sending.current) return
    sending.current = true
    setPending('download')
    setError('')
    try {
      const url = URL.createObjectURL(await api.trialPackage(id, draftCommit))
      const link = document.createElement('a')
      link.href = url
      link.download = id + '-' + draftCommit.slice(0, 12) + '.zip'
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (failure) { setError(errorText(failure, `无法下载${noun}文件包。`)) }
    finally { sending.current = false; setPending(undefined) }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (sending.current || alreadyInstalled || projectNotReady || categoryRequired || blocked) return
    sending.current = true
    setPending('submit')
    setError('')
    try {
      function installationTarget() {
        if (draftCommit) return { approval: { commit: draftCommit } }
        if (!selected) throw new Error('请选择可用版本。')
        return { version: selected.version }
      }
      function requestIdFor(version: number, category: string) {
        const key = JSON.stringify([version, category])
        if (publication.current?.key !== key) publication.current = { key, requestId: crypto.randomUUID() }
        return publication.current.requestId
      }
      switch (action) {
        case 'install': {
          const input = { source: 'mine' as const, ...installationTarget() }
          if (!await replacement.run({ name, projectId },
            replacementToken => api.install(id, { ...input, replacementToken }, projectId, workId))) return
          break
        }
        case 'publish': {
          if (!selected) throw new Error('请选择可用版本。')
          const version = selected.version
          if (!selectedCategory) throw new Error('请选择分类。')
          const categoryId = selectedCategory.id
          const result = await api.startPublication(id, { version, categoryId, requestId: requestIdFor(version, categoryId) }, workId)
          onPublication(result)
          return
        }
        case 'unlist': await api.unlist(id, workId); break
        case 'archive':
        case 'delete': await remove(action); return
      }
      onDone(installing && project ? `已将「${name}」安装到项目「${project.name}」。` : undefined)
    } catch (failure) {
      if (publishing) {
        checkPublication()
        if (failure instanceof ApiError && failure.code === 'PUBLICATION_IN_PROGRESS') {
          setError('此代号已有发布任务正在进行，请稍后重试。')
          return
        }
        if (failure instanceof ApiError && failure.code === 'IDEMPOTENCY_CONFLICT') {
          publication.current = undefined
          setError('该发布请求已用于其他版本或分类，请核对后重新提交。')
          return
        }
      }
      if (publishing && failure instanceof ApiError && ['SKILL_MARKET_CATEGORY_UNAVAILABLE', 'PLUGIN_MARKET_CATEGORY_UNAVAILABLE'].includes(failure.code)) {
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
          {draftCommit ? <p>将已保存的草稿安装为新版本。</p>
            : !choosesVersion && selected && <p>安装版本 {packageVersionLabel(selected)}</p>}
        </div>
      </div>}
      {installing && <div className="skill-install-location">
        <SkillInstallationTarget projectId={project?.id} disabled={busy} onChange={(id, name) => {
          setProject(id ? { id, name } : undefined)
          setError('')
        }} />
        {project && projectInstall.error &&
          <ProjectStatus error={projectInstall.error} loading={false} label="" reload={projectInstall.reload} />}
        {installedVersion && !alreadyInstalled &&
          <p role="status">{project ? '该项目' : '当前账号'}已安装 v{installedVersion}。</p>}
      </div>}
      {choosesVersion && <label>源文件版本
        <Select name="version" value={selection} disabled={busy} required onChange={event => {
          setSelection(event.currentTarget.value)
          setError('')
        }}>
          {offersDraft && <option value="draft">已保存的草稿</option>}
          {versions.map(version => <option key={version.version} value={version.version}>{packageVersionLabel(version)}</option>)}
        </Select>
      </label>}
      {!installing && distributes && selected && !choosesVersion && <p>源文件版本：{packageVersionLabel(selected)}</p>}
      {action === 'publish' && <>
        <label>分类<Select name="categoryId" value={selectedCategory?.id ?? ''} required
          disabled={busy || categories.loading || !availableCategories.length} onChange={event => {
            setChosenCategoryId(event.currentTarget.value)
            setError('')
          }}>
          <option value="" disabled>{categories.loading ? '正在加载分类…'
            : categories.data && !availableCategories.length ? '暂无可用分类' : '请选择分类'}</option>
          {availableCategories.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </Select></label>
        {categories.error && <ProjectStatus error={categories.error} reload={categories.reload} loading={false} label="" />}
        {categories.data && !categories.loading && category && !selectedCategory && !availableCategories.some(item => item.id === categoryId) &&
          <p>原分类「{category}」已停用，请选择新的分类。</p>}
        <p>发布将在后台进行。上架后，此{noun}将归入{noun}市场的官方来源。</p>
        {publishingActive && !error && <p role="status">已有发布任务正在进行，请关闭弹窗查看进度。</p>}
      </>}
      {action === 'unlist' && <p>下架「{name}」会同时取消进行中的发布。已有安装仍可使用原版本。</p>}
      {action === 'delete' && <p>确认删除「{name}」？</p>}
      {action === 'delete' && <p>将永久删除草稿目录和全部版本记录，释放你名下的代号「{id}」。Git 历史会保留，平台无法恢复此{noun}。</p>}
      {action === 'archive' && usage && <>
        <p>确认归档「{name}」？当前有 {usage.users} 位用户和 {usage.projects} 个项目安装了此{noun}。</p>
        <p>源码、历史和已有安装都会保留。你名下和官方市场来源中的代号「{id}」仍会被占用。恢复后仍为下架状态。</p>
      </>}
      {blocked && <p role="alert" className="skill-error">{blocked}</p>}
      {error && <p role="alert" className="skill-error">{error}</p>}
      <footer className="modal-footer">
        {draftCommit && <button type="button" className="skill-trial-download" disabled={busy}
          onClick={() => void downloadTrialPackage()}>
          <Download size={16} aria-hidden="true" />{pending === 'download' ? '正在下载…' : '下载试跑包'}
        </button>}
        <button type="button" onClick={close} disabled={busy}>取消</button>
        <button type="submit" data-installed={alreadyInstalled || undefined} className={`solid-button${action === 'delete' ? ' skill-delete-confirm' : ''}`}
          disabled={busy || !!blocked || categoryRequired || projectNotReady || alreadyInstalled || (distributes && !draftCommit && !selected)}>
          {submitLabel()}</button>
      </footer>
    </form>
    {replacement.dialog}
  </Modal>
}
