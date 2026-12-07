import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Box, Plus } from 'lucide-react'
import { managedSkillIdSchema, type ManagedSkill, type ManagedSkillCreateInput } from '@agent-server/protocol'
import { ApiError } from '../../api/client'
import { useProjectRequest } from '../projects/queries'
import { MarketHeader } from './MarketHeader'
import { SkillDetail } from './SkillDetail'
import { SkillEditor } from './SkillEditor'
import { InstalledSkillsWorkspace } from './InstalledSkillsWorkspace'
import { managedSkillsApi } from './managed-skills-api'
import { notifyManagedSkillsChanged, useManagedSkillUpdates } from './managed-skill-events'
import { removeSkillSourceDrafts } from './useSkillSourceDrafts'
import type { Plugin } from './catalog'
import { SkillRow } from './SkillRow'
import './skills.css'

interface WorkspaceProps {
  workspaceKey: string; plugins: Plugin[]; developing: boolean; closeSidebarEditor?: () => void
  mySkillId?: string; openMySkill: (id: string) => void; backToMySkills: (id: string) => void
}

export function SkillsWorkspace(props: WorkspaceProps) {
  return props.developing ? <MySkillsWorkspace {...props} />
    : <InstalledSkillsWorkspace workspaceKey={props.workspaceKey} plugins={props.plugins} />
}

function MySkillsWorkspace({ workspaceKey, closeSidebarEditor, mySkillId, openMySkill, backToMySkills }: WorkspaceProps) {
  const [query, setQuery] = useState('')
  const [editor, setEditor] = useState<{ initial?: ManagedSkill }>()
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const directory = useProjectRequest(managedSkillsApi.mine, '无法读取我的技能。', 0, mySkillId === undefined)
  const { reload } = directory
  const loadDetail = useCallback(async (signal: AbortSignal) => {
    if (!mySkillId || !managedSkillIdSchema.safeParse(mySkillId).success) return null
    try { return await managedSkillsApi.detail(mySkillId, signal) }
    catch (failure) { if (failure instanceof ApiError && failure.status === 404) return null; throw failure }
  }, [mySkillId])
  const detail = useProjectRequest(loadDetail, '无法读取技能详情。', 0, mySkillId !== undefined)
  const { reload: reloadDetail } = detail
  useManagedSkillUpdates(workspaceKey, useCallback(change => {
    if (change.kind === 'directory') {
      if (mySkillId === undefined) reload()
      else reloadDetail()
    }
  }, [mySkillId, reload, reloadDetail]))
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
  }, [mySkillId, skill?.id])

  useEffect(() => {
    setEditor(current => current?.initial?.id === mySkillId ? current : undefined)
  }, [mySkillId])

  function inspect(id: string) {
    returnTo.current = { id, scrollTop: page.current?.closest('main')?.scrollTop ?? 0 }
    openMySkill(id)
  }

  async function saveSkill({ id, ...metadata }: ManagedSkillCreateInput) {
    const editing = !!editor?.initial
    if (editing) await managedSkillsApi.update(id, metadata)
    else await managedSkillsApi.create({ id, ...metadata })
    notifyManagedSkillsChanged(workspaceKey)
    setMessage(metadata.name + ' 已保存')
    closeEditor()
    if (!editing) { setQuery(''); inspect(id) }
  }

  async function removeSkill(id: string) {
    await managedSkillsApi.remove(id)
    notifyManagedSkillsChanged(workspaceKey)
    backToMySkills(id)
    try { await removeSkillSourceDrafts(workspaceKey, id) }
    catch { setError('技能已删除，但浏览器未能清理本地草稿。') }
  }

  const editing = editor?.initial?.id === mySkillId ? editor : undefined
  const editorDialog = (editing || closeSidebarEditor) && <SkillEditor initial={editing?.initial} close={closeEditor} onSave={saveSkill} />
  const requestError = directory.error && <p role="alert" className="skill-error">{directory.error}
    <button type="button" className="line-button" onClick={reload}>重试</button></p>
  if (mySkillId !== undefined) return <div className="skill-detail-container" ref={page}>
    {skill && detail.data ? <SkillDetail key={skill.id} workspaceKey={workspaceKey} detail={detail.data}
      edit={() => setEditor({ initial: skill })} remove={() => removeSkill(skill.id)} />
      : <div className="plugin-page">{detail.error ? <p role="alert" className="skill-error">{detail.error}
        <button type="button" className="line-button" onClick={reloadDetail}>重试</button></p> : (detail.loading ? <p role="status">正在读取技能…</p>
        : <><h1 tabIndex={-1}>技能不存在</h1><p className="skill-empty">此技能在当前账号和工作区中不可用。</p>
          <button className="line-button" type="button" onClick={() => backToMySkills(mySkillId)}>返回我的技能</button></>)}</div>}
    <span className="skill-live" role="status">{message}</span>
    {editorDialog}
  </div>

  return <div className="plugin-page" ref={page}>
    <MarketHeader title="我的技能" icon={Box} searchLabel="搜索开发中的技能" query={query} onSearch={setQuery}>
      <button type="button" className="plugin-add-trigger" onClick={() => setEditor({})}>
        <Plus size={17} aria-hidden="true" />创建技能
      </button>
    </MarketHeader>
    {requestError}
    {error && <p role="alert" className="skill-error">{error}</p>}
    <span className="skill-live" role="status">{message}</span>
    <div className="skills-grid">{visible.map(item => <SkillRow key={item.id} skill={item} inspect={() => inspect(item.id)} />)}</div>
    {!directory.error && !visible.length && <p className="skill-empty">{directory.loading ? '正在读取技能…' : term ? '没有匹配的技能' : '还没有开发中的技能'}</p>}
    {editorDialog}
  </div>
}
