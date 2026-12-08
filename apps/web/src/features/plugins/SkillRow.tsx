import { Check, Puzzle } from 'lucide-react'
import type { ManagedSkill } from '@agent-server/protocol'
import { directoryIconOptions } from '../../app/directory-icons'
import skillIcon from './skill-icon.png'
import browserIcon from './browser-skill-icon.png'

export function SkillRow({ skill, inspect, installed, version, kind = 'skill' }: {
  skill: ManagedSkill; inspect: () => void; installed?: boolean; version?: number
  kind?: 'skill' | 'plugin'
}) {
  const Icon = skill.icon ? directoryIconOptions[skill.icon].icon : kind === 'plugin' ? Puzzle : undefined
  return <div className="skill-row">
    <button type="button" className="skill-description" data-skill-id={skill.id} onClick={inspect}>
      {Icon ? <Icon className="skill-custom-icon" size={40} aria-hidden="true" />
        : <img alt="" src={skill.id === 'playwright' ? browserIcon : skillIcon} />}
      <span><strong>{skill.name}</strong><small>{skill.summary}</small></span>
    </button>
    {version !== undefined && <small>v{version}</small>}
    {installed && <Check size={18} aria-label="已安装" className="skill-check" />}
  </div>
}
