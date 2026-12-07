import { useEffect, useLayoutEffect, useId, useRef, useState, type ChangeEvent, type CSSProperties, type FormEvent, type Ref, type KeyboardEvent } from 'react'
import {
  ArrowUp, Braces, ChevronDown, File, Globe, GraduationCap, Image, Library, MessageSquare, Paperclip, PenLine, Plus, Puzzle,
  Square, Terminal, X,
} from 'lucide-react'
import { attachmentExtensions, attachmentSizeLimit, type HomeOptions, type Turn } from '@agent-server/protocol'
import { api, currentSessionRevision, errorText } from '../../api/client'
import { ContextPicker, type Choice, type PickerKind } from './ContextPicker'
import { projectGlyph, projectLabel } from '../projects/model'
import type { Draft } from './draft'

interface ComposerProps {
  projectBound: boolean
  inputRef?: Ref<HTMLTextAreaElement>
  draft: Draft
  change: (update: (value: Draft) => Draft) => void
  options?: HomeOptions
  optionsLoading: boolean
  optionsError: string
  reloadOptions: () => void
  detail: boolean
  librarySpaceId?: string
  defaultExpert?: string | null
  conversationModel?: string
  modelSelectionEnabled: boolean
  active?: Turn | null
  submitting: boolean
  pending: boolean
  error?: string
  send: () => void
  stop?: () => void
}

export function Composer(props: ComposerProps) {
  const { draft, change, options, detail, active, pending, submitting, error } = props
  const [open, setOpen] = useState(false)
  const [menuBounds, setMenuBounds] = useState<{ height: number; below: boolean }>()
  const previousFocus = useRef<HTMLElement | null>(null)
  const menu = useRef<HTMLDivElement>(null)
  const [picker, setPicker] = useState<PickerKind>()
  const [uploading, setUploading] = useState(false)
  const [contextError, setContextError] = useState('')
  const form = useRef<HTMLFormElement>(null)
  const plus = useRef<HTMLButtonElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const menuId = useId()
  const experts = options?.experts ?? []
  const projects = options?.projects ?? []
  const plugins = options?.plugins ?? []
  const selectedProject = draft.projectId
  const isPersonalProject = !selectedProject || selectedProject === options?.personalProject.id
  const project = isPersonalProject ? options?.personalProject : projects.find((item) => item.id === selectedProject)
  const projectUnavailable = !!options && !!selectedProject && !project
  const ProjectIcon = isPersonalProject ? MessageSquare : projectGlyph(project?.icon)
  const projectName = project ? projectLabel(project.name, isPersonalProject ? 'personal' : 'project') : (isPersonalProject ? '个人聊天'
    : props.optionsLoading ? '正在加载项目…' : '项目不可用')
  const selectedExpert = draft.expertId === undefined ? props.defaultExpert ?? undefined : draft.expertId
  const expertUnavailable = !!options && !!selectedExpert && !experts.some((choice) => choice.id === selectedExpert)
  const models = props.modelSelectionEnabled ? options?.models : undefined
  const providerDefault = models?.find(({ id }) => id === options?.defaultModelId)
  const configuredModel = props.modelSelectionEnabled ? draft.modelId ?? props.conversationModel : undefined
  const selectedModel = configuredModel ?? providerDefault?.id
  const selectedModelName = models?.find(({ id }) => id === selectedModel)?.name
  const modelUnavailable = !!configuredModel && !!models && !selectedModelName
  const modelListUnavailable = props.modelSelectionEnabled && !!options && !models?.length && !modelUnavailable
  const canClearModel = props.modelSelectionEnabled && !!options && !!draft.modelId &&
    (!models || (!models.length && !props.conversationModel))
  const libraryKind = props.librarySpaceId ? 'library-version' : 'library'
  const fileCapability = !props.librarySpaceId && !!options?.capabilities.files
  const libraryCapability = options?.capabilities.library ?? false
  const libraryVersions = options?.capabilities.libraryVersions ?? false
  const pluginCapability = options?.capabilities.plugins ?? false
  const staleContext = !!options && (
    draft.pluginIds.some((id) => !plugins.some((choice) => choice.id === id)) ||
    draft.fileRefs.some(({ kind }) => {
      if (kind === 'attachment') return !fileCapability
      return kind === 'library-version' ? !libraryVersions : !libraryCapability
    })
  )
  const canSend = !props.optionsLoading && !uploading && !projectUnavailable && (pending || (!expertUnavailable && !modelUnavailable && !staleContext &&
    options?.available && !!draft.text.trim()))

  useLayoutEffect(() => {
    if (picker || !previousFocus.current) return
    previousFocus.current.focus({ preventScroll: true })
    previousFocus.current = null
  }, [picker])

  useLayoutEffect(() => {
    if (!open) return
    const updateBounds = () => {
      const box = form.current?.getBoundingClientRect()
      if (!box) return
      const scrollTop = form.current?.closest('.new-scroll')?.getBoundingClientRect().top ?? 0
      const above = box.top - scrollTop - 14
      const below = window.innerHeight - box.bottom - 14
      const placeBelow = above < 118 && below > above
      setMenuBounds({ height: Math.max(40, placeBelow ? below : above), below: placeBelow })
    }
    updateBounds()
    menu.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true })
    window.addEventListener('resize', updateBounds)
    form.current?.closest('.new-scroll')?.addEventListener('scroll', updateBounds)
    return () => {
      window.removeEventListener('resize', updateBounds)
      form.current?.closest('.new-scroll')?.removeEventListener('scroll', updateBounds)
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !form.current?.contains(event.target)) setOpen(false)
    }
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false)
        plus.current?.focus()
      }
    }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('keydown', escape)
    }
  }, [open])

  function pick(kind: PickerKind) {
    previousFocus.current = open ? plus.current : document.activeElement instanceof HTMLElement ? document.activeElement : null
    setOpen(false)
    setContextError('')
    setPicker(kind)
  }

  function choose(value?: Choice) {
    setContextError('')
    if (picker === 'project') change((current) => ({ ...current, projectId: value?.id }))
    if (picker === 'expert') change((current) => ({ ...current, expertId: value?.id }))
    if (picker === 'plugin' && value) change((current) => ({ ...current,
      pluginIds: current.pluginIds.includes(value.id)
        ? current.pluginIds.filter((id) => id !== value.id) : [...current.pluginIds, value.id],
    }))
    if (picker === 'library' && value) {
      const selected = draft.fileRefs.some(({ kind, id }) => kind === libraryKind && id === value.id)
      if (!selected && draft.fileRefs.length >= 4) {
        setContextError('每条消息最多添加 4 个文件')
        return
      }
      change((current) => ({ ...current, fileRefs: selected
        ? current.fileRefs.filter(({ kind, id }) => kind !== libraryKind || id !== value.id)
        : [...current.fileRefs, { ...value, kind: libraryKind }],
      }))
    }
  }

  function continueWithoutExpert() {
    setContextError('')
    change(current => ({ ...current, expertId: detail ? null : undefined }))
  }

  function upload() {
    setOpen(false)
    input.current?.click()
  }

  async function addFiles(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? [])
    event.target.value = ''
    if (!files.length) return
    if (draft.fileRefs.length + files.length > 4) {
      setContextError('每条消息最多添加 4 个文件')
      return
    }
    if (files.some((file) => file.size > attachmentSizeLimit)) {
      setContextError('每个文件最大 32 KiB')
      return
    }
    const revision = currentSessionRevision()
    setContextError('')
    setUploading(true)
    try {
      for (const file of files) {
        const bytes = new Uint8Array(await file.arrayBuffer())
        if (revision !== currentSessionRevision()) return
        const content = btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''))
        const result = await api.upload(file.name, content)
        if (revision !== currentSessionRevision()) return
        change((current) => ({ ...current, fileRefs: [...current.fileRefs, { id: result.id, name: result.name, kind: 'attachment' }] }))
      }
    } catch (failure) {
      setContextError(errorText(failure, '文件上传失败'))
    } finally {
      setUploading(false)
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (canSend && !submitting && !active) {
      setOpen(false)
      props.send()
    }
  }

  function enter(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      event.currentTarget.form?.requestSubmit()
    }
  }

  function contextHint(items: Choice[], id?: string) {
    if (!id) return ''
    return items.find((item) => item.id === id)?.name ?? '已选项不可用'
  }

  const menuItems = [
    { icon: Paperclip, label: '添加照片和文件', hint: '从计算机上传文本文件', disabled: !fileCapability || uploading, click: upload },
    { icon: Library, label: '从资料库添加', hint: '浏览可访问的文件', disabled: !libraryCapability || uploading, click: () => pick('library') },
    { icon: GraduationCap, label: '选择专家', hint: '为本次任务指定专家', disabled: !options, click: () => pick('expert') },
    { icon: Image, label: '创建图像', hint: '', disabled: true },
    { icon: Globe, label: '添加浏览器标签页', hint: '', disabled: true },
    { icon: Globe, label: '网页搜索', hint: '', disabled: true },
    { icon: PenLine, label: '绘图', hint: '', disabled: true },
    { icon: Braces, label: 'GitHub', hint: '', disabled: true },
    { icon: Globe, label: 'Chrome', hint: '', disabled: true },
    { icon: Terminal, label: 'Gmail', hint: '', disabled: true },
    { icon: Puzzle, label: 'Template Creator', hint: '', disabled: true },
  ]

  return <div className="work-composer">
    <form className="composer" ref={form} onSubmit={submit}>
      {open && <div className="composer-menu" id={menuId} aria-label="工具与附件" ref={menu}
        data-below={menuBounds?.below}
        style={{ '--composer-menu-space': menuBounds ? menuBounds.height + 'px' : undefined } as CSSProperties}>
        {menuItems.map(({ icon: Icon, label, hint, disabled, click }) => <button key={label} className="composer-menu-item"
          type="button" disabled={disabled} onClick={click}>
          <Icon size={17} /><span>{label}</span>{hint && <small>{hint}</small>}
        </button>)}
      </div>}
      {!!draft.fileRefs.length && <div className="attachment-list">
        {draft.fileRefs.map((file) => <span key={file.kind + file.id} className="attachment-chip">
          <File size={15} /><span>{file.name}</span>
          <button className="icon-button" type="button" aria-label={'移除 ' + file.name}
            onClick={() => change((current) => ({
              ...current, fileRefs: current.fileRefs.filter(({ kind, id }) => kind !== file.kind || id !== file.id),
            }))}><X size={14} /></button>
        </span>)}
      </div>}
      <textarea ref={props.inputRef} value={draft.text} onChange={(event) => {
        const text = event.target.value
        change((current) => ({ ...current, text }))
      }} onKeyDown={enter} rows={detail ? 2 : 3} maxLength={40000}
        placeholder={props.librarySpaceId ? '在此资料空间提问…' : detail ? '继续和 Codex 一起工作…' : '交给 Codex 一项工作…'}
        aria-label={props.librarySpaceId || detail ? '输入消息' : '输入工作任务'} />
      <div className="composer-controls">
        <button type="button" className={'icon-button plus' + (open ? ' selected' : '')} ref={plus}
          onClick={() => props.librarySpaceId ? pick('library') : setOpen((value) => !value)}
          disabled={!!props.librarySpaceId && !libraryCapability}
          aria-label={props.librarySpaceId ? '添加聊天资料' : '添加工具与附件'}
          title={props.librarySpaceId ? '添加聊天资料' : '添加工具与附件'}
          aria-expanded={open} aria-controls={open ? menuId : undefined}><Plus size={23} /></button>
        {detail && (selectedExpert || draft.expertId === null) && <button type="button" className="context-button selected-expert"
          onClick={() => pick('expert')}><GraduationCap size={17} />{selectedExpert ? contextHint(experts, selectedExpert) : '本轮不使用专家'}</button>}
        <span className="composer-spacer" />
        {uploading && <small role="status">正在上传</small>}
        {props.modelSelectionEnabled && options?.simulatedExecution && <small className="execution-mode">模拟执行</small>}
        {models?.length ? <label className="provider-label model-picker">
          <Terminal className="model-picker-icon" size={15} aria-hidden="true" />
          <select aria-label="选择模型" title={selectedModelName ?? configuredModel}
            value={selectedModel ?? ''} disabled={submitting}
            onChange={(event) => {
              const modelId = event.target.value || undefined
              change((current) => ({ ...current, modelId }))
            }}>
            {!props.conversationModel && !providerDefault && <option value="">默认模型</option>}
            {modelUnavailable && <option value={configuredModel} disabled>{configuredModel}（不可用）</option>}
            {models.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select>
          <ChevronDown className="model-picker-arrow" size={13} aria-hidden="true" />
        </label> : <span className="provider-label">
          <Terminal size={15} aria-hidden="true" /><span>{configuredModel ?? 'Codex'}</span>
        </span>}
        {active ? <button type="button" className="send-button" aria-label="停止生成" title="停止生成"
          disabled={active.status === 'stopping' || submitting} onClick={props.stop}>
          <Square size={15} fill="currentColor" />
        </button> : <button type="submit" className="send-button" aria-label="发送" title="发送"
          disabled={!canSend || submitting}><ArrowUp size={21} /></button>}
      </div>
      <input ref={input} type="file" hidden tabIndex={-1} multiple
        accept={attachmentExtensions.join(',')}
        onChange={(event) => void addFiles(event)} />
    </form>
    {!detail && !props.librarySpaceId && <div className="context-bar" aria-label="工作上下文">
      <button type="button" className="context-button" onClick={() => pick('project')} disabled={!options || props.projectBound}
        title={props.projectBound ? '会话将创建在此项目中' : '选择项目'}>
        <ProjectIcon size={17} aria-hidden="true" /><span>{projectName}</span>
      </button>
      <button type="button" className="context-button" onClick={() => pick('expert')} disabled={!options}>
        <GraduationCap size={18} /><span>{contextHint(experts, selectedExpert ?? undefined) || '专家'}</span>
      </button>
      <button type="button" className="context-button" onClick={fileCapability ? upload : () => pick('library')}
        disabled={uploading || !fileCapability && !libraryCapability}><File size={17} />文件</button>
      <button type="button" className="context-button" onClick={() => pick('plugin')} disabled={!pluginCapability}>
        <Puzzle size={17} /><span>{draft.pluginIds.length ? '插件 · ' + draft.pluginIds.length : '插件'}</span>
      </button>
    </div>}
    {expertUnavailable && <div className="composer-note" role="alert">
      所选专家已停用或当前不可用。{' '}
      <button className="text-button" type="button" onClick={() => pick('expert')}>换用其他专家</button>{' '}
      <button className="text-button" type="button" onClick={continueWithoutExpert}>本轮不使用专家</button>
    </div>}
    {modelUnavailable && <p className="composer-note" role="alert">
      {models?.length ? '所选模型已不可用，请重新选择。' : '所选模型已不可用，列表暂无可选模型。'}
      {!models?.length && <>{' '}<button className="text-button" type="button" onClick={props.reloadOptions}>刷新模型列表</button></>}
    </p>}
    {(modelListUnavailable || canClearModel) && <p className="composer-note" role="status">
      {modelListUnavailable && <>{models ? '暂无可选模型。' : '暂时无法获取模型列表。'}{' '}
        <button className="text-button" type="button" onClick={props.reloadOptions}>刷新模型列表</button>{' '}
      </>}
      {canClearModel && <button className="text-button" type="button" onClick={() => change((current) => ({ ...current, modelId: undefined }))}>
        使用当前默认模型
      </button>}
    </p>}
    {projectUnavailable && <p className="composer-note" role="alert">
      所选项目已不可用，草稿已保留。{props.projectBound ? '请新建聊天。' : '请重新选择聊天归属。'}
    </p>}
    {staleContext && <p className="composer-note" role="alert">所选上下文已不可用，请调整后再发送。</p>}
    {(contextError || error) && <p className="composer-note" role="alert">{contextError || error}</p>}
    {props.optionsError && <p className="composer-note" role="alert">{props.optionsError}{' '}
      <button className="text-button" type="button" onClick={props.reloadOptions}>重试</button></p>}
    {!props.optionsError && options && !options.available && <p className="composer-note" role="status">Codex 当前不可用。</p>}
    {pending && !submitting && <div className="pending-submission">
      <button type="button" className="text-button" onClick={props.send} disabled={!!active}>确认原提交结果</button>
      <small>你可以继续编辑草稿。</small>
    </div>}
    {picker && <ContextPicker kind={picker} close={() => setPicker(undefined)} choose={choose} librarySpaceId={props.librarySpaceId}
      expertOverride={draft.expertId} withoutExpert={detail ? continueWithoutExpert : undefined}
      items={picker === 'project' ? projects : picker === 'expert' ? experts : plugins} personalProject={options?.personalProject}
      selected={picker === 'project' ? (selectedProject ? [selectedProject] : []) : picker === 'expert'
        ? (draft.expertId ? [draft.expertId] : []) : picker === 'plugin' ? draft.pluginIds
          : draft.fileRefs.filter(({ kind }) => kind === libraryKind).map(({ id }) => id)} />}
  </div>
}
