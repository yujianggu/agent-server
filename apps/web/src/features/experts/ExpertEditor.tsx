import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { expertInputSchema, type Expert, type ExpertCapabilities, type ExpertFolder, type ExpertInput, type ExpertUpdate } from '@agent-server/protocol'
import { ApiError, currentSessionRevision, errorText } from '../../api/client'
import { Modal } from '../../app/Modal'
import { expertApi } from './api'
import { ExpertBindings } from './ExpertBindings'

const maxLength = { name: 80, code: 48, description: 1000, instruction: 20_000 }
const validationMessage = {
  name: '请填写 1 至 80 字的名称。',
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

export function ExpertEditor({ expert, folders, defaultFolderId, capabilities, capabilityError, retryCapabilities, close, saved }: {
  expert?: Expert
  folders: ExpertFolder[]
  defaultFolderId?: string
  capabilities?: ExpertCapabilities
  capabilityError?: string
  retryCapabilities: () => void
  close: () => void
  saved: (expert: Expert) => void
}) {
  const fieldId = useId()
  const nameInput = useRef<HTMLInputElement>(null)
  const [form, setForm] = useState(() => ({
    name: expert?.name ?? '', code: expert?.code ?? '', description: expert?.description ?? '',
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

  function change<T extends Field>(field: T, value: typeof form[T]) {
    setForm((previous) => ({ ...previous, [field]: value }))
    if (error?.field === field) setError(undefined)
  }

  function update(input: ExpertInput, existing: Expert) {
    const { name, description = '', instruction, skillIds = [], pluginIds = [], folderId = null } = input
    const skills = bindingUpdate(existing.skillIds, skillIds)
    const plugins = bindingUpdate(existing.pluginIds, pluginIds)
    const patch: ExpertUpdate = {
      ...(name === existing.name ? {} : { name }),
      ...(description === existing.description ? {} : { description }),
      ...(folderId === existing.folderId ? {} : { folderId }),
      ...(instruction === existing.instruction ? {} : { instruction }),
      ...(skills === undefined ? {} : { skillIds: skills }),
      ...(plugins === undefined ? {} : { pluginIds: plugins }),
    }
    return Object.keys(patch).length ? expertApi.update(existing.id, patch) : Promise.resolve(existing)
  }

  function create(input: ExpertInput) {
    const body = JSON.stringify(input)
    const key = body === attempt.current?.body ? attempt.current.key : crypto.randomUUID()
    attempt.current = { body, key }
    return expertApi.create(input, key)
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (mutation.current) return
    const parsed = expertInputSchema.safeParse(form)
    if (!parsed.success) {
      const field = parsed.error.issues[0]?.path[0]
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
      const updated = await (expert ? update(parsed.data, expert) : create(parsed.data))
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

  function props(field: keyof typeof maxLength) {
    return {
      id: fieldId + field, value: form[field], maxLength: maxLength[field],
      onChange: (event: { target: { value: string } }) => change(field, event.target.value),
      'aria-invalid': error?.field === field || undefined,
      'aria-describedby': error?.field === field ? fieldId + 'error' : undefined,
    }
  }

  const loading = !capabilities && !capabilityError
  const bindings = { busy, loading, failed: !!capabilityError }
  return <Modal className="expert-editor" title={expert ? '编辑专家' : '新增专家'} close={close} dismissible={!busy}>
    <form onSubmit={(event) => void submit(event)}>
      <fieldset className="expert-form-controls" disabled={busy}>
        <div className="expert-editor-fields">
          <div className="expert-field">
            <label htmlFor={fieldId + 'name'}>名称</label>
            <input {...props('name')} placeholder="专家名称" ref={nameInput} required />
          </div>
          <div className="expert-field">
            <label htmlFor={fieldId + 'code'}>代号</label>
            <input {...props('code')} placeholder="例如 quality-case" readOnly={!!expert} required />
          </div>
          <div className="expert-field">
            <label htmlFor={fieldId + 'description'}>描述</label>
            <textarea {...props('description')} placeholder="说明专家的职责和适用场景" rows={3} />
          </div>
          <div className="expert-field">
            <label htmlFor={fieldId + 'folderId'}>业务分类</label>
            <select id={fieldId + 'folderId'} value={form.folderId ?? ''}
              onChange={event => change('folderId', event.target.value || null)}
              aria-invalid={error?.field === 'folderId' || undefined}
              aria-describedby={error?.field === 'folderId' ? fieldId + 'error' : undefined}>
              <option value="">未分类</option>
              {form.folderId && !folders.some(folder => folder.id === form.folderId)
                && <option value={form.folderId}>{expert?.category || '当前分类'}</option>}
              {folders.map(folder => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
            </select>
          </div>
          <ExpertBindings kind="技能" options={capabilities?.skills} value={form.skillIds} change={(ids) => change('skillIds', ids)} {...bindings} />
          <ExpertBindings kind="插件" options={capabilities?.plugins} value={form.pluginIds} change={(ids) => change('pluginIds', ids)} {...bindings} />
          {capabilityError && <p className="expert-capabilities-error" role="status">{capabilityError}{' '}
            <button type="button" className="text-button" onClick={retryCapabilities}>重试</button></p>}
        </div>
        <div className="expert-field expert-instruction">
          <label htmlFor={fieldId + 'instruction'}>专家指令</label>
          <textarea {...props('instruction')} placeholder="填写专家应遵循的规则、流程及输出要求" rows={15} required />
        </div>
      </fieldset>
      {error && <p id={fieldId + 'error'} className="expert-error" role="alert">{error.text}</p>}
      <div className="modal-footer expert-actions">
        <button type="button" className="expert-button" onClick={close} disabled={busy}>取消</button>
        <button type="submit" className="expert-button solid-button" disabled={busy}>{busy ? '正在保存…' : expert ? '保存' : '创建'}</button>
      </div>
    </form>
  </Modal>
}
