import { useEffect, useRef, useState } from 'react'
import { Check, File, Folder, GraduationCap, MessageSquare, Puzzle, Search } from 'lucide-react'
import { api, errorText } from '../../api/client'
import { Modal } from '../../app/Modal'
import { projectGlyph, projectLabel } from '../projects/model'

export type PickerKind = 'project' | 'expert' | 'plugin' | 'library'
export type Choice = { id: string; name: string; icon?: string }

const pickerTitle = { project: '选择项目', expert: '选择专家', plugin: '选择插件', library: '从资料库添加' }
const pickerIcon = { project: Folder, expert: GraduationCap, plugin: Puzzle, library: File }

export function ContextPicker({ kind, close, items = [], selected, choose, personalProject, librarySpaceId, expertOverride, withoutExpert }: {
  kind: PickerKind
  close: () => void
  items?: Choice[]
  selected: string[]
  choose: (value?: Choice) => void
  personalProject?: Choice
  librarySpaceId?: string
  expertOverride?: string | null
  withoutExpert?: () => void
}) {
  const [query, setQuery] = useState('')
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => { input.current?.focus() }, [])

  const Icon = pickerIcon[kind]
  const term = query.trim().toLowerCase()
  const options = items.filter((item) => item.name.toLowerCase().includes(term))
  const personalOption = kind === 'project' && personalProject?.name.toLowerCase().includes(term) ? personalProject : undefined
  const chooseOne = (value?: Choice) => {
    choose(value)
    if (kind === 'project' || kind === 'expert') close()
  }

  return <Modal title={kind === 'library' && librarySpaceId ? '从当前资料空间添加' : pickerTitle[kind]} close={close}>
    <label className="search-field">
      <Search size={18} />
      <input ref={input} value={query} onChange={(event) => setQuery(event.target.value)}
        aria-label="筛选列表" placeholder="搜索" maxLength={200} />
    </label>
    <div className="dialog-results">
      {kind === 'library' ? <LibraryChoices query={query} selected={selected} choose={chooseOne} spaceId={librarySpaceId} /> : <>
        {personalOption && <ChoiceButton icon={MessageSquare} active={!selected.length || selected.includes(personalOption.id)}
          label={personalOption.name} onClick={() => chooseOne()} />}
        {kind === 'expert' && !query && <ChoiceButton icon={Icon}
          active={expertOverride === undefined} label="使用默认专家设置" onClick={() => chooseOne()} />}
        {kind === 'expert' && !query && withoutExpert && <ChoiceButton icon={Icon} active={expertOverride === null}
          label="本轮不使用专家" onClick={() => { withoutExpert(); close() }} />}
        {options.map((item) => <ChoiceButton key={item.id} icon={kind === 'project' ? projectGlyph(item.icon) : Icon} active={selected.includes(item.id)}
          label={kind === 'project' ? projectLabel(item.name, 'project') : item.name} onClick={() => chooseOne(item)} />)}
        {!options.length && !personalOption && <p className="dialog-status">{term ? '没有匹配的选项' : '暂无可用选项'}</p>}
      </>}
    </div>
    {(kind === 'plugin' || kind === 'library') && <div className="modal-footer">
      <button className="solid-button" type="button" onClick={close}>完成</button>
    </div>}
  </Modal>
}

function ChoiceButton({ icon: Icon, label, active, onClick }: {
  icon: typeof Folder
  label: string
  active: boolean
  onClick: () => void
}) {
  return <button className="dialog-option" type="button" aria-pressed={active} onClick={onClick}>
    <Icon size={18} /><span>{label}</span>{active && <Check size={17} />}
  </button>
}

function readLibraryChoices(query: string, cursor?: string, signal?: AbortSignal, spaceId?: string) {
  return spaceId ? api.libraryVersions(spaceId, query.trim(), cursor, signal) : api.library(query.trim(), cursor, signal)
}

function LibraryChoices({ query, choose, selected, spaceId }: {
  query: string
  selected: string[]
  choose: (value: Choice) => void
  spaceId?: string
}) {
  const [result, setResult] = useState<{ items: Choice[]; nextCursor: string | null }>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const currentSearch = useRef<AbortController | undefined>(undefined)

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    currentSearch.current = controller
    setLoading(true)
    setError('')
    const timer = setTimeout(() => {
      readLibraryChoices(query, undefined, signal, spaceId).then(
        (page) => { if (!signal.aborted) setResult(page) },
        (failure: unknown) => { if (!signal.aborted) setError(errorText(failure, '资料加载失败')) },
      ).finally(() => { if (!signal.aborted) setLoading(false) })
    }, 200)
    return () => { controller.abort(); clearTimeout(timer) }
  }, [query, retry, spaceId])

  async function loadMore() {
    if (!result?.nextCursor) return
    const cursor = result.nextCursor
    const signal = currentSearch.current?.signal
    setLoading(true)
    try {
      const page = await readLibraryChoices(query, cursor, signal, spaceId)
      if (signal?.aborted) return
      setResult((current) => current?.nextCursor === cursor
        ? { items: [...current.items, ...page.items], nextCursor: page.nextCursor } : current)
    } catch (failure) {
      if (!signal?.aborted) setError(errorText(failure, '资料加载失败'))
    } finally {
      if (!signal?.aborted) setLoading(false)
    }
  }

  if (loading) return <p className="dialog-status" role="status">正在加载资料…</p>
  if (error) return <p className="dialog-status" role="alert">{error} <button className="text-button" type="button"
    onClick={() => setRetry((value) => value + 1)}>重试</button></p>
  return <>
    {result?.items.map((item) => <ChoiceButton key={item.id} icon={File} active={selected.includes(item.id)}
      label={item.name} onClick={() => choose(item)} />)}
    {!result?.items.length && <p className="dialog-status">没有找到文件</p>}
    {result?.nextCursor && <button type="button" className="text-button"
      onClick={() => void loadMore()}>加载更多</button>}
  </>
}
