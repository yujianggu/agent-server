import { useState, type FormEvent } from 'react'
import { Box, ExternalLink, Puzzle, UserRound } from 'lucide-react'
import {
  createMarketItemSchema, createMarketSourceSchema,
  type CreateMarketItemInput, type CreateMarketSourceInput, type MarketItem, type MarketKind, type RepositoryMarketSource,
} from '@agent-server/protocol'

const fieldNames: Record<string, string> = {
  sourceCode: '来源编码', kind: '所属市场', name: '来源名称', gitProvider: 'Git 平台', repoUrl: '仓库地址', defaultBranch: '默认分支',
  sortOrder: '排序', title: '标题', summary: '简介', iconUrl: '图标地址', authorName: '作者',
  authorAvatarUrl: '作者头像地址', category: '分类', tags: '标签', repoPath: '仓库内路径',
  repoPathType: '路径类型', repoRefType: 'Git 引用类型', repoRef: 'Git 引用',
}

function fieldError(issues: readonly { path: readonly PropertyKey[] }[]) {
  const field = String(issues[0]?.path[0] ?? '')
  return fieldNames[field] ? `请检查「${fieldNames[field]}」的填写格式。` : '请检查表单填写格式。'
}

function read(data: FormData, name: string) {
  return String(data.get(name) ?? '').trim()
}

const catalogMarketOptions = [{ code: 'plugin', name: '插件' }, { code: 'skill', name: '技能' }]

export function MarketSourceForm({ kind, source, busy, close, save }: {
  kind: MarketKind
  source?: RepositoryMarketSource
  busy: boolean
  close: () => void
  save: (input: CreateMarketSourceInput) => void
}) {
  const [error, setError] = useState('')

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const data = new FormData(event.currentTarget)
    const result = createMarketSourceSchema.safeParse({
      sourceCode: source?.sourceCode ?? read(data, 'sourceCode'), name: read(data, 'name'), gitProvider: read(data, 'gitProvider'),
      kind: source ? read(data, 'kind') : kind, repoUrl: read(data, 'repoUrl'), defaultBranch: read(data, 'defaultBranch'),
      enabled: data.has('enabled'), sortOrder: Number(read(data, 'sortOrder')),
    })
    if (!result.success) return setError(fieldError(result.error.issues))
    setError('')
    save(result.data)
  }

  return <form className="market-admin-form" onSubmit={submit}>
    <fieldset disabled={busy}>
      <label>来源编码<input name="sourceCode" maxLength={64} readOnly={!!source} required defaultValue={source?.sourceCode}
        placeholder="enterprise-ai" autoFocus={!source} /></label>
      <label>来源名称<input name="name" maxLength={80} required defaultValue={source?.name} autoFocus={!!source} /></label>
      <label>所属市场{source ? <select name="kind" defaultValue={source.kind}>
        {catalogMarketOptions.map(value => <option key={value.code} value={value.code}>{value.name}</option>)}
      </select> : <input readOnly value={kind === 'plugin' ? '插件' : '技能'} />}</label>
      <label>Git 平台<select name="gitProvider" aria-label="Git 平台" defaultValue={source?.gitProvider ?? 'github'}>
        <option value="github">GitHub</option><option value="gitlab">GitLab</option>
      </select></label>
      <label>默认分支<input name="defaultBranch" maxLength={255} required defaultValue={source?.defaultBranch ?? 'main'} /></label>
      <label className="market-admin-wide">仓库地址<input name="repoUrl" type="url" maxLength={1024} required
        defaultValue={source?.repoUrl} placeholder="https://git.example.com/team/catalog" /></label>
      {source && <p className="market-admin-hint market-admin-wide">已有卡片的来源保留原类型和仓库。迁移到其他仓库时，创建新来源后再迁移卡片。</p>}
      <label>排序<input name="sortOrder" type="number" min="0" step="1" max="2147483647" required defaultValue={source?.sortOrder ?? 0} /></label>
      <label className="market-admin-checkbox"><input name="enabled" type="checkbox" defaultChecked={source?.enabled ?? true} />启用来源</label>
    </fieldset>
    {error && <p className="market-admin-error" role="alert">{error}</p>}
    <footer className="modal-footer market-admin-actions">
      <button type="button" className="market-admin-button" disabled={busy} onClick={close}>取消</button>
      <button type="submit" className="solid-button" disabled={busy}>{busy ? '正在保存…' : '保存来源'}</button>
    </footer>
  </form>
}

type PreviewItem = Pick<CreateMarketItemInput, 'kind' | 'title' | 'summary' | 'iconUrl' | 'authorName' | 'authorAvatarUrl' | 'category' | 'tags'>
  & { browseUrl?: string }

export function MarketAdminPreview({ item, sourceName }: { item: PreviewItem; sourceName?: string }) {
  const [failedIcon, setFailedIcon] = useState('')
  const [failedAvatar, setFailedAvatar] = useState('')
  const icon = item.iconUrl
  const avatar = item.authorAvatarUrl
  const Icon = item.kind === 'plugin' ? Puzzle : Box

  return <article className="market-admin-preview" aria-label="卡片预览">
    <div className="market-admin-preview-heading">
      <span className="market-admin-preview-icon">{icon && failedIcon !== icon
        ? <img src={icon} alt="" referrerPolicy="no-referrer" onError={() => setFailedIcon(icon)} />
        : <Icon size={22} aria-hidden="true" />}</span>
      <div>
        <h3>{item.title}</h3>
        {item.authorName && <p className="market-admin-preview-author">
          <span className="market-admin-preview-avatar">{avatar && failedAvatar !== avatar
            ? <img src={avatar} alt="" referrerPolicy="no-referrer" onError={() => setFailedAvatar(avatar)} />
            : <UserRound size={12} aria-hidden="true" />}</span>
          {item.authorName}
        </p>}
      </div>
    </div>
    <p>{item.summary}</p>
    <div className="market-admin-preview-labels">
      {sourceName && <span>{sourceName}</span>}
      {item.category && <span>{item.category}</span>}
      {[...new Set(item.tags)].map(tag => <span key={tag}>#{tag}</span>)}
    </div>
    {item.browseUrl && <a className="market-admin-button" href={item.browseUrl} target="_blank" rel="noopener noreferrer">
      查看仓库<ExternalLink size={14} aria-hidden="true" />
    </a>}
  </article>
}

function itemValues(kind: MarketKind, form: HTMLFormElement) {
  const data = new FormData(form)
  const optional = (name: string) => read(data, name) || null
  const tags = [...new Set(read(data, 'tags').split(/\r?\n/).map(tag => tag.trim()).filter(Boolean))]
  return createMarketItemSchema.safeParse({
    kind, sourceCode: read(data, 'sourceCode'), title: read(data, 'title'), summary: read(data, 'summary'), tags,
    iconUrl: optional('iconUrl'), authorName: optional('authorName'), authorAvatarUrl: optional('authorAvatarUrl'),
    category: optional('category'), repoPath: String(data.get('repoPath') ?? ''), repoPathType: read(data, 'repoPathType'),
    repoRefType: optional('repoRefType'), repoRef: optional('repoRef'),
  })
}

export function MarketItemForm({ kind, item, sources, busy, close, save }: {
  kind: MarketKind
  item?: MarketItem
  sources: RepositoryMarketSource[]
  busy: boolean
  close: () => void
  save: (input: CreateMarketItemInput) => void
}) {
  const [refType, setRefType] = useState<string>(item?.repoRefType ?? '')
  const [preview, setPreview] = useState<CreateMarketItemInput>()
  const [error, setError] = useState('')

  function validate(form: HTMLFormElement) {
    if (busy) return
    const result = itemValues(kind, form)
    if (!result.success) {
      setError(fieldError(result.error.issues))
      return
    }
    setError('')
    return result.data
  }

  return <>
    <form className="market-admin-form" onSubmit={event => {
      event.preventDefault()
      const values = validate(event.currentTarget)
      if (values) save(values)
    }} hidden={!!preview}>
      <fieldset disabled={busy}>
        <label>来源<select name="sourceCode" aria-label="来源" required defaultValue={item?.sourceCode ?? sources[0]?.sourceCode ?? ''}>
          <option value="" disabled>选择来源</option>
          {sources.map(source => <option key={source.sourceCode} value={source.sourceCode}>
            {source.name}{source.enabled ? '' : '（已停用）'}
          </option>)}
        </select></label>
        <label>标题<input name="title" maxLength={80} required defaultValue={item?.title} autoFocus /></label>
        <label className="market-admin-wide">简介<textarea name="summary" rows={3} maxLength={500} required defaultValue={item?.summary} /></label>
        <label>图标地址<input name="iconUrl" type="url" maxLength={2048} defaultValue={item?.iconUrl ?? ''} /></label>
        <label>作者<input name="authorName" maxLength={128} defaultValue={item?.authorName ?? ''} /></label>
        <label>作者头像地址<input name="authorAvatarUrl" type="url" maxLength={2048} defaultValue={item?.authorAvatarUrl ?? ''} /></label>
        <label>分类<input name="category" maxLength={64} defaultValue={item?.category ?? ''} /></label>
        <label className="market-admin-wide">标签<textarea name="tags" rows={2} maxLength={820} defaultValue={item?.tags.join('\n') ?? ''}
          placeholder="每行一个标签" /></label>
        <label>仓库内路径<input name="repoPath" maxLength={1024} defaultValue={item?.repoPath ?? ''} placeholder="留空表示仓库根目录" /></label>
        <label>路径类型<select name="repoPathType" aria-label="路径类型" defaultValue={item?.repoPathType ?? 'directory'}>
          <option value="directory">目录</option><option value="file">文件</option>
        </select></label>
        <label>Git 引用类型<select name="repoRefType" aria-label="Git 引用类型" value={refType} onChange={event => setRefType(event.target.value)}>
          <option value="">来源默认分支</option><option value="branch">分支</option><option value="tag">标签</option><option value="commit">提交</option>
        </select></label>
        <label>Git 引用<input name="repoRef" maxLength={255} defaultValue={item?.repoRef ?? ''} disabled={!refType} required={!!refType} /></label>
      </fieldset>
      {error && <p className="market-admin-error" role="alert">{error}</p>}
      <footer className="modal-footer market-admin-actions">
        <button type="button" className="market-admin-button" disabled={busy} onClick={close}>取消</button>
        <button type="button" className="market-admin-button" disabled={busy || !sources.length} onClick={event => {
          const form = event.currentTarget.form
          if (form?.reportValidity()) setPreview(validate(form))
        }}>预览卡片</button>
        <button type="submit" className="solid-button" disabled={busy || !sources.length}>{busy ? '正在保存…' : '保存卡片'}</button>
      </footer>
    </form>
    {preview && <>
      <MarketAdminPreview item={preview} sourceName={sources.find(source => source.sourceCode === preview.sourceCode)?.name} />
      <footer className="modal-footer market-admin-actions">
        <button type="button" className="market-admin-button" disabled={busy} autoFocus onClick={() => setPreview(undefined)}>返回编辑</button>
        <button type="button" className="solid-button" disabled={busy} onClick={() => save(preview)}>{busy ? '正在保存…' : '保存卡片'}</button>
      </footer>
    </>}
  </>
}
