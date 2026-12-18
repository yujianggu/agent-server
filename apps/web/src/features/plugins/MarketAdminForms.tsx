import { useState, type FormEvent } from 'react'
import { Select } from '../../app/Select'
import { useProjectRequest } from '../projects/queries'
import { managedPluginsApi } from './managed-plugins-api'
import { managedSkillsApi } from './managed-skills-api'
import { MarketSkillProfile } from './MarketSkillProfile'
import { RepositoryRootFields, RepositoryVisibility } from './AdminMarketSourceForm'
import { Box, ExternalLink, Puzzle, UserRound } from 'lucide-react'
import {
  createMarketItemSchema, createMarketSourceSchema,
  type CreateMarketItemInput, type CreateMarketSourceInput, type MarketItem, type MarketKind, type RepositoryMarketSource,
} from '@agent-server/protocol'

const fieldNames: Record<string, string> = {
  sourceCode: '来源编码', skillsRoot: '技能根目录', pluginsRoot: '插件根目录', kind: '所属市场', name: '来源名称', gitProvider: 'Git 平台', repoUrl: '仓库地址', defaultBranch: '分支',
  sortOrder: '排序', title: '标题', summary: '简介', iconUrl: '图标地址', authorName: '作者',
  authorAvatarUrl: '作者头像地址', category: '分类', tags: '标签', repoPath: '仓库内路径',
  repoPathType: '路径类型', repoRefType: 'Git 引用类型', repoRef: 'Git 引用',
}

function fieldError(issues: readonly { path: readonly PropertyKey[] }[], drawer?: MarketKind) {
  const field = String(issues[0]?.path[0] ?? '')
  const label = drawer && field === 'title' ? (drawer === 'plugin' ? '插件名称' : '技能名称') : fieldNames[field]
  return label ? `请检查「${label}」的填写格式。` : '请检查表单填写格式。'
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
  const [selectedKind, setKind] = useState<string>(source?.kind ?? kind)
  const [code, setCode] = useState(source?.sourceCode ?? '')
  const [provider, setProvider] = useState<string>(source?.gitProvider ?? 'github')
  const [repoUrl, setRepoUrl] = useState(source?.repoUrl ?? '')
  const [branch, setBranch] = useState(source?.defaultBranch ?? 'main')

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const data = new FormData(event.currentTarget)
    const result = createMarketSourceSchema.safeParse({
      sourceCode: source?.sourceCode ?? read(data, 'sourceCode'), name: read(data, 'name'), gitProvider: read(data, 'gitProvider'),
      kind: source ? read(data, 'kind') : kind, repoUrl: read(data, 'repoUrl'), defaultBranch: read(data, 'defaultBranch'),
      [selectedKind + 'sRoot']: read(data, selectedKind + 'sRoot'),
      enabled: data.has('enabled'), sortOrder: Number(read(data, 'sortOrder')),
    })
    if (!result.success) return setError(fieldError(result.error.issues))
    setError('')
    save(result.data)
  }

  return <form className="market-admin-form" onSubmit={submit}>
    <fieldset disabled={busy}>
      <label>来源编码<input name="sourceCode" maxLength={64} readOnly={!!source} required value={code} onChange={event => setCode(event.target.value)}
        placeholder="enterprise-ai" autoFocus={!source} /></label>
      <label>来源名称<input name="name" maxLength={80} required defaultValue={source?.name} autoFocus={!!source} /></label>
      <label>所属市场{source ? <select name="kind" value={selectedKind} onChange={event => setKind(event.target.value)}>
        {catalogMarketOptions.map(value => <option key={value.code} value={value.code}>{value.name}</option>)}
      </select> : <input readOnly value={kind === 'plugin' ? '插件' : '技能'} />}</label>
      <label>Git 平台<select name="gitProvider" aria-label="Git 平台" value={provider} onChange={event => setProvider(event.target.value)}>
        <option value="github">GitHub</option><option value="gitlab">GitLab</option>
      </select></label>
      <label>分支<input name="defaultBranch" maxLength={255} required value={branch} onChange={event => setBranch(event.target.value)} /></label>
      <label className="market-admin-wide">仓库地址<input name="repoUrl" type="url" maxLength={1024} required
        value={repoUrl} onChange={event => setRepoUrl(event.target.value)} placeholder="https://git.example.com/team/catalog" /></label>
      <RepositoryRootFields key={selectedKind} code={code} kind={selectedKind} repoUrl={repoUrl} branch={branch} provider={provider}
        root={selectedKind === 'plugin' ? source?.pluginsRoot : source?.skillsRoot} />
      {source && <p className="market-admin-hint market-admin-wide">已有卡片的来源保留原类型和仓库。迁移到其他仓库时，创建新来源后再迁移卡片。</p>}
      <label>排序<input name="sortOrder" type="number" min="0" step="1" max="2147483647" required defaultValue={source?.sortOrder ?? 0} /></label>
      <RepositoryVisibility source={source} />
    </fieldset>
    {error && <p className="market-admin-error" role="alert">{error}</p>}
    <footer className="modal-footer market-admin-actions">
      <button type="button" className="market-admin-button" disabled={busy} onClick={close}>取消</button>
      <button type="submit" className="solid-button" disabled={busy}>{busy ? '正在保存…' : '保存来源'}</button>
    </footer>
  </form>
}

type PreviewItem = Pick<CreateMarketItemInput, 'kind' | 'title' | 'summary' | 'iconUrl' | 'authorName' | 'authorAvatarUrl' | 'category' | 'tags'>
  & Partial<Pick<MarketItem, 'browseUrl' | 'skillCode' | 'pluginCode' | 'version'>>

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
      {item.kind === 'skill' && <span>技能代号 {item.skillCode ? <code>{item.skillCode}</code> : '保存时从 SKILL.md 读取'}</span>}
      {item.kind === 'plugin' && <span>插件代号 {item.pluginCode ? <code>{item.pluginCode}</code> : '保存时从 plugin.json 读取'}</span>}
      {item.version && <span>v{item.version}</span>}
      {item.category && <span>{item.category}</span>}
      {[...new Set(item.tags)].map(tag => <span key={tag}>#{tag}</span>)}
    </div>
    {item.browseUrl && <a className="market-admin-button" href={item.browseUrl} target="_blank" rel="noopener noreferrer">
      查看仓库<ExternalLink size={14} aria-hidden="true" />
    </a>}
  </article>
}

function itemValues(kind: MarketKind, form: HTMLFormElement, synced?: MarketItem) {
  const data = new FormData(form)
  const optional = (name: string) => read(data, name) || null
  const tags = [...new Set(read(data, 'tags').split(/\r?\n/).map(tag => tag.trim()).filter(Boolean))]
  return createMarketItemSchema.safeParse({
    kind, sourceCode: synced?.sourceCode ?? read(data, 'sourceCode'), title: read(data, 'title'), summary: read(data, 'summary'), tags,
    iconUrl: optional('iconUrl'), authorName: optional('authorName'), authorAvatarUrl: optional('authorAvatarUrl'),
    category: optional('category'), repoPath: String(data.get('repoPath') ?? ''), repoPathType: synced?.repoPathType ?? read(data, 'repoPathType'),
    repoRefType: synced?.repoRefType ?? optional('repoRefType'), repoRef: optional('repoRef'),
  })
}

function MarketCategory({ kind, category }: { kind: MarketKind; category?: string | null }) {
  const api = kind === 'plugin' ? managedPluginsApi : managedSkillsApi
  const categories = useProjectRequest(api.marketCategories, kind === 'plugin' ? '无法读取插件市场分类。' : '无法读取技能市场分类。')
  const names = new Set(categories.data?.items.map(item => item.name))
  if (category) names.add(category)
  return <div>
    <label>分类<Select name="category" defaultValue={category ?? ''}>
      <option value="">{categories.loading ? '正在加载分类…' : '未分类'}</option>
      {Array.from(names, name => <option key={name} value={name}>{name}</option>)}
    </Select></label>
    {categories.error && <p role="alert">{categories.error} <button type="button" className="text-button" onClick={categories.reload}>重试</button></p>}
  </div>
}

export function MarketItemForm({ kind, item, sources, busy, close, save, submitError, drawer = false }: {
  kind: MarketKind
  item?: MarketItem
  sources: RepositoryMarketSource[]
  busy: boolean
  close: () => void
  save: (input: CreateMarketItemInput) => void
  submitError?: string
  drawer?: boolean
}) {
  const [refType, setRefType] = useState<string>(item?.repoRefType ?? '')
  const [preview, setPreview] = useState<CreateMarketItemInput>()
  const [error, setError] = useState('')
  const sameTarget = item && preview && item.sourceCode === preview.sourceCode && item.repoPath === preview.repoPath
    && item.repoPathType === preview.repoPathType && item.repoRefType === preview.repoRefType && item.repoRef === preview.repoRef

  function validate(form: HTMLFormElement) {
    if (busy) return
    const result = itemValues(kind, form, item?.syncManaged ? item : undefined)
    if (!result.success) {
      setError(fieldError(result.error.issues, drawer ? kind : undefined))
      return
    }
    setError('')
    return result.data
  }

  const sourceField = <label className={drawer ? 'market-admin-wide' : undefined}>来源<Select name="sourceCode" aria-label="来源" disabled={item?.syncManaged} required defaultValue={item?.sourceCode ?? sources[0]?.sourceCode ?? ''}>
    <option value="" disabled>选择来源</option>
    {sources.map(source => <option key={source.sourceCode} value={source.sourceCode}>
      {source.name}{source.enabled ? '' : '（已停用）'}
    </option>)}
  </Select></label>

  return <>
    <form className="market-admin-form" onSubmit={event => {
      event.preventDefault()
      const values = validate(event.currentTarget)
      if (values) save(values)
    }} hidden={!!preview}>
      <fieldset disabled={busy}>
        {drawer ? <MarketSkillProfile kind={kind} item={item} /> : <>
          {sourceField}
          <label>标题<input name="title" maxLength={80} required defaultValue={item?.title} autoFocus /></label>
        </>}
        <label className="market-admin-wide">简介<textarea name="summary" rows={3} maxLength={500} required defaultValue={item?.summary} /></label>
        {!drawer && <>
          <label>图标地址<input name="iconUrl" type="url" maxLength={2048} defaultValue={item?.iconUrl ?? ''} /></label>
          <label>作者<input name="authorName" maxLength={128} defaultValue={item?.authorName ?? ''} /></label>
          <label>作者头像地址<input name="authorAvatarUrl" type="url" maxLength={2048} defaultValue={item?.authorAvatarUrl ?? ''} /></label>
        </>}
        <MarketCategory kind={kind} category={item?.category} />
        <label className={drawer ? undefined : 'market-admin-wide'}>标签<textarea name="tags" rows={2} maxLength={820} defaultValue={item?.tags.join('\n') ?? ''}
          placeholder="每行一个标签" /></label>
        {drawer && <>
          <h3 className="skill-card-section market-admin-wide">仓库信息</h3>
          {sourceField}
        </>}
        <label>仓库内路径<input name="repoPath" readOnly={item?.syncManaged} maxLength={1024} defaultValue={item?.repoPath ?? ''} placeholder="留空表示仓库根目录" /></label>
        <label>路径类型<Select name="repoPathType" disabled={item?.syncManaged} aria-label="路径类型" defaultValue={item?.repoPathType ?? 'directory'}>
          <option value="directory">目录</option><option value="file">文件</option>
        </Select></label>
        <label>Git 引用类型<Select name="repoRefType" disabled={item?.syncManaged} aria-label="Git 引用类型" value={refType} onChange={event => setRefType(event.target.value)}>
          <option value="">来源分支</option><option value="branch">分支</option><option value="tag">标签</option><option value="commit">提交</option>
        </Select></label>
        <label>Git 引用<input name="repoRef" readOnly={item?.syncManaged} maxLength={255} defaultValue={item?.repoRef ?? ''} disabled={!refType} required={!!refType} /></label>
        {item?.syncManaged ? <p className="market-admin-wide market-admin-hint">
          {drawer ? '内部版本 ' : <>{kind === 'plugin' ? '插件' : '技能'}代号 <code>{item.pluginCode || item.skillCode}</code> · </>}v{item.version}。来源、仓库内路径和 Git 引用由同步任务维护。
        </p> : kind === 'plugin' ? <p className="market-admin-wide market-admin-hint">
          {!drawer && item?.pluginCode && <>已保存的插件代号为 <code>{item.pluginCode}</code>。<br /></>}
          保存时，系统从 <code>.codex-plugin/plugin.json</code> 读取 <code>name</code> 作为插件代号。
          同一来源内代号须唯一。发布后可查看仓库，完成同步后才能安装。
        </p> : <p className="market-admin-wide market-admin-hint">
          {!drawer && item?.skillCode && <>已保存的技能代号为 <code>{item.skillCode}</code>。<br /></>}
          新建卡片、变更仓库目标或上架时，系统从技能目录下的 <code>SKILL.md</code> 读取 <code>name</code> 作为技能代号。
          同一来源内代号须唯一，草稿和已下架卡片也占用代号。不同来源可使用相同代号。
        </p>}
      </fieldset>
      {!preview && (error || submitError) && <p className="market-admin-error" role="alert">{error || submitError}</p>}
      <footer className="modal-footer market-admin-actions">
        <button type="button" className="market-admin-button" disabled={busy} onClick={close}>取消</button>
        {!drawer && <button type="button" className="market-admin-button" disabled={busy || !sources.length} onClick={event => {
          const form = event.currentTarget.form
          if (form?.reportValidity()) setPreview(validate(form))
        }}>预览卡片</button>}
        <button type="submit" className="solid-button" disabled={busy || !sources.length}>{busy ? '正在保存…' : '保存卡片'}</button>
      </footer>
    </form>
    {preview && <>
      <MarketAdminPreview item={sameTarget ? { ...preview, skillCode: item.skillCode, pluginCode: item.pluginCode, version: item.version } : preview}
        sourceName={sources.find(source => source.sourceCode === preview.sourceCode)?.name} />
      {submitError && <p className="market-admin-error" role="alert">{submitError}</p>}
      <footer className="modal-footer market-admin-actions">
        <button type="button" className="market-admin-button" disabled={busy} autoFocus onClick={() => setPreview(undefined)}>返回编辑</button>
        <button type="button" className="solid-button" disabled={busy} onClick={() => save(preview)}>{busy ? '正在保存…' : '保存卡片'}</button>
      </footer>
    </>}
  </>
}
