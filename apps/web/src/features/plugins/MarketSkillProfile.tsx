import { useId, useRef, useState, type ReactNode } from 'react'
import { Box, Pencil, Puzzle, UserRound } from 'lucide-react'
import { marketItemSchema, type MarketItem, type MarketKind } from '@agent-server/protocol'
import { CatalogImage } from './CatalogImage'
import { marketStatusLabels } from './MarketAdminDirectory'

type Props = { item?: MarketItem; kind?: MarketKind; readOnly?: boolean }
type ImageField = 'iconUrl' | 'authorAvatarUrl'

const imageLabels = {
  iconUrl: { action: '更换技能图标', label: '图标地址' },
  authorAvatarUrl: { action: '更换作者头像', label: '作者头像地址' },
}

function useProfileImages({ item, kind, readOnly }: Props) {
  const [images, setImages] = useState({ iconUrl: item?.iconUrl ?? null, authorAvatarUrl: item?.authorAvatarUrl ?? null })
  const [editing, setEditing] = useState<ImageField>()
  const editorId = useId()
  const input = useRef<HTMLInputElement>(null)
  const opener = useRef<HTMLButtonElement>(null)

  function applyAddress() {
    if (!editing || !input.current) return
    const value = input.current.value.trim() || null
    if (input.current.validity.valid && value !== images[editing]) {
      setImages(previous => ({ ...previous, [editing]: value }))
    }
  }

  function finish(clear = false) {
    if (!editing) return
    if (!clear && !input.current?.reportValidity()) return
    opener.current?.focus()
    if (clear) setImages(previous => ({ ...previous, [editing]: null }))
    else applyAddress()
    setEditing(undefined)
  }

  function imageControl(field: ImageField, className: string, fallback: ReactNode) {
    const url = images[field]
    const image = <CatalogImage key={url} url={url} className={className} fallback={fallback} />
    if (readOnly) return image
    const action = field === 'iconUrl' && kind === 'plugin' ? '更换插件图标' : imageLabels[field].action
    return <button type="button" className="skill-card-image-button" title={action} aria-label={action}
      aria-expanded={editing === field} aria-controls={editorId} onClick={event => {
        if (editing === field) return finish()
        if (input.current && !input.current.reportValidity()) return
        applyAddress()
        opener.current = event.currentTarget
        setEditing(field)
      }}>
      {image}<span className="skill-card-pencil" aria-hidden="true"><Pencil size={11} /></span>
    </button>
  }

  return { imageControl, images, editing, editorId, input, applyAddress, finish }
}

export function MarketSkillProfile({ item, readOnly, kind = item?.kind }: Props) {
  const noun = kind === 'plugin' ? '插件' : '技能'
  const Icon = kind === 'plugin' ? Puzzle : Box
  const code = kind === 'plugin' ? item?.pluginCode : item?.skillCode
  const manifest = kind === 'plugin' ? 'plugin.json' : 'SKILL.md'
  const authorId = useId()
  const { imageControl, images, editing, editorId, input, applyAddress, finish } = useProfileImages({ item, kind, readOnly })
  return <section className="skill-card-profile market-admin-wide" aria-label={noun + '信息'}>
    <div className="skill-card-heading">
      {imageControl('iconUrl', 'skill-card-icon', <Icon size={28} />)}
      <div className="skill-card-name">
        {readOnly ? <h3>{item?.title}</h3> :
          <label>{noun}名称<input name="title" maxLength={80} required defaultValue={item?.title} autoFocus /></label>}
        <p>{noun}代号 {code ? <code>{code}</code> : readOnly ? '—' : '保存时从 ' + manifest + ' 读取'}</p>
      </div>
      {item && <span className={'admin-market-status' + (item.status === 'published' ? ' admin-market-status-active' : '')}>
        {marketStatusLabels[item.status]}
      </span>}
    </div>
    <div className="skill-card-byline">
      {readOnly ? <span>作者：</span> : <label htmlFor={authorId}>作者：</label>}
      {imageControl('authorAvatarUrl', 'skill-card-avatar', <UserRound size={17} />)}
      {readOnly ? <p>{item?.authorName || '未填写'}</p> :
        <input id={authorId} name="authorName" maxLength={128} defaultValue={item?.authorName ?? ''} placeholder="作者名称" />}
    </div>
    {!readOnly && <div id={editorId} className="skill-card-image-editor" hidden={!editing}>
      {editing !== 'iconUrl' && <input type="hidden" name="iconUrl" value={images.iconUrl ?? ''} />}
      {editing !== 'authorAvatarUrl' && <input type="hidden" name="authorAvatarUrl" value={images.authorAvatarUrl ?? ''} />}
      {editing && <>
        <label>{imageLabels[editing].label}
          <input key={editing} ref={input} type="url" name={editing} defaultValue={images[editing] ?? ''}
            maxLength={2048} placeholder="https://" autoFocus onBlur={applyAddress}
            onChange={event => {
              const field = event.currentTarget
              const result = marketItemSchema.shape[editing].safeParse(field.value.trim() || null)
              field.setCustomValidity(result.success ? '' : '请填写有效的 HTTPS 图片地址。')
            }}
            onKeyDown={event => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
              event.preventDefault()
              finish()
            }} />
        </label>
        <button type="button" className="text-button" onClick={() => finish(true)}>清空</button>
        <button type="button" className="market-admin-button" onClick={() => finish()}>完成</button>
      </>}
    </div>}
  </section>
}
