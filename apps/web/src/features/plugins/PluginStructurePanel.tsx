import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import type { PluginStructure } from '@agent-server/protocol'
import { PluginSkillDialog, type PluginSkillAction, type SavePluginChange } from './PluginSkillDialog'
import { inspectPluginSources, pluginEntryPath } from './plugin-sources'
import type { SkillSources } from './skill-sources'
import './plugin-structure.css'

export function usePluginStructure(sources?: SkillSources, checkRoot = true) {
  const [loaded, setLoaded] = useState<{ sources: SkillSources; report: PluginStructure }>()
  useEffect(() => {
    if (!sources?.files.length) return
    let active = true
    void inspectPluginSources(sources, checkRoot).then(report => {
      if (active) setLoaded({ sources, report })
    }, () => {
      if (active) setLoaded({ sources, report: {
        name: '', version: '', displayName: '', description: '', authorName: '', skills: [], components: [],
        errors: ['无法读取插件清单，请重新打开源文件。'], reasons: [], executable: false,
      } })
    })
    return () => { active = false }
  }, [sources, checkRoot])
  return loaded && loaded.sources === sources ? loaded.report : undefined
}

const addOptions = ['新建技能', '从我的技能添加', '导入技能包'] as const

export function PluginStructurePanel({ sources, disabled, onSelect, save }: {
  sources: SkillSources; disabled: boolean; onSelect: (path: string) => void; save?: SavePluginChange
}) {
  const report = usePluginStructure(sources, !!save)
  // Keep the dialog tied to the snapshot and base commit that the author saw.
  const [dialog, setDialog] = useState<{ action: PluginSkillAction; sources: SkillSources; save: SavePluginChange }>()
  function open(action: PluginSkillAction) {
    if (save) setDialog({ action, sources, save })
  }
  return <>
    {report ? <PluginContents report={report} disabled={disabled} onSelect={onSelect} edit={save && open} />
      : <p className="skill-source-muted" role="status">正在读取插件清单…</p>}
    {dialog && <PluginSkillDialog {...dialog} close={() => setDialog(undefined)} />}
  </>
}

function PluginContents({ report, disabled, onSelect, edit }: {
  report: PluginStructure; disabled: boolean; onSelect: (path: string) => void; edit?: (action: PluginSkillAction) => void
}) {
  const issues = report.errors.length ? report.errors : report.reasons
  return <section className="plugin-structure" aria-label="插件内容">
    <div className="plugin-structure-heading">
      <button type="button" className="skill-source-reference" disabled={disabled} onClick={() => onSelect(pluginEntryPath)}>
        插件清单{report.version && ' ' + report.version}
      </button>
      <strong>包含 {report.skills.length} 个技能</strong>
      {edit && <div className="skill-source-actions">
        {addOptions.map(title => <button key={title} type="button" className="skill-source-button"
          disabled={disabled} onClick={() => edit({ title })}>{title}</button>)}
      </div>}
    </div>
    {!!report.skills.length && <ul aria-label="内置技能">
      {report.skills.map(({ id, path }) => {
        const direct = path === 'skills/' + id + '/SKILL.md'
        return <li key={path}>
          <button type="button" disabled={disabled} title={path} onClick={() => onSelect(path)}>
            {direct ? id : path.slice(0, -'/SKILL.md'.length)}
          </button>
          {edit && direct && <button type="button" disabled={disabled} aria-label={'移除 ' + id}
            onClick={() => edit({ title: '移除内置技能', id, path })}><X size={14} aria-hidden="true" /></button>}
        </li>
      })}
    </ul>}
    {!!report.components.length && <p>其他组件 · {report.components.map(item => item.label + '（' + item.path + '）').join('、')}</p>}
    {!!issues.length && <div className="plugin-structure-notice" role="status">
      <strong>{report.errors.length ? '请检查插件文件' : '仅供预览，暂不可安装'}</strong>
      {issues.map((reason, index) => <p key={index}>{reason}</p>)}
    </div>}
  </section>
}
