import { useState, type FormEvent } from 'react'
import { adminCreateMarketSourceSchema, type AdminCreateMarketSourceInput, type MarketSource } from '@agent-server/protocol'
import { sourceSyncStatus, syncTime } from './market-sync-format'
import { MarketSourceAccess, readCredential, tokenMask } from './MarketSourceAccess'

type MarketOptions = {
  data?: { code: string; name: string }[]
  loading: boolean
  error: string
  reload: () => void
}

type SourceFormProps = {
  source?: MarketSource
  readOnly?: boolean
  busy: boolean
  marketKinds: MarketOptions
  close: () => void
  save: (input: AdminCreateMarketSourceInput) => void
}

export const sourceTypeNames = { official: '是', repository: '否' } as const
const providerNames = { github: 'GitHub', gitlab: 'GitLab' } as const
const fieldNames: Record<string, string> = {
  sourceCode: '来源编码', skillsRoot: '技能根目录', pluginsRoot: '插件根目录', name: '来源名称', kind: '所属市场', sourceType: '官方类型',
  gitProvider: 'Git 平台', repoUrl: '仓库地址', defaultBranch: '分支', sortOrder: '排序', credential: 'Git 用户名和 Access Token',
}

export function scanPath(repoUrl: string, branch: string, root = '', provider = 'github') {
  if (provider !== 'github') return root || '仓库根目录'
  // GitHub tree URLs already include the starting directory after the branch.
  try {
    const tree = decodeURIComponent(new URL(repoUrl).pathname.split('/').slice(3).join('/'))
    const prefix = 'tree/' + branch.trim() + '/'
    const directory = tree.startsWith(prefix) ? tree.slice(prefix.length).replace(/\/+$/, '') : ''
    return [directory, root].filter(Boolean).join('/') || '仓库根目录'
  } catch {
    return root || '仓库根目录'
  }
}

export function publicationHint(count?: number) {
  if (count === 0) return '暂无可展示内容，请同步或检查卡片状态。'
  return count === undefined ? '启用后用户可看到已上架卡片。' : '启用后用户将看到已上架的 ' + count + ' 张卡片。'
}

export function RepositoryVisibility({ source }: { source?: MarketSource }) {
  const [enabled, setEnabled] = useState(source?.enabled ?? false)
  const count = source?.sourceType === 'repository' ? source.publishedCount : 0
  return <>
    <label className="market-admin-checkbox"><input name="enabled" type="checkbox" checked={enabled}
      onChange={event => setEnabled(event.target.checked)} />在市场启用</label>
    <p className="market-admin-wide market-admin-hint">{enabled
      ? <>{publicationHint(count)}
        后续同步成功会更新市场内容。</>
      : '可先同步并检查内容，启用后用户才能看到已上架卡片。'}</p>
  </>
}

export function RepositoryRootFields({ code, kind, root, repoUrl, branch, provider }: {
  code: string; kind: string; root?: string; repoUrl: string; branch: string; provider: string
}) {
  const noun = kind === 'plugin' ? '插件' : '技能'
  const [directory, setDirectory] = useState(root ?? '')
  return <>
    <label>{noun}根目录<input name={kind + 'sRoot'} maxLength={1024} value={directory} onChange={event => setDirectory(event.target.value)}
      placeholder="留空从仓库地址对应的目录扫描" /></label>
    <label>本地版本分支<input readOnly value={code.trim() ? 'external/' + code.trim() : ''} placeholder="填写来源编码后自动生成" /></label>
    <span className="market-admin-wide market-admin-hint">公开仓库，仅读取。扫描 {branch || '待填写分支'} · {scanPath(repoUrl, branch, directory.trim(), provider)}。
      保存后可在来源列表同步{noun}。</span>
  </>
}

function ManagedBranches({ kind, readOnly }: { kind: string; readOnly?: boolean }) {
  return <span className="market-admin-hint">
    {!readOnly && '请使用私有仓库。'}草稿写入 <code>draft/shared</code>，上架版本写入 <code>market/shared</code>
    ，安装文件写入 <code>{kind === 'plugin' ? 'installed/plugins' : 'installed/shared'}</code>。
    {!readOnly && '修改「分支」不会改变这些业务分支。'}
  </span>
}

function MarketSourceDetails({ source, marketName, close }: { source: MarketSource; marketName: string; close: () => void }) {
  const repository = source.sourceType === 'repository'
  const root = source.kind === 'plugin' ? source.pluginsRoot : source.skillsRoot
  return <div className="market-admin-form">
    <dl className="market-admin-source-details">
      <div><dt>来源编码</dt><dd>{source.sourceCode}</dd></div>
      <div><dt>来源名称</dt><dd>{source.name}</dd></div>
      <div><dt>所属市场</dt><dd>{marketName}</dd></div>
      <div><dt>官方类型</dt><dd>{sourceTypeNames[source.sourceType]}</dd></div>
      <div><dt>Git 平台</dt><dd>{source.gitProvider ? providerNames[source.gitProvider] : '—'}</dd></div>
      <div><dt>分支</dt><dd>{source.defaultBranch ?? '—'}</dd></div>
      <div className="market-admin-wide"><dt>仓库地址</dt><dd>{source.repoUrl ?? '—'}</dd></div>
      {repository ? <>
        <div><dt>{source.kind === 'plugin' ? '插件' : '技能'}根目录</dt><dd>{root || '—'}</dd></div>
        <div><dt>本地版本分支</dt><dd>external/{source.sourceCode}</dd></div>
      </> : <>
        <div className="market-admin-wide"><dt>业务分支</dt><dd><ManagedBranches kind={source.kind} readOnly /></dd></div>
        {source.kind === 'plugin' ? <>
          <div><dt>Git 用户名</dt><dd>{source.gitUsername ?? (source.credentialConfigured ? '无法读取' : '未配置')}</dd></div>
          <div><dt>Access Token</dt><dd>{source.credentialConfigured ? tokenMask : '未配置'}</dd></div>
        </> : <div className="market-admin-wide"><dt>认证方式</dt><dd>Access Token（{source.credentialConfigured ? '已配置' : '未配置'}）</dd></div>}
      </>}
      <div><dt>排序</dt><dd>{source.sortOrder}</dd></div>
      <div><dt>状态</dt><dd>{source.enabled ? '已启用' : '已停用'}</dd></div>
      <div><dt>卡片总数</dt><dd>{source.skillCount ?? '—'}</dd></div>
      <div><dt>已上架数</dt><dd>{source.publishedCount ?? '—'}</dd></div>
      {repository && <>
        <div><dt>同步状态</dt><dd>{sourceSyncStatus(source.syncStatus)}</dd></div>
        <div><dt>最近同步时间</dt><dd>{syncTime(source.lastSyncedAt)}</dd></div>
        <div className="market-admin-wide"><dt>实际扫描目录</dt><dd>{scanPath(source.repoUrl, source.defaultBranch, root, source.gitProvider)}</dd></div>
      </>}
    </dl>
    <footer className="modal-footer market-admin-actions">
      <button type="button" className="market-admin-button" onClick={close}>关闭</button>
    </footer>
  </div>
}

export function AdminMarketSourceForm({ source, readOnly, busy, marketKinds, close, save }: SourceFormProps) {
  const [code, setCode] = useState(source?.sourceCode ?? '')
  const [sourceType, setSourceType] = useState<MarketSource['sourceType']>(source?.sourceType ?? 'repository')
  const [selectedKind, setSelectedKind] = useState<string | undefined>(source?.kind)
  const [provider, setProvider] = useState<string | undefined>(source?.gitProvider ?? undefined)
  const [repoUrl, setRepoUrl] = useState(source?.repoUrl ?? '')
  const [editedBranch, setBranch] = useState(source ? source.defaultBranch ?? '' : undefined)
  const [error, setError] = useState('')

  const kinds = marketKinds.data ?? []
  const sourceMarketName = kinds.find(option => option.code === source?.kind)?.name
  if (readOnly && source) return <MarketSourceDetails source={source} marketName={sourceMarketName ?? source.kind} close={close} />

  const options = source && !sourceMarketName ? [{ code: source.kind, name: source.kind }, ...kinds] : kinds
  const preferredKind = selectedKind ?? (kinds.some(option => option.code === 'skill') ? 'skill' : kinds[0]?.code)
  const kind = options.find(option => option.code === preferredKind)?.code ?? ''
  const repository = sourceType === 'repository'
  const branch = editedBranch ?? (repository ? 'main' : '')
  const probeBranch = repository ? branch.trim() || undefined : undefined
  const gitProvider = repository ? provider || 'github' : provider ?? ''
  const savedSource = !repository && source?.sourceType === 'official' && source.credentialConfigured &&
    source.kind === kind && source.gitProvider === gitProvider && source.repoUrl === repoUrl.trim() ? source : undefined
  const canSave = !!kind && (!marketKinds.loading || kind === source?.kind)

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || !canSave) return
    const data = new FormData(event.currentTarget)
    const read = (name: string) => String(data.get(name) ?? '').trim()
    const credential = repository ? undefined : readCredential(data, savedSource)
    const result = adminCreateMarketSourceSchema.safeParse({
      sourceCode: source?.sourceCode ?? read('sourceCode'), name: read('name'), kind, sourceType,
      gitProvider, repoUrl, defaultBranch: branch.trim() || null, ...(credential ? { credential } : {}),
      ...(repository ? { [kind + 'sRoot']: read(kind + 'sRoot') } : {}),
      sortOrder: Number(read('sortOrder')), enabled: data.has('enabled'),
    })
    if (!result.success) {
      const field = fieldNames[String(result.error.issues[0]?.path[0])]
      setError(field ? `请检查「${field}」的填写格式。` : '请检查表单填写格式。')
      return
    }
    setError('')
    save(result.data)
  }

  return <form className="market-admin-form" onSubmit={submit} onChange={() => { if (error) setError('') }}>
    <fieldset disabled={busy}>
      <label>来源编码<input name="sourceCode" maxLength={64} value={code} onChange={event => setCode(event.target.value)} readOnly={!!source}
        required autoFocus={!source} placeholder="enterprise-ai" /></label>
      <label>来源名称<input name="name" maxLength={80} defaultValue={source?.name} required autoFocus={!!source} /></label>
      <label>所属市场<select name="kind" required value={kind} disabled={marketKinds.loading || !options.length}
        onChange={event => setSelectedKind(event.target.value)}>
        {!kind && <option value="" disabled>{marketKinds.loading ? '正在加载…' : options.length ? '选择所属市场' : '暂无可用市场'}</option>}
        {options.map(option => <option key={option.code} value={option.code}>{option.name}</option>)}
      </select></label>
      <label>官方类型<select name="sourceType" value={sourceType}
        onChange={event => setSourceType(event.target.value === 'official' ? 'official' : 'repository')}>
        <option value="repository">{sourceTypeNames.repository}</option><option value="official">{sourceTypeNames.official}</option>
      </select></label>
      <label>Git 平台<select name="gitProvider" required value={gitProvider}
        onChange={event => setProvider(event.target.value)}>
        {!repository && <option value="" disabled>请选择 Git 平台</option>}
        <option value="github">GitHub</option><option value="gitlab">GitLab</option>
      </select></label>
      <label>分支<input name="defaultBranch" maxLength={255} required={repository} value={branch}
        onChange={event => setBranch(event.target.value)} /></label>
      <label className="market-admin-wide">仓库地址<input name="repoUrl" type="url" maxLength={1024} required
        value={repoUrl} onChange={event => setRepoUrl(event.target.value)} placeholder="https://git.example.com/team/catalog" /></label>
      {repository && <RepositoryRootFields key={kind} code={code} kind={kind} repoUrl={repoUrl} branch={branch} provider={gitProvider}
        root={kind === 'plugin' ? source?.pluginsRoot : source?.skillsRoot} />}
      {!repository && <div className="market-admin-wide"><ManagedBranches kind={kind} /></div>}
      <MarketSourceAccess key={JSON.stringify([sourceType, kind, gitProvider, repoUrl, probeBranch])} defaultBranch={probeBranch}
        gitProvider={gitProvider} repoUrl={repoUrl} kind={kind} sourceType={sourceType} savedSource={savedSource} />
      <label>排序<input name="sortOrder" type="number" min="0" step="1" max="2147483647" required defaultValue={source?.sortOrder ?? 0} /></label>
      {repository ? <RepositoryVisibility source={source} /> :
        <label className="market-admin-checkbox"><input name="enabled" type="checkbox" defaultChecked={source?.enabled ?? true} />启用来源</label>}
    </fieldset>
    {!marketKinds.loading && (marketKinds.error || !options.length) && <p className="market-admin-error" role="alert">
      <span>{marketKinds.error ? '无法读取 market_kinds 字典，请确认字典已启用。' : '暂无可用市场，请检查 market_kinds 字典。'}</span>{' '}
      <button type="button" className="text-button" onClick={marketKinds.reload}>重试</button>
    </p>}
    {error && <p className="market-admin-error" role="alert">{error}</p>}
    <footer className="modal-footer market-admin-actions">
      <button type="button" className="market-admin-button" disabled={busy} onClick={close}>取消</button>
      <button type="submit" className="solid-button" disabled={busy || !canSave}>{busy ? '正在保存…' : '保存来源'}</button>
    </footer>
  </form>
}
