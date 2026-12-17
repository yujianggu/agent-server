import { useId, useRef, useState, type ReactNode } from 'react'
import { Box, Pencil, UserRound } from 'lucide-react'
import { marketItemSchema, type MarketItem } from '@agent-server/protocol'
import { CatalogImage } from './CatalogImage'
import { marketStatusLabels } from './MarketAdminDirectory'

type Props = { item?: MarketItem; readOnly?: boolean }
type ImageField = 'iconUrl' | 'authorAvatarUrl'

const imageLabels = {
  iconUrl: { action: '更换技能图标', label: '图标地址' },
  authorAvatarUrl: { action: '更换作者头像', label: '作者头像地址' },
}

function useProfileImages({ item, readOnly }: Props) {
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
    const { action } = imageLabels[field]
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

export function MarketSkillProfile({ item, readOnly }: Props) {
  const authorId = useId()
  const { imageControl, images, editing, editorId, input, applyAddress, finish } = useProfileImages({ item, readOnly })
  return <section className="skill-card-profile market-admin-wide" aria-label="技能信息">
    <div className="skill-card-heading">
      {imageControl('iconUrl', 'skill-card-icon', <Box size={28} />)}
      <div className="skill-card-name">
        {readOnly ? <h3>{item?.title}</h3> :
          <label>技能名称<input name="title" maxLength={80} required defaultValue={item?.title} autoFocus /></label>}
        <p>技能代号 {item?.skillCode ? <code>{item.skillCode}</code> : '保存时从 SKILL.md 读取'}</p>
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
