import type { ReactNode } from 'react'
import { Box, Puzzle, UserRound } from 'lucide-react'
import type { ManagedSkill, MarketKind } from '@agent-server/protocol'
import { directoryIconOptions } from '../../app/directory-icons'
import './market.css'

export function SkillCard({ skill, kind = 'skill', inspect, labels, meta, actions }: {
  skill: ManagedSkill
  kind?: MarketKind
  inspect?: () => void
  labels?: ReactNode
  meta?: ReactNode
  actions?: ReactNode
}) {
  const Icon = skill.icon ? directoryIconOptions[skill.icon].icon : kind === 'plugin' ? Puzzle : Box
  return <article className="market-card" aria-label={skill.name}>
    <header className="market-card-heading">
      <span className="market-card-icon" aria-hidden="true"><Icon size={22} /></span>
      <div>
        <h2>{kind === 'plugin' || !inspect ? skill.name :
          <button type="button" className="market-card-title" data-skill-id={skill.id} onClick={inspect}>{skill.name}</button>}
        </h2>
        {skill.authorName && <p className="market-card-author">
          <span className="market-card-avatar" aria-hidden="true"><UserRound size={12} /></span>
          <span>{skill.authorName}</span>
        </p>}
      </div>
    </header>
    <p className="market-card-description">{skill.summary}</p>
    {labels && <ul className="market-card-labels" aria-label="分类和版本">{labels}</ul>}
    <footer className="market-card-footer">
      <div className="market-card-meta">{meta ?? skill.id}</div>
      <div className="market-card-actions managed-market-actions">
        {inspect && <button type="button" className="market-card-link" onClick={inspect}>查看详情</button>}
        {actions}
      </div>
    </footer>
  </article>
}
