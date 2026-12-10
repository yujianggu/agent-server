import { useId, useRef, useState, type FormEvent, type Ref } from 'react'
import {
  createDataDictionarySchema,
  createDataDictionaryValueSchema,
  dataDictionaryDocumentSchema,
  directoryIcons,
  updateDataDictionarySchema,
  updateDataDictionaryValueSchema,
  type DataDictionaryDetail,
  type DataDictionaryDocument,
  type DataDictionaryImportPreview,
  type DirectoryIcon,
} from '@agent-server/protocol'
import { ApiError, currentSessionRevision, errorText } from '../../api/client'
import { directoryIconOptions } from '../../app/directory-icons'
import { Modal } from '../../app/Modal'
import { dictionaryApi } from './dictionary-api'

type DictionaryValue = DataDictionaryDetail['values'][number]
type DialogActions = { close: () => void; saved: (dictionary: DataDictionaryDetail) => void }
type DictionaryStructure = DataDictionaryDetail['structure']

const pickerIcons: readonly DirectoryIcon[] = [
  'folder', 'book', 'layers', 'database', 'workflow', 'code', 'chart', 'target', 'compass', 'globe',
]

const structureLabels = { flat: '一层结构', two_level: '两层结构' } as const
const editDrawerClass = 'admin-drawer dictionary-edit-drawer'
const fieldNames: Record<string, string> = {
  code: '编码', name: '名称', description: '描述', icon: '图标', structure: '字典结构',
  sortOrder: '排序', valueJson: '配置值',
}

function valueOf(data: FormData, name: string) {
  return String(data.get(name) ?? '').trim()
}

function fieldError(issues: readonly { path: readonly PropertyKey[] }[]) {
  const label = fieldNames[String(issues[0]?.path[0] ?? '')]
  return label ? `请检查「${label}」的填写格式。` : '请检查表单填写格式。'
}

function useDictionaryOperation(fallback: string) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const running = useRef(false)

  async function run<T>(operation: () => Promise<T>, done: (value: T) => void) {
    if (running.current) return
    const session = currentSessionRevision()
    running.current = true
    setError('')
    setBusy(true)
    try {
      const result = await operation()
      if (currentSessionRevision() === session) done(result)
    } catch (failure) {
      if (currentSessionRevision() === session) setError(errorText(failure, fallback))
    } finally {
      running.current = false
      setBusy(false)
    }
  }

  return { busy, error, setError, run }
}

function FormError({ message }: { message: string }) {
  return message ? <p className="dictionary-error" role="alert">{message}</p> : null
}

function FormActions({ close, busy, label, busyLabel = '正在保存…', cancelLabel = '取消', danger = false, cancelRef }: {
  close: () => void; busy: boolean; label: string; busyLabel?: string; cancelLabel?: string; danger?: boolean
  cancelRef?: Ref<HTMLButtonElement>
}) {
  return <footer className="modal-footer dictionary-form-actions">
    <button ref={cancelRef} type="button" className="dictionary-button" disabled={busy} onClick={close}>{cancelLabel}</button>
    <button type="submit" className={danger ? 'solid-button dictionary-danger-button' : 'solid-button'} disabled={busy}>
      {busy ? busyLabel : label}
    </button>
  </footer>
}

function DictionaryEnabledField({ label, enabled, change }: { label: string; enabled: boolean; change: (enabled: boolean) => void }) {
  return <div className="dictionary-form-group">
    <span>状态</span>
    <label className="dictionary-switch">
      <input type="checkbox" role="switch" aria-label={label} checked={enabled} onChange={event => change(event.target.checked)} />
      <span className="dictionary-switch-track" aria-hidden="true" />
      <span aria-hidden="true">{enabled ? '启用' : '停用'}</span>
    </label>
  </div>
}

export function DictionaryTypeDialog({ dictionary, close, saved }: DialogActions & { dictionary?: DataDictionaryDetail }) {
  const [structure, setStructure] = useState<DictionaryStructure>(dictionary?.structure ?? 'flat')
  const [enabled, setEnabled] = useState(dictionary?.enabled ?? true)
  const { busy, error, setError, run } = useDictionaryOperation('无法保存字典类型。')
  const codeHint = useId()
  const initialIcon = directoryIcons.find(option => option === dictionary?.icon) ?? 'folder'
  const choices = pickerIcons.includes(initialIcon) ? pickerIcons : [...pickerIcons, initialIcon]

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const values = {
      name: valueOf(data, 'name'), icon: valueOf(data, 'icon'), description: valueOf(data, 'description') || null, enabled,
    }
    if (dictionary) {
      const parsed = updateDataDictionarySchema.safeParse(values)
      if (!parsed.success) return setError(fieldError(parsed.error.issues))
      void run(() => dictionaryApi.updateType(dictionary.code, parsed.data), saved)
      return
    }
    const parsed = createDataDictionarySchema.safeParse({ ...values, code: valueOf(data, 'code'), structure })
    if (!parsed.success) return setError(fieldError(parsed.error.issues))
    void run(() => dictionaryApi.createType(parsed.data), saved)
  }

  return <Modal title={dictionary ? '编辑字典类型' : '新增字典类型'} close={close}
    dismissible={!busy} className={dictionary ? editDrawerClass : 'dictionary-modal dictionary-type-modal'}>
    <form className="dictionary-form" onSubmit={submit}>
      <fieldset className="dictionary-type-fields" disabled={busy}>
        <label className="dictionary-form-field">字典编码
          <input name="code" required maxLength={64} readOnly={Boolean(dictionary)} defaultValue={dictionary?.code}
            aria-describedby={codeHint} placeholder="如 SKILL_MARKET_CATEGORY" autoFocus={!dictionary} />
          <small id={codeHint}>支持字母、数字、下划线和连字符。编码全局唯一，创建后固定。</small>
        </label>
        <label className="dictionary-form-field">字典名称
          <input name="name" required maxLength={100} defaultValue={dictionary?.name}
            placeholder="如 技能市场分类" autoFocus={Boolean(dictionary)} />
        </label>
        <fieldset className="dictionary-form-group">
          <legend>图标</legend>
          <div className="dictionary-icon-options">
            {choices.map(key => {
              const { icon: Icon, label } = directoryIconOptions[key]
              return <label key={key} title={label}>
                <input type="radio" name="icon" value={key} aria-label={label} defaultChecked={key === initialIcon} />
                <span><Icon size={20} aria-hidden="true" /></span>
              </label>
            })}
          </div>
        </fieldset>
        <DictionaryEnabledField label="启用字典" enabled={enabled} change={setEnabled} />
        <label className="dictionary-form-field dictionary-form-wide">描述
          <textarea name="description" rows={2} maxLength={1000} defaultValue={dictionary?.description ?? ''}
            placeholder="字典用途说明（选填）" />
        </label>
        <fieldset className="dictionary-form-group dictionary-form-wide" disabled={Boolean(dictionary)}>
          <legend>字典结构</legend>
          <div className="dictionary-structure">
            <div className="dictionary-structure-options">
              {(['flat', 'two_level'] as const).map(option => <label key={option}>
                <input type="radio" name="structure" value={option} checked={structure === option} onChange={() => setStructure(option)} />
                <span>{structureLabels[option]}</span>
              </label>)}
            </div>
            <small>{dictionary ? '字典结构在创建时确定。' : structure === 'flat' ? '字典值为一层列表。' : '可在一级分类下添加子项。'}</small>
          </div>
        </fieldset>
      </fieldset>
      <FormError message={error} />
      <FormActions close={close} busy={busy} label={dictionary ? '保存修改' : '创建字典'} />
    </form>
  </Modal>
}

export function DictionaryValueDialog({ dictionary, value, parentCode, close, saved }: DialogActions & {
  dictionary: DataDictionaryDetail; value?: DictionaryValue; parentCode?: string
}) {
  const { busy, error, setError, run } = useDictionaryOperation('无法保存字典值。')
  const [enabled, setEnabled] = useState(value?.enabled ?? true)
  const [jsonError, setJsonError] = useState('')
  const jsonErrorId = useId()
  const jsonInput = useRef<HTMLTextAreaElement>(null)
  const parent = dictionary.values.find(item => item.code === (value?.parentCode ?? parentCode))
  const title = value ? '编辑字典值' : parent ? '新增子项' : dictionary.structure === 'two_level' ? '新增一级分类' : '新增字典值'

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const json = valueOf(data, 'valueJson')
    let valueJson: unknown = null
    try {
      if (json) valueJson = JSON.parse(json)
    } catch {
      setError('')
      setJsonError('配置值必须是有效的 JSON。')
      jsonInput.current?.focus()
      return
    }
    setJsonError('')
    const fields = { name: valueOf(data, 'name'), valueJson, sortOrder: Number(valueOf(data, 'sortOrder')), enabled }
    if (value) {
      const parsed = updateDataDictionaryValueSchema.safeParse(fields)
      if (!parsed.success) return setError(fieldError(parsed.error.issues))
      void run(() => dictionaryApi.updateValue(dictionary.code, value.code, parsed.data), saved)
      return
    }
    const parsed = createDataDictionaryValueSchema.safeParse({ ...fields, code: valueOf(data, 'code'), parentCode: parentCode ?? null })
    if (!parsed.success) return setError(fieldError(parsed.error.issues))
    void run(() => dictionaryApi.createValue(dictionary.code, parsed.data), saved)
  }

  const jsonField = <div className="dictionary-form-field dictionary-form-wide">
    <label className="dictionary-form-field">配置值（JSON，可选）
      <textarea ref={jsonInput} name="valueJson" className="dictionary-json" rows={value ? 8 : 4} spellCheck={false}
        placeholder='如 24 或 {"required": true}' defaultValue={value?.valueJson == null ? '' : JSON.stringify(value.valueJson, null, 2)}
        aria-invalid={jsonError ? true : undefined} aria-describedby={jsonError ? jsonErrorId : undefined}
        onChange={() => setJsonError('')} />
    </label>
    {jsonError && <p id={jsonErrorId} className="dictionary-error" role="alert">{jsonError}</p>}
  </div>

  return <Modal title={title} close={close} dismissible={!busy} className={value ? editDrawerClass : 'dictionary-modal'}>
    <form className="dictionary-form" onSubmit={submit}>
      {value ? <dl className="dictionary-value-context">
        <div><dt>所属字典</dt><dd>{dictionary.name} <code>{dictionary.code}</code></dd></div>
        {parent ? <div><dt>上级分类</dt><dd>{parent.name} <code>{parent.code}</code></dd></div>
          : dictionary.structure === 'two_level' && <div><dt>层级</dt><dd>一级分类</dd></div>}
      </dl> : parent && <p className="dictionary-muted">上级分类：{parent.name}</p>}
      <fieldset className="dictionary-value-fields" disabled={busy}>
        <label className="dictionary-form-field">字典值编码
          <input name="code" required maxLength={64} readOnly={Boolean(value)} defaultValue={value?.code} autoFocus={!value} />
        </label>
        <label className="dictionary-form-field">字典值名称
          <input name="name" required maxLength={100} defaultValue={value?.name} autoFocus={Boolean(value)} />
        </label>
        {!value && jsonField}
        <label className="dictionary-form-field">排序
          <input name="sortOrder" type="number" required min="0" max="2147483647" step="1" defaultValue={value?.sortOrder ?? 0} />
        </label>
        {value ? <DictionaryEnabledField label="启用字典值" enabled={enabled} change={setEnabled} />
          : <label className="dictionary-checkbox">
            <input type="checkbox" checked={enabled} onChange={event => setEnabled(event.target.checked)} />启用字典值
          </label>}
        {value && jsonField}
      </fieldset>
      <FormError message={error} />
      <FormActions close={close} busy={busy} label="保存" />
    </form>
  </Modal>
}

type DictionaryDeleteProps = { dictionary: DataDictionaryDetail; close: () => void } & (
  | { value: DictionaryValue; saved: DialogActions['saved']; revision?: undefined; reload?: undefined }
  | { value?: undefined; saved: (code: string) => void; revision: string; reload: () => void }
)

export function DictionaryDeleteDialog({ dictionary, value, close, saved, revision, reload }: DictionaryDeleteProps) {
  const title = value ? '删除字典值' : '删除字典类型'
  const { busy, error, run } = useDictionaryOperation(`无法${title}。`)
  const cancelButton = useRef<HTMLButtonElement>(null)
  const childCount = value ? dictionary.values.filter(item => item.parentCode === value.code).length : 0
  return <Modal title={title} close={close} initialFocus={cancelButton} dismissible={!busy} className="dictionary-modal">
    <form className="dictionary-form" onSubmit={event => {
      event.preventDefault()
      if (value) void run(() => dictionaryApi.deleteValue(dictionary.code, value.code), saved)
      else void run(async () => {
        try { return await dictionaryApi.deleteType(dictionary.code, revision) }
        catch (failure) {
          if (failure instanceof ApiError && failure.code === 'DICTIONARY_DELETE_CHANGED') reload()
          throw failure
        }
      }, saved)
    }}>
      {value ? <p>确定删除「{value.name}」？{childCount > 0 && `其下的 ${childCount} 个子项也会删除。`}</p>
        : <>
          <p className="dictionary-delete-target">确定删除「{dictionary.name}」（<code>{dictionary.code}</code>）？</p>
          <p>该类型及其全部字典值都会删除{dictionary.valueCount > 0 && `（当前有 ${dictionary.valueCount} 个字典值）`}，且无法恢复。</p>
        </>}
      <FormError message={error} />
      <FormActions close={close} busy={busy} label="确认删除" busyLabel="正在删除…" cancelRef={cancelButton} danger />
    </form>
  </Modal>
}

export function DictionaryExportDialog({ json, close }: { json: string; close: () => void }) {
  return <Modal title="复制字典" close={close} className="dictionary-modal">
    <label className="dictionary-form-field">字典 JSON
      <textarea className="dictionary-json" rows={12} readOnly value={json} autoFocus onFocus={event => event.currentTarget.select()} />
    </label>
    <footer className="modal-footer dictionary-form-actions"><button type="button" className="dictionary-button" onClick={close}>关闭</button></footer>
  </Modal>
}

export function DictionaryImportDialog({ close, saved }: DialogActions) {
  const [json, setJson] = useState('')
  const [preview, setPreview] = useState<{ document: DataDictionaryDocument; result: DataDictionaryImportPreview }>()
  const { busy, error, setError, run } = useDictionaryOperation('无法导入字典。')

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (preview) {
      void run(() => dictionaryApi.import(preview.document, preview.result.revision), saved)
      return
    }
    let input: unknown
    try {
      input = JSON.parse(json)
    } catch {
      setError('JSON 格式有误，请检查粘贴内容。')
      return
    }
    const result = dataDictionaryDocumentSchema.safeParse(input)
    if (!result.success) return setError('字典结构有误，请使用从数据字典复制的 JSON。')
    void run(() => dictionaryApi.previewImport(result.data), changes => setPreview({ document: result.data, result: changes }))
  }

  return <Modal title={preview ? '导入预览' : '导入字典'} close={close} dismissible={!busy} className="dictionary-modal">
    <form className="dictionary-form" onSubmit={submit}>
      {preview ? <div className="dictionary-import-preview">
        <p><strong>{preview.result.name}</strong> <code>{preview.result.code}</code></p>
        <dl>
          <div><dt>新增</dt><dd>{preview.result.added} 项</dd></div>
          <div><dt>更新</dt><dd>{preview.result.updated} 项</dd></div>
          <div><dt>移除</dt><dd>{preview.result.removed} 项</dd></div>
        </dl>
        <p className="dictionary-muted">确认后会写入预览中的变更。已有同编码字典时，导入内容会覆盖原字典。</p>
      </div> : <label className="dictionary-form-field">字典 JSON
        <textarea className="dictionary-json" rows={10} value={json} onChange={event => setJson(event.target.value)}
          required disabled={busy} autoFocus spellCheck={false} placeholder="粘贴从数据字典复制的 JSON" />
      </label>}
      <FormError message={error} />
      <FormActions
        close={preview ? () => { setPreview(undefined); setError('') } : close}
        cancelLabel={preview ? '返回修改' : '取消'}
        busy={busy}
        label={preview ? '确认导入' : '校验并预览'}
        busyLabel={preview ? '正在导入…' : '正在校验…'}
      />
    </form>
  </Modal>
}
