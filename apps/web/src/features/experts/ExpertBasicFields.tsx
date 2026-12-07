import { useId, type ReactNode, type Ref } from 'react'
import { expertIcons, type Expert, type ExpertFolder } from '@agent-server/protocol'
import { DirectoryIconPicker } from '../../app/DirectoryIconPicker'
import { expertGlyph } from '../../app/directory-icons'
import { defaultExpertFolder, expertFolderName } from './model'

type BasicValues = Pick<Expert, 'name' | 'icon' | 'code' | 'description' | 'folderId' | 'instruction'>
type DisplayValues = Pick<BasicValues, 'name' | 'icon' | 'description'> & Partial<BasicValues>
const maxLength = { name: 80, code: 48, description: 1000, instruction: 20_000 }

type Editing = {
  fieldId: string
  errorField?: string
  nameInput: Ref<HTMLInputElement>
  busy: boolean
  codeReadOnly: boolean
  change: (patch: Partial<Required<BasicValues>>) => void
}

export function ExpertBasicFields({ values, categoryName, categoryLabel = '业务分类', folders, editing, children }: {
  values: DisplayValues
  categoryName?: string
  categoryLabel?: string
  folders?: ExpertFolder[]
  editing?: Editing
  children?: ReactNode
}) {
  const viewId = useId()
  const fieldId = editing?.fieldId ?? viewId
  const Icon = expertGlyph(values.icon)
  const errorProps = (field: keyof BasicValues) => ({
    id: fieldId + field,
    'aria-invalid': editing?.errorField === field || undefined,
    'aria-describedby': editing?.errorField === field ? fieldId + 'error' : undefined,
  })

  function textProps(field: keyof typeof maxLength) {
    return {
      ...errorProps(field),
      value: values[field] ?? '',
      maxLength: maxLength[field],
      readOnly: !editing || (field === 'code' && editing.codeReadOnly),
      onChange: editing ? (event: { target: { value: string } }) => editing.change({ [field]: event.target.value }) : undefined,
    }
  }

  return <>
    <div className="expert-editor-fields">
      <div className="expert-field">
        <label htmlFor={fieldId + 'name'}>名称</label>
        <div className="directory-name-field">
          {editing
            ? <DirectoryIconPicker label="专家图标" icons={expertIcons} value={values.icon} disabled={editing.busy}
              onChange={icon => editing.change({ icon })} />
            : <span className="expert-form-icon"><Icon size={20} aria-hidden="true" /></span>}
          <input {...textProps('name')} placeholder="专家名称" ref={editing?.nameInput} required={!!editing} />
        </div>
      </div>
      {(editing || values.code !== undefined) && <div className="expert-field">
        <label htmlFor={fieldId + 'code'}>代号</label>
        <input {...textProps('code')} placeholder="例如 quality-case" required={!!editing} />
      </div>}
      <div className="expert-field">
        <label htmlFor={fieldId + 'description'}>描述</label>
        <textarea {...textProps('description')} placeholder={editing ? '说明专家的职责和适用场景' : '暂无描述'} rows={3} />
      </div>
      <div className="expert-field">
        <label htmlFor={fieldId + 'folderId'}>{categoryLabel}</label>
        {editing ? <select {...errorProps('folderId')} value={values.folderId ?? ''}
          onChange={event => editing.change({ folderId: event.target.value || null })}>
          {values.folderId && !folders?.some(folder => folder.id === values.folderId)
            && <option value={values.folderId}>{categoryName || '当前分类'}</option>}
          {folders?.map(folder => <option key={folder.id} value={folder.id}>{expertFolderName(folder)}</option>)}
          <option value="">{defaultExpertFolder.name}</option>
        </select> : <input id={fieldId + 'folderId'} value={categoryName || defaultExpertFolder.name} readOnly />}
      </div>
      {children}
    </div>
    {(editing || values.instruction !== undefined) && <div className="expert-field expert-instruction">
      <label htmlFor={fieldId + 'instruction'}>专家指令</label>
      <textarea {...textProps('instruction')} placeholder="填写专家应遵循的规则、流程及输出要求" rows={15} required={!!editing} />
    </div>}
  </>
}
