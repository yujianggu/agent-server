import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Archive, ArrowDownFromLine, ArrowUpFromLine, ChevronDown, Ellipsis, PencilLine, Puzzle, Trash2 } from 'lucide-react'
import { directoryIcons, type ManagedSkillDetail, type ManagedSkillInstallation } from '@agent-server/protocol'
import { ApiError } from '../../api/client'
import { Select } from '../../app/Select'
import { directoryIconOptions } from '../../app/directory-icons'
import { useProjectRequest } from '../projects/queries'
import { managedDraftKey, notifyManagedSkillsChanged, useManagedSkillUpdates } from './managed-skill-events'
import { compareManagedSkillSources, decodeManagedSkillSources, encodeManagedSkillSources, type SkillSourceChange } from './managed-skill-sources'
import { managedSkillsApi } from './managed-skills-api'
import { managedPluginsApi, packageVersionLabel } from './managed-plugins-api'
import { usePluginStructure } from './PluginStructurePanel'
import { pluginEntryPath } from './plugin-sources'
import { ReadonlySkillSources } from './SkillSourceBrowser'
import { SkillSourceWorkspace, type SkillSourceOperation } from './SkillSourceWorkspace'
import { SkillInstallationSummary, UninstallDialog, useAuthorInstallations } from './SkillInstallationSummary'
import { SkillVersionActionDialog, type SkillAction } from './SkillVersionActions'
import { PublicationStatus, usePublicationOperation } from './PublicationOperation'
import { skillRemoval } from './skill-lifecycle'
import type { SkillSources } from './skill-sources'
import skillIcon from './skill-icon.png'

interface DraftSnapshot { revision: number; commit: string | null; sources: SkillSources }

function useSkillDraft(workspaceKey: string, skill: ManagedSkillDetail['skill'], kind: 'skill' | 'plugin') {
  const skillId = skill.id
  const eventId = managedDraftKey(kind, skill)
  const api = kind === 'plugin' ? managedPluginsApi : managedSkillsApi
  // A reload initiated before a save must never replace the commit used for trial or version actions.
  const writeRevision = useRef(0)
  const load = useCallback(async (signal: AbortSignal): Promise<DraftSnapshot> => {
    const revision = writeRevision.current
    const result = await api.sources(skillId, { view: 'draft' }, signal)
    return { revision, commit: result.commit, sources: decodeManagedSkillSources(skillId, result) }
  }, [api, skillId])
  const draft = useProjectRequest(load, kind === 'plugin' ? '无法读取插件源文件。' : '无法读取技能源文件。')
  const [saved, setSaved] = useState<{ load: typeof load; state: DraftSnapshot }>()
  // Keep the same file objects when the background read confirms our save.
  const useSaved = saved?.load === load && draft.data &&
    (saved.state.revision > draft.data.revision || saved.state.commit === draft.data.commit)
  const state = useSaved ? saved.state : draft.data
  const { reload } = draft
  useManagedSkillUpdates(workspaceKey, useCallback(update => {
    if (update.kind === 'sources' && update.skillId === eventId) reload()
  }, [reload, eventId]), kind)

  async function save(sources: SkillSources, baseCommit: string | null, operation?: SkillSourceOperation, renameFrom?: string) {
    try {
      const result = await api.saveSources(skillId, { baseCommit,
        ...await encodeManagedSkillSources(sources), operation, renameFrom }, skill.workId)
      const state = { revision: ++writeRevision.current, commit: result.commit, sources: decodeManagedSkillSources(skillId, result) }
      setSaved({ load, state })
      notifyManagedSkillsChanged(workspaceKey, { kind: 'sources', skillId: eventId }, kind)
    } catch (failure) {
      if (failure instanceof ApiError && ['SKILL_SOURCE_CONFLICT', 'PLUGIN_SOURCE_CONFLICT'].includes(failure.code)) reload()
      throw failure
    }
  }

  return { ...draft, state, save }
}

function SourceStatus({ error, reload }: { error: string; reload: () => void }) {
  return <section className="skill-source-unavailable" aria-label="源文件读取状态">
    {error ? <><p role="alert">{error}</p><button className="line-button" type="button" onClick={reload}>重试</button></>
      : <p role="status">正在读取源文件…</p>}
  </section>
}

function SkillDetailSummary({ text }: { text: string }) {
  const summaryId = useId()
  const paragraph = useRef<HTMLParagraphElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [clipped, setClipped] = useState(false)

  useLayoutEffect(() => {
    const element = paragraph.current
    if (expanded || !element) return
    const measure = () => setClipped(element.scrollHeight > element.clientHeight)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [expanded, text])

  return <>
    <p id={summaryId} ref={paragraph} className={expanded ? undefined : 'skill-detail-summary-preview'}>{text}</p>
    {(clipped || expanded) && <button className="skill-detail-summary-toggle" type="button"
      aria-controls={summaryId} aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
      {expanded ? '收起说明' : '展开说明'}<ChevronDown size={14} aria-hidden="true" />
    </button>}
  </>
}

function SourceComparison({ released, draft }: { released: SkillSources; draft: SkillSources }) {
  const [changes, setChanges] = useState<SkillSourceChange[]>()
  const [error, setError] = useState(false)
  useEffect(() => {
    let active = true
    setChanges(undefined)
    setError(false)
    void compareManagedSkillSources(released, draft).then(result => { if (active) setChanges(result) }, () => {
      if (active) setError(true)
    })
    return () => { active = false }
  }, [released, draft])
  return <div className="skill-version-comparison" aria-label="草稿与版本差异">
    {error ? <p role="alert" className="skill-error">无法比较源文件。</p> : changes ? (changes.length
      ? <ul>{changes.map(change => <li key={change.path}><span>{change.label}</span><code>{change.path}</code></li>)}</ul>
      : <p>草稿与此版本的文件一致。</p>) : <p role="status">正在比较源文件…</p>}
  </div>
}

export function InstalledManagedSkillSources({ installation, projectId, kind = 'skill', initialPath }: {
  installation: ManagedSkillInstallation; projectId?: string; kind?: 'skill' | 'plugin'; initialPath?: string
}) {
  const api = kind === 'plugin' ? managedPluginsApi : managedSkillsApi
  const { skill: { id }, version, commit } = installation
  const load = useCallback(async (signal: AbortSignal) => {
    const snapshot = await api.sources(id, { view: 'installed', version, projectId }, signal)
    if (snapshot.commit !== commit) throw new Error('安装记录已更新，请刷新安装列表。')
    return decodeManagedSkillSources(id, snapshot)
  }, [api, id, version, commit, projectId])
  const { data, error, reload } = useProjectRequest(load, '无法读取已安装版本的源文件。')
  return data ? <ReadonlySkillSources sources={data} entryPath={kind === 'plugin' ? pluginEntryPath : undefined} initialPath={initialPath} /> : <SourceStatus error={error} reload={reload} />
}

export function SkillDetail({ workspaceKey, detail, edit, remove, kind = 'skill' }: {
  workspaceKey: string; detail: ManagedSkillDetail; edit: () => void; remove: (action: 'delete' | 'archive') => Promise<void>
  kind?: 'skill' | 'plugin'
}) {
  const plugin = kind === 'plugin'
  const noun = plugin ? '插件' : '技能'
  const api = plugin ? managedPluginsApi : managedSkillsApi
  const notifyChange = () => notifyManagedSkillsChanged(workspaceKey, undefined, kind)
  const { skill, published } = detail
  const publication = usePublicationOperation(workspaceKey, kind, detail)
  const installations = useAuthorInstallations(workspaceKey, kind, detail)
  const [uninstallTargets, setUninstallTargets] = useState<typeof installations.targets>()
  const [version, setVersion] = useState<number>()
  const [compare, setCompare] = useState(false)
  const [action, setAction] = useState<SkillAction>()
  const [notice, setNotice] = useState('')
  const [candidateCommit, setCandidateCommit] = useState<string | null>(null)
  const sourceHeadingId = useId()
  const menu = useRef<HTMLDetailsElement>(null)
  const draft = useSkillDraft(workspaceKey, skill, kind)
  const loadVersion = useCallback(async (signal: AbortSignal) => decodeManagedSkillSources(skill.id,
    await api.sources(skill.id, { view: 'version', version }, signal)), [api, skill.id, version])
  const released = useProjectRequest(loadVersion, '无法读取该版本。', 0, version !== undefined)
  const versions = [...detail.versions].sort((left, right) => right.version - left.version)
  const visibleDraft = version === undefined ? draft.state : undefined
  const fileCount = visibleDraft?.sources.files.length ?? 0
  const isPublished = published?.status === 'published'
  const usage = detail.usage
  const removal = skillRemoval(published?.status ?? null, skill.workId ? usage : undefined)
  const archive = removal.action === 'archive'
  const removeBlocked = publication.active ? '请先取消发布或等待发布完成' : removal.blocked
  const publicationLabel = isPublished ? '发布新版本' : published ? '重新上架' : '上架到市场'
  const icon = directoryIcons.find(value => value === skill.icon)
  const Icon = icon ? directoryIconOptions[icon].icon : plugin ? Puzzle : undefined
  const latest = versions[0]
  const selected = versions.find(item => item.version === version)
  const draftStatus = !draft.state ? undefined : !draft.state.commit ? '未初始化' : !latest ? '草稿'
    : latest.commit === draft.state.commit ? `草稿与 ${packageVersionLabel(latest)} 一致` : '草稿有修改'
  const draftVersion = versions.find(item => item.commit === draft.state?.commit)
  const structure = usePluginStructure(plugin ? draft.state?.sources : undefined)
  const incompatible = plugin && !!draft.state?.commit && !structure?.executable
  const newDraftCommit = !draftVersion && !incompatible ? draft.state?.commit : null
  const publishableVersion = latest?.firstInstalledAt && (!isPublished || latest.version > published.version) ? latest : undefined
  const publicationVersions = publishableVersion ? [publishableVersion] : []
  const hasInstallationTarget = !!newDraftCommit || versions.length > 0
  const hasPublicationTarget = publicationVersions.length > 0 && !publication.active
  const failedCategory = publication.operation?.status === 'failed' && publication.operation.version === latest?.version
    ? publication.operation.categoryId : undefined
  const missingSources = incompatible
    ? structure?.errors[0] ?? structure?.reasons[0] ?? '此插件的草稿暂不支持安装'
    : `请先初始化或导入${noun}源文件`
  const publicationHint = publication.active ? '已有发布任务正在进行' : !latest?.firstInstalledAt ? `请先安装${noun}的最新版本` : '当前没有可发布的新版本'

  useEffect(() => {
    const details = menu.current
    if (!details) return
    const dismissOutside = (event: Event) => {
      if (details.open && event.target instanceof Node && !details.contains(event.target)) details.open = false
    }
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (!details.open || event.key !== 'Escape') return
      event.preventDefault()
      details.open = false
      details.querySelector('summary')?.focus()
    }
    document.addEventListener('pointerdown', dismissOutside, true)
    document.addEventListener('focusin', dismissOutside, true)
    document.addEventListener('keydown', dismissOnEscape)
    return () => {
      document.removeEventListener('pointerdown', dismissOutside, true)
      document.removeEventListener('focusin', dismissOutside, true)
      document.removeEventListener('keydown', dismissOnEscape)
    }
  }, [])

  function openAction(next: SkillAction) {
    setNotice('')
    if (menu.current) menu.current.open = false
    setCandidateCommit(next === 'install' ? newDraftCommit ?? null : null)
    setAction(next)
  }

  return <div className="skill-detail-page">
    <header className="skill-detail-header">
      <div className="skill-detail-identity">
        {Icon ? <span className="skill-detail-icon"><Icon size={22} aria-hidden="true" /></span> : <img className="skill-detail-icon" src={skillIcon} alt="" />}
        <div className="skill-detail-title">
          <h1 tabIndex={-1}>{skill.name}</h1>
          <div className="skill-detail-states">
            {draftStatus && <span className="skill-detail-state">{draftStatus}</span>}
            <SkillInstallationSummary state={installations} />
            <span className={isPublished ? 'skill-detail-state is-active' : 'skill-detail-state'}>{isPublished ? `市场 ${packageVersionLabel(published)}` : published ? '已下架' : '未上架'}</span>
          </div>
        </div>
      </div>
      <div className="skill-detail-actions">
        <button type="button" className="line-button" onClick={edit}><PencilLine size={16} aria-hidden="true" />编辑信息</button>
        {installations.targets.length > 0 && <button type="button" className="line-button" disabled={installations.loading}
          onClick={() => { setNotice(''); setUninstallTargets(installations.targets) }}>卸载{noun}</button>}
        <button type="button" className="line-button" disabled={!hasInstallationTarget}
          title={!hasInstallationTarget ? missingSources : undefined} onClick={() => openAction('install')}>
          安装{noun}
        </button>
        <details className="skill-detail-more" ref={menu}>
          <summary className="icon-button" aria-label="更多操作" title="更多操作"><Ellipsis size={18} aria-hidden="true" /></summary>
          <div>
            <button type="button" disabled={!hasPublicationTarget}
              title={hasPublicationTarget ? undefined : publicationHint}
              onClick={() => openAction('publish')}><ArrowUpFromLine size={16} aria-hidden="true" />{publicationLabel}</button>
            {!latest?.firstInstalledAt && <small>{publicationHint}</small>}
            {isPublished && <button type="button" onClick={() => openAction('unlist')}>
              <ArrowDownFromLine size={16} aria-hidden="true" />下架{noun}
            </button>}
            <button type="button" className={archive ? undefined : 'skill-delete-action'} disabled={!!removeBlocked}
              onClick={() => openAction(removal.action)}>
              {archive ? <Archive size={16} aria-hidden="true" /> : <Trash2 size={16} aria-hidden="true" />}
              {(archive ? '归档' : '删除') + noun}
            </button>
            {removeBlocked && <small>{removeBlocked}</small>}
          </div>
        </details>
      </div>
      <dl className="skill-detail-metadata">
        <div>
          <dt>{noun}代号</dt>
          <dd><code>{skill.id}</code></dd>
        </div>
        <div>
          <dt>{noun}说明</dt>
          <dd><SkillDetailSummary key={skill.summary} text={skill.summary} /></dd>
        </div>
      </dl>
    </header>
    <PublicationStatus operation={publication.operation} publishedVersion={isPublished ? published.version : undefined}
      cancelling={publication.cancelling} cancel={publication.cancel} error={publication.error} reload={publication.reload}
      retry={hasPublicationTarget && failedCategory ? () => openAction('publish') : undefined} />
    {notice && <p role="status">{notice}</p>}
    <section className="skill-source-section skill-detail-source-section" aria-labelledby={sourceHeadingId}>
      <header className="skill-source-heading">
        <h2 id={sourceHeadingId}>源文件</h2>
        {versions.length > 0 && <div className="skill-version-select">
          <Select aria-label="源文件版本" value={version ?? 'draft'} onChange={event => {
            const selection = event.currentTarget.value
            setCompare(false)
            setVersion(selection === 'draft' ? undefined : Number(selection))
          }}>
            <option value="draft">草稿</option>
            {versions.map(item => <option key={item.version} value={item.version}>{packageVersionLabel(item)}</option>)}
          </Select>
        </div>}
        {fileCount > 0 && <span>{fileCount} 个文件</span>}
        {draft.state?.commit && version !== undefined &&
          <button type="button" className="skill-source-button" aria-expanded={compare} onClick={() => setCompare(value => !value)}>对比草稿</button>}
      </header>
      {selected && <details className="skill-version-record">
        <summary>{packageVersionLabel(selected)} 版本记录</summary>
        <dl><dt>{noun}名称</dt><dd>{selected.name}</dd><dt>说明</dt><dd>{selected.summary}</dd>
          {selected.packageVersion && <><dt>清单版本</dt><dd>{selected.packageVersion}</dd></>}
          <dt>确认时间</dt><dd>{new Date(selected.createdAt).toLocaleString()}</dd>
          <dt>Git 提交</dt><dd><code>{selected.commit}</code></dd>
        </dl>
      </details>}
      {version === undefined ? (visibleDraft ? <SkillSourceWorkspace workspaceKey={workspaceKey} skillId={skill.id} draftKey={managedDraftKey(kind, skill)} sources={visibleDraft.sources}
        commit={visibleDraft.commit} kind={kind} name={skill.name} summary={skill.summary} onSave={draft.save} />
        : <SourceStatus error={draft.error} reload={draft.reload} />)
        : (released.data && selected ? <section aria-label={`${packageVersionLabel(selected)} 源文件`}>
          {compare && draft.state && <SourceComparison released={released.data} draft={draft.state.sources} />}
          <ReadonlySkillSources key={version} sources={released.data} entryPath={plugin ? pluginEntryPath : undefined} authorView={plugin} />
        </section> : <SourceStatus error={released.error} reload={released.reload} />)}
    </section>
    {uninstallTargets && <UninstallDialog kind={kind} skill={skill} targets={uninstallTargets}
      close={() => setUninstallTargets(undefined)} refresh={notifyChange} />}
    {action && <SkillVersionActionDialog key={action} action={action} id={skill.id} name={skill.name} commit={candidateCommit}
      versions={action === 'publish' ? publicationVersions : versions} personalInstalledVersion={installations.personal?.version}
      selectedVersion={version ?? draftVersion?.version} category={failedCategory ? undefined : published?.category} categoryId={failedCategory ?? published?.categoryId}
      publishingActive={publication.active} checkPublication={publication.reload}
      onPublication={operation => { setAction(undefined); publication.accepted(operation) }}
      publicationLabel={publicationLabel} workId={skill.workId} usage={usage}
      removeBlocked={removal.action === action ? removeBlocked : `${noun}状态已变更，请重新确认操作。`}
      kind={kind} close={() => setAction(undefined)} remove={remove} onDone={message => { setAction(undefined); setNotice(message ?? ''); notifyChange() }} />}
  </div>
}
