import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Box, PackageOpen, Plus, Puzzle } from 'lucide-react'
import { managedSkillIdSchema, type ManagedSkill, type ManagedSkillCreateInput } from '@agent-server/protocol'
import { ApiError, errorText } from '../../api/client'
import { useProjectRequest } from '../projects/queries'
import { MarketHeader } from './MarketHeader'
import { SkillDetail } from './SkillDetail'
import { SkillEditor } from './SkillEditor'
import { InstalledSkillsWorkspace } from './InstalledSkillsWorkspace'
import { managedSkillsApi } from './managed-skills-api'
import { managedPluginsApi } from './managed-plugins-api'
import { managedDraftKey, notifyManagedSkillsChanged, useManagedSkillUpdates } from './managed-skill-events'
import { removeSkillSourceDrafts } from './useSkillSourceDrafts'
import type { Plugin } from './catalog'
import { SkillCard } from './SkillCard'
import './skills.css'

interface WorkspaceProps {
  workspaceKey: string; plugins: Plugin[]; openPlugin?: (name: string) => void; developing: boolean; closeSidebarEditor?: () => void
  mySkillId?: string; openMySkill: (id: string) => void; backToMySkills: (id: string) => void
}

export function SkillsWorkspace(props: WorkspaceProps) {
  return props.developing ? <MySkillsWorkspace {...props} />
    : <InstalledSkillsWorkspace workspaceKey={props.workspaceKey} plugins={props.plugins} openPlugin={props.openPlugin} />
}

export function MySkillsWorkspace({ workspaceKey, closeSidebarEditor, mySkillId, openMySkill, backToMySkills, kind = 'skill' }:
  Omit<WorkspaceProps, 'plugins' | 'developing'> & { kind?: 'skill' | 'plugin' }) {
  const plugin = kind === 'plugin'
  const noun = plugin ? '插件' : '技能'
  const api = plugin ? managedPluginsApi : managedSkillsApi
  const [query, setQuery] = useState('')
  const [editor, setEditor] = useState<{ initial?: ManagedSkill }>()
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [archived, setArchived] = useState(false)
  const [changing, setChanging] = useState(false)
  const directory = useProjectRequest(archived ? api.archived : api.mine,
    archived ? `无法读取已归档${noun}。` : `无法读取我的${noun}。`, 0, mySkillId === undefined)
  const { reload } = directory
  const loadDetail = useCallback(async (signal: AbortSignal) => {
    if (!mySkillId || !managedSkillIdSchema.safeParse(mySkillId).success) return null
    try { return await api.detail(mySkillId, signal) }
    catch (failure) { if (failure instanceof ApiError && failure.status === 404) return null; throw failure }
  }, [api, mySkillId])
  const detail = useProjectRequest(loadDetail, `无法读取${noun}详情。`, 0, mySkillId !== undefined)
  const { reload: reloadDetail } = detail
  useManagedSkillUpdates(workspaceKey, useCallback(change => {
    if (change.kind === 'directory') {
      if (mySkillId === undefined) reload()
      else reloadDetail()
    }
  }, [mySkillId, reload, reloadDetail]), kind)
  const page = useRef<HTMLDivElement>(null)
  const returnTo = useRef<{ id: string; scrollTop: number }>(undefined)
  const visitedDetail = useRef(false)
  const skill = detail.data?.skill
  const term = query.trim().toLowerCase()
  const visible = directory.data?.items.filter(item => [item.id, item.name, item.summary].some(field => field.toLowerCase().includes(term))) ?? []
  const closeEditor = closeSidebarEditor ?? (() => setEditor(undefined))

  useLayoutEffect(() => {
    const main = page.current?.closest('main')
    if (!main) return
    if (mySkillId !== undefined) {
      visitedDetail.current = true
      main.scrollTop = 0
      page.current?.querySelector('h1')?.focus({ preventScroll: true })
    } else if (visitedDetail.current) {
      const previous = returnTo.current
      visitedDetail.current = false
      returnTo.current = undefined
      main.scrollTop = previous?.scrollTop ?? 0
      const row = previous && page.current?.querySelector<HTMLButtonElement>(`[data-skill-id="${CSS.escape(previous.id)}"]`)
      const target = row ?? page.current?.querySelector('h1')
      target?.focus({ preventScroll: true })
    }
  }, [mySkillId, skill?.id, skill?.workId])

  useEffect(() => {
    setEditor(current => current?.initial?.id === mySkillId && current?.initial?.workId === skill?.workId ? current : undefined)
  }, [mySkillId, skill?.workId])

  function inspect(id: string) {
    returnTo.current = { id, scrollTop: page.current?.closest('main')?.scrollTop ?? 0 }
    openMySkill(id)
  }

  async function saveSkill({ id, ...metadata }: ManagedSkillCreateInput) {
    const editing = !!editor?.initial
    if (editing) await api.update(id, metadata, editor.initial?.workId)
    else await api.create({ id, ...metadata })
    notifyManagedSkillsChanged(workspaceKey, undefined, kind)
    setMessage(metadata.name + ' 已保存')
    closeEditor()
    if (!editing) { setArchived(false); setQuery(''); inspect(id) }
  }

  async function removeSkill(item: ManagedSkill, action: 'archive' | 'delete') {
    if (action === 'archive') await api.archive(item.id, item.workId)
    else await api.remove(item.id, item.workId)
    notifyManagedSkillsChanged(workspaceKey, undefined, kind)
    if (mySkillId !== undefined) backToMySkills(item.id)
    if (action === 'archive') return
    try { await removeSkillSourceDrafts(workspaceKey, managedDraftKey(kind, item)) }
    catch { setError(`${noun}已删除，但浏览器未能清理本地草稿。`) }
  }

  async function changeFromDirectory(item: ManagedSkill) {
    if (changing) return
    setChanging(true)
    setError('')
    try {
      if (item.deleting) await removeSkill(item, 'delete')
      else {
        await api.restore(item.id, item.workId)
        notifyManagedSkillsChanged(workspaceKey, undefined, kind)
        setMessage(item.name + ' 已恢复，仍为下架状态。')
      }
    } catch (failure) {
      setError(errorText(failure, item.deleting ? '删除失败，请稍后重试。' : `恢复${noun}失败，请稍后重试。`))
      reload()
    } finally { setChanging(false) }
  }

  const editing = editor?.initial?.id === mySkillId && editor?.initial?.workId === skill?.workId ? editor : undefined
  const editorDialog = (editing || closeSidebarEditor) && <SkillEditor initial={editing?.initial} kind={kind} close={closeEditor} onSave={saveSkill} />
  const requestError = directory.error && <p role="alert" className="skill-error">{directory.error}
    <button type="button" className="line-button" onClick={reload}>重试</button></p>
  if (mySkillId !== undefined) return <div className="skill-detail-container" ref={page}>
    {skill && !skill.deleting && detail.data ? <SkillDetail key={managedDraftKey(kind, skill)} workspaceKey={workspaceKey} detail={detail.data} kind={kind}
      edit={() => setEditor({ initial: skill })} remove={action => removeSkill(skill, action)} />
      : <div className="plugin-page">{detail.error ? <p role="alert" className="skill-error">{detail.error}
        <button type="button" className="line-button" onClick={reloadDetail}>重试</button></p> : (detail.loading ? <p role="status">正在读取{noun}…</p>
        : <><h1 tabIndex={-1}>{noun}不存在</h1><p className="skill-empty">此{noun}在当前账号和工作区中不可用。</p>
          <button className="line-button" type="button" onClick={() => backToMySkills(mySkillId)}>返回我的{noun}</button></>)}</div>}
    <span className="skill-live" role="status">{message}</span>
    {editorDialog}
  </div>

  const loadingSkillDirectory = directory.loading && !directory.data
  const showEmptyState = !archived && directory.data?.items.length === 0
  const showHeaderControls = !loadingSkillDirectory && !showEmptyState
  const createButton = <button type="button" className="plugin-add-trigger" aria-haspopup="dialog" onClick={() => setEditor({})}>
    <Plus size={17} aria-hidden="true" />创建{noun}
  </button>

  return <div className="plugin-page my-skills-page" ref={page}>
    <MarketHeader title={archived ? `已归档${noun}` : `我的${noun}`} description={archived ? `恢复后可继续开发，${noun}仍为下架状态。` : `已上架的${noun}归入${noun}市场的官方来源。`}
      icon={plugin ? Puzzle : Box} searchLabel={archived ? `搜索已归档${noun}` : `搜索开发中的${noun}`} showSearch={showHeaderControls} query={query} onSearch={setQuery}>
      <button type="button" className="line-button" disabled={changing} onClick={() => {
        setArchived(!archived); setQuery(''); setError(''); setMessage('')
      }}>{archived ? '返回开发中' : '已归档'}</button>
      {showHeaderControls && !archived && createButton}
    </MarketHeader>
    {requestError}
    {error && <p role="alert" className="skill-error">{error}</p>}
    <span className="skill-live" role="status">{message}</span>
    {visible.length > 0 && <div className="market-card-grid">{visible.map(item => archived || item.deleting
        ? <SkillCard kind={kind} key={item.workId} skill={item} labels={<li>{item.deleting ? '删除中' : '已归档'}</li>}
          actions={<button type="button" className="market-card-link" disabled={changing || directory.loading}
            onClick={() => void changeFromDirectory(item)}>{item.deleting ? '重试删除' : `恢复${noun}`}</button>} />
        : <SkillCard kind={kind} key={item.workId ?? item.id} skill={item} inspect={() => inspect(item.id)} />)}</div>}
    {showEmptyState && <section className="my-skills-empty" aria-labelledby="my-skills-empty-title">
      <span className="my-skills-empty-icon"><PackageOpen size={27} aria-hidden="true" /></span>
      <h2 id="my-skills-empty-title">还没有开发中的{noun}</h2>
      <p>先填写{noun}名称和说明，添加并保存源文件后即可安装。</p>
      {createButton}
    </section>}
    {!showEmptyState && !directory.error && !visible.length && <p className="skill-empty">{directory.loading ? `正在读取${noun}…` : term
      ? `没有匹配的${noun}` : archived ? `还没有已归档的${noun}` : `还没有开发中的${noun}`}</p>}
    {editorDialog}
  </div>
}
