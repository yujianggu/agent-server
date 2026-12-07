import { useCallback, useEffect, useRef, useState } from 'react'
import { Ellipsis, PencilLine, Trash2 } from 'lucide-react'
import { directoryIcons, type ManagedSkillDetail, type ManagedSkillInstallation } from '@agent-server/protocol'
import { ApiError, errorText } from '../../api/client'
import { directoryIconOptions } from '../../app/directory-icons'
import { useProjectRequest } from '../projects/queries'
import { notifyManagedSkillsChanged, useManagedSkillUpdates } from './managed-skill-events'
import { compareManagedSkillSources, decodeManagedSkillSources, encodeManagedSkillSources, type SkillSourceChange } from './managed-skill-sources'
import { managedSkillsApi } from './managed-skills-api'
import { ReadonlySkillSources } from './SkillSourceBrowser'
import { SkillSourceWorkspace, type SkillSourceOperation } from './SkillSourceWorkspace'
import { SkillVersionActionDialog, type SkillAction } from './SkillVersionActions'
import type { SkillSources } from './skill-sources'
import skillIcon from './skill-icon.png'

interface DraftSnapshot { commit: string | null; sources: SkillSources }

function useSkillDraft(workspaceKey: string, skillId: string) {
  const load = useCallback(async (signal: AbortSignal): Promise<DraftSnapshot> => {
    const result = await managedSkillsApi.sources(skillId, { view: 'draft' }, signal)
    return { commit: result.commit, sources: decodeManagedSkillSources(skillId, result) }
  }, [skillId])
  const draft = useProjectRequest(load, '无法读取技能源文件。')
  const [saved, setSaved] = useState<{ before?: DraftSnapshot; state: DraftSnapshot }>()
  const state = saved && saved.before === draft.data ? saved.state : draft.data
  const { reload } = draft
  useManagedSkillUpdates(workspaceKey, useCallback(update => {
    if (update.kind === 'sources' && update.skillId === skillId) reload()
  }, [reload, skillId]))

  async function save(sources: SkillSources, operation?: SkillSourceOperation) {
    if (!state) throw new Error('请先读取最新源文件，再保存修改。')
    try {
      const result = await managedSkillsApi.saveSources(skillId, { baseCommit: state.commit,
        ...await encodeManagedSkillSources(sources), ...(operation && { operation }) })
      setSaved({ before: draft.data, state: { commit: result.commit, sources: decodeManagedSkillSources(skillId, result) } })
      notifyManagedSkillsChanged(workspaceKey, { kind: 'sources', skillId })
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === 'SKILL_SOURCE_CONFLICT') reload()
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

export function InstalledManagedSkillSources({ installation }: { installation: ManagedSkillInstallation }) {
  const { skill: { id }, version, commit } = installation
  const load = useCallback(async (signal: AbortSignal) => {
    const snapshot = await managedSkillsApi.sources(id, { view: 'installed', version }, signal)
    if (snapshot.commit !== commit) throw new Error('安装记录已更新，请刷新已安装技能列表。')
    return decodeManagedSkillSources(id, snapshot)
  }, [id, version, commit])
  const { data, error, reload } = useProjectRequest(load, '无法读取已安装版本的源文件。')
  return data ? <ReadonlySkillSources sources={data} /> : <SourceStatus error={error} reload={reload} />
}

export function SkillDetail({ workspaceKey, detail, edit, remove }: {
  workspaceKey: string; detail: ManagedSkillDetail; edit: () => void; remove: () => Promise<void>
}) {
  const { skill, published, installation } = detail
  const [version, setVersion] = useState<number>()
  const [compare, setCompare] = useState(false)
  const [action, setAction] = useState<SkillAction>()
  const [candidateCommit, setCandidateCommit] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const menu = useRef<HTMLDetailsElement>(null)
  const draft = useSkillDraft(workspaceKey, skill.id)
  const loadVersion = useCallback(async (signal: AbortSignal) => decodeManagedSkillSources(skill.id,
    await managedSkillsApi.sources(skill.id, { view: 'version', version }, signal)), [skill.id, version])
  const released = useProjectRequest(loadVersion, '无法读取该版本。', 0, version !== undefined)
  const versions = [...detail.versions].sort((left, right) => right.version - left.version)
  const isPublished = published?.status === 'published'
  const publicationLabel = isPublished ? '发布新版本' : published ? '重新上架' : '上架到市场'
  const icon = directoryIcons.find(value => value === skill.icon)
  const Icon = icon && directoryIconOptions[icon].icon
  const latest = versions[0]
  const selected = versions.find(item => item.version === version)
  const draftStatus = !draft.state ? undefined : !draft.state.commit ? '未初始化' : !latest ? '草稿'
    : latest.commit === draft.state.commit ? `草稿与 v${latest.version} 一致` : '草稿有修改'
  const differentVersion = installation && versions.some(item => item.version !== installation.version)

  function openAction(next: SkillAction) {
    if (menu.current) menu.current.open = false
    if (next === 'version') setCandidateCommit(draft.state?.commit ?? null)
    setAction(next)
  }

  async function uninstall() {
    setBusy(true)
    setError('')
    try {
      await managedSkillsApi.uninstall(skill.id)
      notifyManagedSkillsChanged(workspaceKey)
    } catch (failure) { setError(errorText(failure, '无法卸载技能。')) }
    finally { setBusy(false) }
  }

  return <div className="skill-detail-page">
    <header className="skill-detail-header">
      <div className="skill-detail-identity">
        {Icon ? <span className="skill-detail-icon"><Icon size={22} aria-hidden="true" /></span> : <img className="skill-detail-icon" src={skillIcon} alt="" />}
        <div>
          <div className="skill-detail-title"><h1 tabIndex={-1}>{skill.name}</h1>
            {draftStatus && <span className="skill-detail-state">{draftStatus}</span>}
            <span className={installation ? 'skill-detail-state is-installed' : 'skill-detail-state'}>{installation ? `已安装 v${installation.version}` : '未安装'}</span>
            <span className="skill-detail-state">{isPublished ? `市场 v${published.version}` : published ? '已下架' : '未上架'}</span>
          </div>
          <p><code>{skill.id}</code></p>
          <p>{skill.summary}</p>
        </div>
      </div>
      <div className="skill-detail-actions">
        <button type="button" className="line-button" onClick={edit}><PencilLine size={16} aria-hidden="true" />编辑信息</button>
        {installation && <button type="button" className="line-button" disabled={busy} onClick={() => void uninstall()}>卸载技能</button>}
        {(!installation || differentVersion) && <button type="button" className="line-button" disabled={busy || !versions.length}
          title={!versions.length ? '请先生成可用版本' : undefined} onClick={() => openAction('install')}>
          {installation ? '更换安装版本' : '安装技能'}
        </button>}
        <button type="button" className="line-button" disabled={busy || !versions.length}
          title={!versions.length ? '请先生成可用版本' : undefined} onClick={() => openAction('publish')}>{publicationLabel}</button>
        <details className="skill-detail-more" ref={menu}>
          <summary className="icon-button" aria-label="更多操作" title="更多操作"><Ellipsis size={18} aria-hidden="true" /></summary>
          <div>
            {isPublished && <button type="button" onClick={() => openAction('unlist')}>下架技能</button>}
            <button type="button" disabled={busy || !!installation || isPublished} onClick={() => openAction('delete')}>
              <Trash2 size={16} aria-hidden="true" />删除技能
            </button>
            {(installation || isPublished) && <small>{isPublished ? '下架后可删除' : '卸载后可删除'}</small>}
          </div>
        </details>
      </div>
    </header>
    {error && <p className="skill-error" role="alert">{error}</p>}
    <div className="skill-version-controls">
      <label>源文件版本<select value={version ?? 'draft'} onChange={event => {
        const selection = event.currentTarget.value
        setCompare(false)
        setVersion(selection === 'draft' ? undefined : Number(selection))
      }}>
        <option value="draft">草稿</option>
        {versions.map(item => <option key={item.version} value={item.version}>v{item.version}</option>)}
      </select></label>
      {!versions.length && <small>安装或上架前，请先生成可用版本。</small>}
      {draft.state?.commit && (version === undefined
        ? <button type="button" className="skill-source-button" disabled={busy} onClick={() => openAction('version')}>生成可用版本</button>
        : <button type="button" className="skill-source-button" aria-expanded={compare} onClick={() => setCompare(value => !value)}>对比草稿</button>)}
    </div>
    {selected && <details className="skill-version-record">
      <summary>v{selected.version} 版本记录</summary>
      <dl><dt>技能名称</dt><dd>{selected.name}</dd><dt>说明</dt><dd>{selected.summary}</dd>
        <dt>确认时间</dt><dd>{new Date(selected.createdAt).toLocaleString()}</dd>
        <dt>Git 提交</dt><dd><code>{selected.commit}</code></dd>
        <dt>试跑场景</dt><dd>{selected.scenario}</dd><dt>试跑结果</dt><dd>{selected.result}</dd></dl>
    </details>}
    {version === undefined ? (draft.state ? <SkillSourceWorkspace workspaceKey={workspaceKey} skillId={skill.id} sources={draft.state.sources}
      name={skill.name} summary={skill.summary} onSave={draft.save} /> : <SourceStatus error={draft.error} reload={draft.reload} />)
      : (released.data ? <section aria-label={`v${version} 源文件`}>
        <h2 className="skill-version-heading">源文件 v{version}</h2>
        {compare && draft.state && <SourceComparison released={released.data} draft={draft.state.sources} />}
        <ReadonlySkillSources key={version} sources={released.data} />
      </section> : <SourceStatus error={released.error} reload={released.reload} />)}
    {action && <SkillVersionActionDialog key={action} action={action} id={skill.id} name={skill.name} commit={candidateCommit}
      versions={versions} selectedVersion={version} category={published?.category} publicationLabel={publicationLabel}
      close={() => setAction(undefined)} remove={remove} onDone={() => { setAction(undefined); notifyManagedSkillsChanged(workspaceKey) }} />}
  </div>
}
