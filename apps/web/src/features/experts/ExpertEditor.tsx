import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { defaultExpertIcon, expertInputSchema, expertUpdateSchema, type Expert, type ExpertCapabilities, type ExpertFolder, type ExpertInput, type ExpertUpdate } from '@agent-server/protocol'
import { ApiError, currentSessionRevision, errorText } from '../../api/client'
import { Modal } from '../../app/Modal'
import { expertApi } from './api'
import { ExpertBasicFields } from './ExpertBasicFields'
import { ExpertBindings } from './ExpertBindings'
import type { ExpertTab } from './model'

const validationMessage = {
  name: '请填写 1 至 80 字的名称。',
  icon: '请选择有效的专家图标。',
  code: '代号须为 2 至 48 个字符，以字母开头，可使用字母、数字、单个连字符或下划线。',
  description: '描述最多 1000 字。',
  instruction: '请填写专家指令，最多 20,000 字。',
  skillIds: '请选择最多 20 项技能。',
  pluginIds: '请选择最多 20 项插件。',
  folderId: '请选择有效的业务分类。',
} as const

type Field = keyof typeof validationMessage

function bindingUpdate(previous: readonly string[], next: string[]) {
  return previous.length === next.length && previous.every((id) => next.includes(id)) ? undefined : next
}

export function ExpertEditor({ expert, tab, folders, defaultFolderId, capabilities, capabilityError, retryCapabilities, close, saved, inline = false }: {
  expert?: Expert
  tab: ExpertTab
  folders: ExpertFolder[]
  defaultFolderId?: string
  capabilities?: ExpertCapabilities
  capabilityError?: string
  retryCapabilities: () => void
  close: () => void
  saved: (expert: Expert) => void
  inline?: boolean
}) {
  const editingBindings = !!expert && tab === 'bindings'
  const showBindings = !expert || editingBindings
  const fieldId = useId()
  const nameInput = useRef<HTMLInputElement>(null)
  const [form, setForm] = useState(() => ({
    name: expert?.name ?? '', icon: expert?.icon ?? defaultExpertIcon, code: expert?.code ?? '', description: expert?.description ?? '',
    instruction: expert?.instruction ?? '',
    folderId: expert ? expert.folderId : defaultFolderId ?? null,
    skillIds: expert?.skillIds ?? [], pluginIds: expert?.pluginIds ?? [],
  }))
  const [error, setError] = useState<{ text: string; field?: Field }>()
  const [busy, setBusy] = useState(false)
  const attempt = useRef<{ body: string; key: string }>(undefined)
  const mutation = useRef(false)

  useEffect(() => { nameInput.current?.focus() }, [])

  useEffect(() => {
    if (!busy && error?.field) document.getElementById(fieldId + error.field)?.focus()
  }, [busy, error, fieldId])

  function change(patch: Partial<typeof form>) {
    setForm(previous => ({ ...previous, ...patch }))
    if (error?.field && Object.hasOwn(patch, error.field)) setError(undefined)
  }

  function changes(existing: Expert): ExpertUpdate {
    if (editingBindings) {
      return {
        skillIds: bindingUpdate(existing.skillIds, form.skillIds),
        pluginIds: bindingUpdate(existing.pluginIds, form.pluginIds),
      }
    }
    return {
      name: form.name === existing.name ? undefined : form.name,
      icon: form.icon === existing.icon ? undefined : form.icon,
      description: form.description === existing.description ? undefined : form.description,
      folderId: form.folderId === existing.folderId ? undefined : form.folderId,
      instruction: form.instruction === existing.instruction ? undefined : form.instruction,
    }
  }

  function create(input: ExpertInput) {
    const body = JSON.stringify(input)
    const key = body === attempt.current?.body ? attempt.current.key : crypto.randomUUID()
    attempt.current = { body, key }
    return expertApi.create(input, key)
  }

  function prepareSave() {
    if (!expert) {
      const parsed = expertInputSchema.safeParse(form)
      return parsed.success ? { save: () => create(parsed.data) } : { error: parsed.error }
    }
    const patch = changes(expert)
    if (Object.values(patch).every(value => value === undefined)) return
    const parsed = expertUpdateSchema.safeParse(patch)
    return parsed.success ? { save: () => expertApi.update(expert.id, parsed.data) } : { error: parsed.error }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (mutation.current) return
    const request = prepareSave()
    if (!request) {
      close()
      return
    }
    if (request.error) {
      const field = request.error.issues[0]?.path[0]
      if (typeof field === 'string' && Object.hasOwn(validationMessage, field)) {
        setError({ field: field as Field, text: validationMessage[field as Field] })
      } else setError({ text: '请检查填写的专家配置。' })
      return
    }

    const revision = currentSessionRevision()
    mutation.current = true
    setBusy(true)
    setError(undefined)
    try {
      const updated = await request.save()
      if (revision === currentSessionRevision()) saved(updated)
    } catch (failure) {
      if (revision !== currentSessionRevision()) return
      if (failure instanceof ApiError && failure.code === 'EXPERT_CODE_TAKEN') setError({ field: 'code', text: failure.message })
      else setError({ text: errorText(failure, expert ? '保存专家失败，请重试' : '创建专家失败，请重试') })
    } finally {
      mutation.current = false
      setBusy(false)
    }
  }

  const loading = !capabilities && !capabilityError
  const bindings = { busy, loading, failed: !!capabilityError }
  const title = !expert ? '新增专家' : editingBindings ? '编辑技能与插件' : '编辑基本信息'
  const bindingFields = showBindings && <>
    <ExpertBindings kind="技能" options={capabilities?.skills} value={form.skillIds} change={skillIds => change({ skillIds })} {...bindings} />
    <ExpertBindings kind="插件" options={capabilities?.plugins} value={form.pluginIds} change={pluginIds => change({ pluginIds })} {...bindings} />
    {capabilityError && <p className="expert-capabilities-error" role="status">{capabilityError}{' '}
      <button type="button" className="text-button" onClick={retryCapabilities}>重试</button></p>}
  </>
  const content = (
    <form className={inline ? 'expert-inline-editor' : undefined} aria-label={inline ? title : undefined} onSubmit={submit}>
      <fieldset className="expert-form-controls" disabled={busy}>
        {editingBindings ? <div className="expert-editor-fields">{bindingFields}</div>
          : <ExpertBasicFields values={form} folders={folders} categoryName={expert?.category}
            editing={{ fieldId, errorField: error?.field, nameInput, busy, codeReadOnly: !!expert, change }}>
            {bindingFields}
          </ExpertBasicFields>}
      </fieldset>
      {error && <p id={fieldId + 'error'} className="expert-error" role="alert">{error.text}</p>}
      <div className="modal-footer expert-actions">
        <button type="button" className="expert-button" onClick={close} disabled={busy}>取消</button>
        <button type="submit" className="expert-button solid-button" disabled={busy}>{busy ? '正在保存…' : expert ? '保存' : '创建'}</button>
      </div>
    </form>
  )
  return inline ? content : <Modal className={editingBindings ? 'expert-editor expert-binding-editor' : 'expert-editor'}
    title={title} close={close} dismissible={!busy}>{content}</Modal>
}
