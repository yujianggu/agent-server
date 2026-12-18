import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import type { PluginStructure } from '@agent-server/protocol'
import type { OpenPluginSkillDialog } from './PluginSkillDialog'
import { SkillHelp } from './SkillHelp'
import { inspectPluginSources, pluginEntryPath, pluginSkillLabel } from './plugin-sources'
import type { SkillSources } from './skill-sources'
import './plugin-structure.css'

type PanelReport = PluginStructure & { labels?: ReadonlyMap<string, string> }

async function panelReport(sources: SkillSources, checkRoot: boolean, showNames: boolean): Promise<PanelReport> {
  const report = await inspectPluginSources(sources, checkRoot)
  if (!showNames) return report
  const labels = await Promise.all(report.skills.map(async skill => {
    // Optional display metadata must never block navigation to the source.
    const label = await pluginSkillLabel(sources, skill).catch(() => skill.id)
    return [skill.path, label] as const
  }))
  return { ...report, labels: new Map(labels) }
}

export function usePluginStructure(sources?: SkillSources, checkRoot = true, showNames = false) {
  const [loaded, setLoaded] = useState<{ sources: SkillSources; report: PanelReport }>()
  useEffect(() => {
    if (!sources?.files.length) return
    let active = true
    void panelReport(sources, checkRoot, showNames).then(report => {
      if (active) setLoaded({ sources, report })
    }, () => {
      if (active) setLoaded({ sources, report: {
        name: '', version: '', displayName: '', description: '', authorName: '', skills: [], components: [],
        errors: ['无法读取插件清单，请重新打开源文件。'], reasons: [], executable: false,
      } })
    })
    return () => { active = false }
  }, [sources, checkRoot, showNames])
  return loaded && loaded.sources === sources ? loaded.report : undefined
}

export function PluginStructurePanel({ sources, disabled, onSelect, edit, authorView }: {
  sources: SkillSources; disabled: boolean; onSelect: (path: string) => void; edit?: OpenPluginSkillDialog
  authorView: boolean
}) {
  const report = usePluginStructure(sources, !!edit, authorView)
  if (!report) return <p className="skill-source-muted" role="status">正在读取插件清单…</p>
  const issues = edit || report.errors.length ? report.errors : report.reasons
  return <section className="plugin-structure" aria-label="插件内容">
    <div className="plugin-structure-heading">
      <button type="button" className="skill-source-reference" disabled={disabled} onClick={() => onSelect(pluginEntryPath)}>
        插件清单{report.version && ' ' + report.version}
      </button>
      <span className="plugin-skill-count">
        <strong>包含 {report.skills.length} 个技能</strong>
        {authorView && <SkillHelp label="查看插件内技能说明">
          插件内新建的技能仅属于当前插件，不会出现在「我的技能」中。<br />
          内置技能与插件共用版本，随插件一起安装和卸载。<br />
          从「我的技能」添加的是所选版本的副本，原技能的更新不会同步到插件。
        </SkillHelp>}
      </span>
    </div>
    {!!report.skills.length && <ul aria-label="内置技能">
      {report.skills.map(({ id, path }) => {
        const direct = path === 'skills/' + id + '/SKILL.md'
        const label = direct ? report.labels?.get(path) ?? id : path.slice(0, -'/SKILL.md'.length)
        return <li key={path}>
          <button type="button" disabled={disabled} title={direct && authorView ? id : path} onClick={() => onSelect(path)}>
            {label}
          </button>
          {edit && direct && <button type="button" disabled={disabled} aria-label={'移除 ' + id}
            onClick={event => edit({ title: '移除内置技能', id, path, label }, event.currentTarget)}><X size={14} aria-hidden="true" /></button>}
        </li>
      })}
    </ul>}
    {!edit && !!report.components.length && <p>其他组件 · {report.components.map(item => item.label + '（' + item.path + '）').join('、')}</p>}
    {!!issues.length && <div className="plugin-structure-notice" role="status">
      <strong>{report.errors.length ? '请检查插件文件' : '仅供预览，暂不可安装'}</strong>
      {issues.map((reason, index) => <p key={index}>{reason}</p>)}
    </div>}
  </section>
}
