import type { ReactNode } from 'react'
import { Puzzle, Wrench, type LucideIcon } from 'lucide-react'
import type { Expert, ExpertMarketEntry } from '@agent-server/protocol'
import { expertGlyph } from '../../app/directory-icons'
import { InternalLink, type Navigate } from '../../app/navigation'

export function ExpertCard({ expert, href, navigate, metadata, heading: Heading, capabilities, actions }: {
  expert: Pick<Expert, 'name' | 'icon' | 'description' | 'enabled'>
  href: string
  navigate: Navigate
  metadata: ReactNode
  heading: 'h2' | 'h3'
  capabilities?: ExpertMarketEntry['capabilities']
  actions?: ReactNode
}) {
  const Icon = expertGlyph(expert.icon)

  return <li>
    <article className="expert-card expert-card-stacked" aria-label={expert.name}>
      <div className="expert-directory-heading">
        <span className="expert-glyph"><Icon size={22} aria-hidden="true" /></span>
        <div className="expert-card-copy">
          <Heading><InternalLink className="expert-card-link" href={href} navigate={navigate}>
            {expert.name}
          </InternalLink></Heading>
          <div className="expert-code">{metadata}</div>
        </div>
        {!expert.enabled && <span className="expert-state">已停用</span>}
      </div>
      {expert.description && <p>{expert.description}</p>}
      {capabilities && <dl className="expert-card-capabilities">
        <CapabilityRow label="技能" icon={Wrench} names={capabilities.skills} />
        <CapabilityRow label="插件" icon={Puzzle} names={capabilities.plugins} />
      </dl>}
      {actions && <div className="expert-actions">{actions}</div>}
    </article>
  </li>
}

function CapabilityRow({ label, icon: Icon, names }: {
  label: string; icon: LucideIcon; names: string[]
}) {
  const remaining = names.slice(3)

  return <div>
    <dt><Icon size={14} aria-hidden="true" />{label}</dt>
    <dd>{names.length ? <>
      <ul>{names.slice(0, 3).map(name => <li key={name}>{name}</li>)}</ul>
      {remaining.length > 0 && <details>
        <summary aria-label={`查看其余 ${remaining.length} 项${label}`}>另 {remaining.length} 项</summary>
        <ul>{remaining.map(name => <li key={name}>{name}</li>)}</ul>
      </details>}
    </> : <span>暂无可用项</span>}</dd>
  </div>
}
