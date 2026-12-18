import { useCallback, useId, useState, type FormEvent } from 'react'
import { ApiError, currentSessionRevision, errorText } from '../../api/client'
import { Modal } from '../../app/Modal'
import { ProjectStatus } from '../projects/ProjectStatus'
import { useProjectRequest } from '../projects/queries'
import { decodeManagedSkillSources } from './managed-skill-sources'
import { SkillHelp } from './SkillHelp'
import { managedSkillsApi } from './managed-skills-api'
import { appendPluginSkill, createPluginSkill, pluginEntryPath, removePluginSkill } from './plugin-sources'
import { importSkillArchive, type SkillSources } from './skill-sources'

type PluginSkillAction = { title: '新建技能' | '导入技能包' | '从我的技能添加' } |
  { title: '移除内置技能'; path: string; id: string; label: string }
type SavePluginChange = (next: SkillSources, path: string, message: string) => Promise<void>

export type OpenPluginSkillDialog = (action: PluginSkillAction, trigger: HTMLButtonElement) => void

export function usePluginSkillDialog(sources: SkillSources, save: SavePluginChange) {
  // Keep the dialog tied to the snapshot and base commit that the author saw.
  const [dialog, setDialog] = useState<{
    action: PluginSkillAction; sources: SkillSources; save: SavePluginChange; trigger: HTMLButtonElement
  }>()
  const open: OpenPluginSkillDialog = (action, trigger) => setDialog({ action, sources, save, trigger })
  return {
    open,
    dialog: dialog && <PluginSkillDialog {...dialog} close={() => {
      setDialog(undefined)
      requestAnimationFrame(() => dialog.trigger.focus())
    }} />,
  }
}

function NewSkillFields({ disabled }: { disabled: boolean }) {
  const codeId = useId()
  const [length, setLength] = useState(0)
  return <>
    <label>技能名称<input name="name" maxLength={80} placeholder="周报汇总" required disabled={disabled} /></label>
    <div className="skill-id-field">
      <div className="skill-id-label">
        <label htmlFor={codeId}>技能代号</label>
        <SkillHelp label="查看代号说明">
          代号用作技能目录名，在当前插件内须唯一。以小写英文字母开头，最多 64 个字符，可使用小写英文字母、数字和短横线。短横线不能连续或放在末尾。
        </SkillHelp>
      </div>
      <input id={codeId} name="code" maxLength={64} placeholder="weekly-report" spellCheck={false} required disabled={disabled} />
    </div>
    <label>
      <span className="plugin-skill-summary">技能说明<small aria-hidden="true">{length} / 500</small></span>
      <textarea name="summary" rows={3} maxLength={500} required disabled={disabled}
        onChange={event => setLength(event.currentTarget.value.length)} />
    </label>
    <p>添加后请在 SKILL.md 中编写使用说明。</p>
    <p>该技能仅属于当前插件，不会出现在「我的技能」中。</p>
  </>
}

function AuthorSkillPicker({ disabled }: { disabled: boolean }) {
  const [selected, setSelected] = useState('')
  const list = useProjectRequest(managedSkillsApi.mine, '无法读取我的技能。')
  const options = list.data?.items.filter(item => !item.deleting) ?? []
  const skill = options.find(item => item.id === selected)
  const load = useCallback((signal: AbortSignal) => managedSkillsApi.detail(selected, signal), [selected])
  const detail = useProjectRequest(load, '无法读取技能版本。', 0, !!skill)
  const versions = [...detail.data?.versions ?? []].sort((a, b) => b.version - a.version)
  const changed = detail.data && detail.data.skill.workId !== skill?.workId
  return <>
    <ProjectStatus {...list} label="正在读取我的技能…" />
    {list.data && !options.length && <p>暂无可添加的技能。请先在「我的技能」中创建并安装技能。</p>}
    <label>我的技能
      <select aria-label="我的技能" required disabled={disabled} name="id" value={selected} onChange={event => setSelected(event.currentTarget.value)}>
        <option value="">选择技能</option>
        {options.map(item => <option key={item.id} value={item.id}>{item.name}（{item.id}）</option>)}
      </select>
    </label>
    {skill && <>
      <ProjectStatus {...detail} label="正在读取技能版本…" />
      {changed ? <p role="alert">技能已变更，请重新打开。</p> : detail.data && (versions.length
        ? <label>源文件版本
          <select aria-label="源文件版本" name="version" required disabled={disabled}>
            {versions.map(version => <option key={version.version} value={version.version + ':' + version.commit}>v{version.version}</option>)}
          </select>
        </label>
        : <p>此技能还没有可用版本。请先安装技能以确认版本。</p>)}
    </>}
    <p>复制所选版本的全部文件。原技能后续更新不会改变插件。</p>
  </>
}

async function readSkill(action: PluginSkillAction, data: FormData) {
  if (action.title === '新建技能') return createPluginSkill({
    id: String(data.get('code') ?? '').trim(), name: String(data.get('name') ?? ''), summary: String(data.get('summary') ?? ''),
  })
  if (action.title === '导入技能包') {
    const file = data.get('file')
    if (!(file instanceof File)) throw new Error('请选择技能 ZIP。')
    return importSkillArchive(file)
  }
  const id = String(data.get('id') ?? '')
  const [version, commit] = String(data.get('version') ?? '').split(':')
  if (!id || !version || !commit) throw new Error('请选择一个可用的技能版本。')
  const snapshot = await managedSkillsApi.sources(id, { view: 'version', version: Number(version) })
  if (snapshot.commit !== commit) throw new Error('技能版本已变更，请重新打开。')
  return decodeManagedSkillSources(id, snapshot)
}

function PluginSkillDialog({ action, sources, close, save }: {
  action: PluginSkillAction; sources: SkillSources; close: () => void; save: SavePluginChange
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const data = new FormData(event.currentTarget)
    setBusy(true)
    setError('')
    try {
      if (action.title === '移除内置技能') {
        await save(removePluginSkill(sources, action.path), pluginEntryPath, '已移除技能 ' + action.id)
      } else {
        const session = currentSessionRevision()
        const next = await appendPluginSkill(sources, await readSkill(action, data))
        if (session !== currentSessionRevision()) throw new Error('当前账号已变更，请重新打开。')
        await save(next.sources, next.path, '已添加 ' + next.path)
      }
      close()
    } catch (failure) {
      setError(failure instanceof Error && !(failure instanceof ApiError) ? failure.message : errorText(failure))
    } finally { setBusy(false) }
  }
  return <Modal title={action.title} close={close} dismissible={!busy}>
    <form className="plugin-add-form plugin-skill-form" onSubmit={event => void submit(event)}>
      {action.title === '新建技能' && <NewSkillFields disabled={busy} />}
      {action.title === '从我的技能添加' && <AuthorSkillPicker disabled={busy} />}
      {action.title === '导入技能包' && <>
        <label>技能 ZIP<input type="file" name="file" accept=".zip,application/zip" required disabled={busy} /></label>
        <p>按 SKILL.md 中的 name 新建技能目录，保留包内资源。</p>
      </>}
      {action.title === '移除内置技能' && <p>将从当前插件草稿中移除「{action.label}」{action.label !== action.id && `（${action.id}）`}及该技能目录下的所有文件。已确认版本和独立技能不受影响。</p>}
      {error && <p role="alert">{error}</p>}
      <footer className="modal-footer">
        <button type="button" className="skill-source-button" disabled={busy} onClick={close}>取消</button>
        <button type="submit" className="skill-source-button solid-button" disabled={busy}>
          {busy ? '正在保存…' : action.title === '移除内置技能' ? '确认移除' : action.title === '新建技能' ? '确认新增' : '添加到插件'}
        </button>
      </footer>
    </form>
  </Modal>
}
