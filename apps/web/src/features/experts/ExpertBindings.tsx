import { ChevronDown } from 'lucide-react'
import type { ExpertCapabilities } from '@agent-server/protocol'

export function ExpertBindings({ kind, options = [], value, change, busy, loading, failed }: {
  kind: '技能' | '插件'
  options?: ExpertCapabilities['skills']
  value: string[]
  change: (ids: string[]) => void
  busy: boolean
  loading: boolean
  failed: boolean
}) {
  const available = new Set(options.map(({ id }) => id))
  const unavailable = value.filter((id) => !available.has(id))
  function toggle(id: string, checked: boolean) {
    change(checked ? [...value, id] : value.filter((item) => item !== id))
  }

  const caption = `绑定${kind}`
  return <div className="expert-field">
    <span className="expert-field-label">{caption}</span>
    {options.length || unavailable.length ? <details className="expert-bindings">
      <summary aria-label={caption}>
        <span>{value.length ? `已选 ${value.length} 项` : `请选择${kind === '插件' ? '已安装插件' : kind}`}</span>
        <ChevronDown size={17} aria-hidden="true" />
      </summary>
      <fieldset aria-label={caption} className="expert-binding-options" disabled={busy || loading}>
        {options.map(({ id, name, version }) => <label key={id} className="expert-binding-option">
          <input type="checkbox" checked={value.includes(id)} disabled={!value.includes(id) && value.length >= 20}
            onChange={(event) => toggle(id, event.target.checked)} />
          <span>{name}</span><small>{version}</small>
        </label>)}
        {unavailable.map((id) => <label key={id} className="expert-binding-option">
          <input type="checkbox" checked onChange={(event) => toggle(id, event.target.checked)} />
          <span>{id}</span><small>{failed || loading ? '状态待确认' : '不可用'}</small>
        </label>)}
      </fieldset>
    </details> : <button type="button" disabled className="expert-binding-empty">
      {loading ? `正在加载${kind}…` : failed ? `无法加载可绑定${kind}` : `暂无可绑定${kind}`}
    </button>}
  </div>
}
