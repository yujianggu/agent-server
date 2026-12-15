import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Archive, ArrowDownFromLine, ArrowUpFromLine, ChevronDown, Ellipsis, PencilLine, Puzzle, Trash2 } from 'lucide-react'
import { directoryIcons, type ManagedSkillDetail, type ManagedSkillInstallation } from '@agent-server/protocol'
import { ApiError, errorText } from '../../api/client'
import { directoryIconOptions } from '../../app/directory-icons'
import { useProjectRequest } from '../projects/queries'
import { managedDraftKey, notifyManagedSkillsChanged, useManagedSkillUpdates } from './managed-skill-events'
import { compareManagedSkillSources, decodeManagedSkillSources, encodeManagedSkillSources, type SkillSourceChange } from './managed-skill-sources'
import { managedSkillsApi } from './managed-skills-api'
import { managedPluginsApi, packageVersionLabel } from './managed-plugins-api'
import { pluginEntryPath } from './plugin-sources'
import { ReadonlySkillSources } from './SkillSourceBrowser'
import { SkillSourceWorkspace, type SkillSourceOperation } from './SkillSourceWorkspace'
import { SkillVersionActionDialog, type SkillAction } from './SkillVersionActions'
import { skillRemoval } from './skill-lifecycle'
import type { SkillSources } from './skill-sources'
import skillIcon from './skill-icon.png'

interface DraftSnapshot { revision: number; commit: string | null; sources: SkillSources }

function useSkillDraft(workspaceKey: string, skill: ManagedSkillDetail['skill'], kind: 'skill' | 'plugin') {
  const skillId = skill.id
  const eventId = kind === 'plugin' ? skillId : managedDraftKey(kind, skill)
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
  const state = saved?.load === load && draft.data && saved.state.revision > draft.data.revision ? saved.state : draft.data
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

export function InstalledManagedSkillSources({ installation, projectId }: { installation: ManagedSkillInstallation; projectId?: string }) {
  const { skill: { id }, version, commit } = installation
  const load = useCallback(async (signal: AbortSignal) => {
    const snapshot = await managedSkillsApi.sources(id, { view: 'installed', version, projectId }, signal)
    if (snapshot.commit !== commit) throw new Error('安装记录已更新，请刷新已安装技能列表。')
    return decodeManagedSkillSources(id, snapshot)
  }, [id, version, commit, projectId])
  const { data, error, reload } = useProjectRequest(load, '无法读取已安装版本的源文件。')
  return data ? <ReadonlySkillSources sources={data} /> : <SourceStatus error={error} reload={reload} />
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
  const installation = plugin || detail.installation?.source === 'mine' ? detail.installation : null
  const [version, setVersion] = useState<number>()
  const [compare, setCompare] = useState(false)
  const [action, setAction] = useState<SkillAction>()
  const [notice, setNotice] = useState('')
  const [candidateCommit, setCandidateCommit] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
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
  const removal = plugin
    ? { action: 'delete' as const, blocked: isPublished ? '下架后可删除' : detail.installation ? '卸载后可删除' : '' }
    : skillRemoval(published?.status ?? null, skill.workId ? usage : undefined)
  const archive = removal.action === 'archive'
  const publicationLabel = isPublished ? '发布新版本' : published ? '重新上架' : '上架到市场'
  const icon = directoryIcons.find(value => value === skill.icon)
  const Icon = icon ? directoryIconOptions[icon].icon : plugin ? Puzzle : undefined
  const latest = versions[0]
  const selected = versions.find(item => item.version === version)
  const draftStatus = !draft.state ? undefined : !draft.state.commit ? '未初始化' : !latest ? '草稿'
    : latest.commit === draft.state.commit ? `草稿与 ${packageVersionLabel(latest)} 一致` : '草稿有修改'
  const draftVersion = versions.find(item => item.commit === draft.state?.commit)
  const newDraftCommit = !plugin && !draftVersion ? draft.state?.commit : null
  const publishableVersion = latest?.firstInstalledAt && (!isPublished || latest.version > published.version) ? latest : undefined
  const publicationVersions = plugin ? versions : publishableVersion ? [publishableVersion] : []
  const hasInstallationTarget = !!newDraftCommit || versions.length > 0
  const hasPublicationTarget = publicationVersions.length > 0
  const showInstall = !plugin || !installation || versions.some(item => item.version !== installation.version)
  const missingSources = plugin ? '请先生成可用版本' : '请先初始化或导入技能源文件'
  const publicationHint = plugin ? missingSources : !latest?.firstInstalledAt ? '请先安装技能的最新版本' : '当前没有可发布的新版本'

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
    setCandidateCommit(next === 'version' ? draft.state?.commit ?? null : next === 'install' ? newDraftCommit ?? null : null)
    setAction(next)
  }

  async function uninstall() {
    if (!installation) return
    setNotice('')
    setBusy(true)
    setError('')
    try {
      if (plugin) await managedPluginsApi.uninstall(skill.id)
      else await managedSkillsApi.uninstall(skill.id, installation)
      notifyChange()
    } catch (failure) {
      setError(errorText(failure, `无法卸载${noun}。`))
      if (!plugin && failure instanceof ApiError && failure.code === 'MARKET_INSTALLATION_CHANGED') notifyChange()
    }
    finally { setBusy(false) }
  }

  return <div className="skill-detail-page">
    <header className="skill-detail-header">
      <div className="skill-detail-identity">
        {Icon ? <span className="skill-detail-icon"><Icon size={22} aria-hidden="true" /></span> : <img className="skill-detail-icon" src={skillIcon} alt="" />}
        <div className="skill-detail-title">
          <h1 tabIndex={-1}>{skill.name}</h1>
          <div className="skill-detail-states">
            {draftStatus && <span className="skill-detail-state">{draftStatus}</span>}
            <span className={installation ? 'skill-detail-state is-installed' : 'skill-detail-state'}>{!plugin && '当前账号 '}<span>{installation ? `已安装 ${packageVersionLabel(installation)}` : '未安装'}</span></span>
            <span className="skill-detail-state">{isPublished ? `市场 ${packageVersionLabel(published)}` : published ? '已下架' : '未上架'}</span>
          </div>
        </div>
      </div>
      <div className="skill-detail-actions">
        <button type="button" className="line-button" onClick={edit}><PencilLine size={16} aria-hidden="true" />编辑信息</button>
        {installation && <button type="button" className="line-button" disabled={busy} onClick={() => void uninstall()}>卸载{noun}</button>}
        {showInstall && <button type="button" className="line-button" disabled={busy || !hasInstallationTarget}
          title={!hasInstallationTarget ? missingSources : undefined} onClick={() => openAction('install')}>
          {plugin && installation ? '更换安装版本' : `安装${noun}`}
        </button>}
        <details className="skill-detail-more" ref={menu}>
          <summary className="icon-button" aria-label="更多操作" title="更多操作"><Ellipsis size={18} aria-hidden="true" /></summary>
          <div>
            <button type="button" disabled={busy || !hasPublicationTarget}
              title={hasPublicationTarget ? undefined : publicationHint}
              onClick={() => openAction('publish')}><ArrowUpFromLine size={16} aria-hidden="true" />{publicationLabel}</button>
            {!plugin && !latest?.firstInstalledAt && <small>{publicationHint}</small>}
            {isPublished && <button type="button" disabled={busy} onClick={() => openAction('unlist')}>
              <ArrowDownFromLine size={16} aria-hidden="true" />下架{noun}
            </button>}
            <button type="button" className={archive ? undefined : 'skill-delete-action'} disabled={busy || !!removal.blocked}
              onClick={() => openAction(removal.action)}>
              {archive ? <Archive size={16} aria-hidden="true" /> : <Trash2 size={16} aria-hidden="true" />}
              {archive ? '归档技能' : '删除' + noun}
            </button>
            {removal.blocked && <small>{removal.blocked}</small>}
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
    {notice && <p role="status">{notice}</p>}
    {error && <p className="skill-error" role="alert">{error}</p>}
    <section className="skill-source-section skill-detail-source-section" aria-labelledby={sourceHeadingId}>
      <header className="skill-source-heading">
        <h2 id={sourceHeadingId}>源文件</h2>
        {versions.length > 0 && <div className="skill-version-select">
          <select aria-label="源文件版本" value={version ?? 'draft'} onChange={event => {
            const selection = event.currentTarget.value
            setCompare(false)
            setVersion(selection === 'draft' ? undefined : Number(selection))
          }}>
            <option value="draft">草稿</option>
            {versions.map(item => <option key={item.version} value={item.version}>{packageVersionLabel(item)}</option>)}
          </select>
          <ChevronDown size={14} aria-hidden="true" />
        </div>}
        {fileCount > 0 && <span>{fileCount} 个文件</span>}
        {plugin && visibleDraft?.commit &&
          <button type="button" className="skill-source-button" disabled={busy} onClick={() => openAction('version')}>生成可用版本</button>}
        {draft.state?.commit && version !== undefined &&
          <button type="button" className="skill-source-button" aria-expanded={compare} onClick={() => setCompare(value => !value)}>对比草稿</button>}
      </header>
      {plugin && !versions.length && <p className="skill-source-version-hint">安装或上架前，请先生成可用版本。</p>}
      {selected && <details className="skill-version-record">
        <summary>{packageVersionLabel(selected)} 版本记录</summary>
        <dl><dt>{noun}名称</dt><dd>{selected.name}</dd><dt>说明</dt><dd>{selected.summary}</dd>
          <dt>确认时间</dt><dd>{new Date(selected.createdAt).toLocaleString()}</dd>
          <dt>Git 提交</dt><dd><code>{selected.commit}</code></dd>
          <dt>试跑场景</dt><dd>{selected.scenario}</dd><dt>试跑结果</dt><dd>{selected.result}</dd></dl>
      </details>}
      {version === undefined ? (visibleDraft ? <SkillSourceWorkspace workspaceKey={workspaceKey} skillId={skill.id} draftKey={managedDraftKey(kind, skill)} sources={visibleDraft.sources}
        commit={visibleDraft.commit} kind={kind} name={skill.name} summary={skill.summary} onSave={draft.save} />
        : <SourceStatus error={draft.error} reload={draft.reload} />)
        : (released.data && selected ? <section aria-label={`${packageVersionLabel(selected)} 源文件`}>
          {compare && draft.state && <SourceComparison released={released.data} draft={draft.state.sources} />}
          <ReadonlySkillSources key={version} sources={released.data} entryPath={plugin ? pluginEntryPath : undefined} />
        </section> : <SourceStatus error={released.error} reload={released.reload} />)}
    </section>
    {action && <SkillVersionActionDialog key={action} action={action} id={skill.id} name={skill.name} commit={candidateCommit}
      versions={action === 'publish' ? publicationVersions : versions} personalInstalledVersion={installation?.version}
      selectedVersion={version ?? (plugin ? undefined : draftVersion?.version)} category={published?.category} categoryId={published?.categoryId}
      publicationLabel={publicationLabel} workId={skill.workId} usage={usage}
      removeBlocked={removal.action === action ? removal.blocked : '技能状态已变更，请重新确认操作。'}
      kind={kind} close={() => setAction(undefined)} remove={remove} onDone={message => { setAction(undefined); setNotice(message ?? ''); notifyChange() }} />}
  </div>
}
