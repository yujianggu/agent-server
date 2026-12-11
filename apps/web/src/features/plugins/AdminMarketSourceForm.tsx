import { useState, type FormEvent } from 'react'
import { adminCreateMarketSourceSchema, type AdminCreateMarketSourceInput, type MarketSource } from '@agent-server/protocol'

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
  sourceCode: '来源编码', name: '来源名称', kind: '所属市场', sourceType: '官方类型',
  gitProvider: 'Git 平台', repoUrl: '仓库地址', defaultBranch: '默认分支', sortOrder: '排序',
}

function MarketSourceDetails({ source, marketName, close }: { source: MarketSource; marketName: string; close: () => void }) {
  const fields = [
    ['来源编码', source.sourceCode], ['来源名称', source.name],
    ['所属市场', marketName], ['官方类型', sourceTypeNames[source.sourceType]],
    ['Git 平台', source.gitProvider ? providerNames[source.gitProvider] : '—'], ['默认分支', source.defaultBranch ?? '—'],
    ['仓库地址', source.repoUrl ?? '—'], ['排序', String(source.sortOrder)], ['状态', source.enabled ? '已启用' : '已停用'],
  ]
  return <>
    <dl className="market-admin-source-details">{fields.map(([label, value]) =>
      <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    <footer className="modal-footer market-admin-actions">
      <button type="button" className="market-admin-button" onClick={close}>关闭</button>
    </footer>
  </>
}

export function AdminMarketSourceForm({ source, readOnly, busy, marketKinds, close, save }: SourceFormProps) {
  const [sourceType, setSourceType] = useState<MarketSource['sourceType']>(source?.sourceType ?? 'repository')
  const [selectedKind, setSelectedKind] = useState<string | undefined>(source?.kind)
  const [provider, setProvider] = useState<string | undefined>(source?.gitProvider ?? undefined)
  const [branch, setBranch] = useState(source ? source.defaultBranch ?? '' : 'main')
  const [error, setError] = useState('')

  const kinds = marketKinds.data ?? []
  const sourceMarketName = kinds.find(option => option.code === source?.kind)?.name
  if (readOnly && source) return <MarketSourceDetails source={source} marketName={sourceMarketName ?? source.kind} close={close} />

  const options = source && !sourceMarketName ? [{ code: source.kind, name: source.kind }, ...kinds] : kinds
  const preferredKind = selectedKind ?? (kinds.some(option => option.code === 'skill') ? 'skill' : kinds[0]?.code)
  const kind = options.find(option => option.code === preferredKind)?.code ?? ''
  const repository = sourceType === 'repository'
  const gitProvider = repository ? provider || 'github' : provider ?? ''
  const canSave = !!kind && (!marketKinds.loading || kind === source?.kind)

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || !canSave) return
    const data = new FormData(event.currentTarget)
    const read = (name: string) => String(data.get(name) ?? '').trim()
    const result = adminCreateMarketSourceSchema.safeParse({
      sourceCode: source?.sourceCode ?? read('sourceCode'), name: read('name'), kind, sourceType,
      gitProvider: gitProvider || null, repoUrl: read('repoUrl') || null, defaultBranch: branch.trim() || null,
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

  return <form className="market-admin-form" onSubmit={submit}>
    <fieldset disabled={busy}>
      <label>来源编码<input name="sourceCode" maxLength={64} defaultValue={source?.sourceCode} readOnly={!!source}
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
      <label>Git 平台<select name="gitProvider" required={repository} value={gitProvider}
        onChange={event => setProvider(event.target.value)}>
        {!repository && <option value="">未设置</option>}
        <option value="github">GitHub</option><option value="gitlab">GitLab</option>
      </select></label>
      <label>默认分支<input name="defaultBranch" maxLength={255} required={repository} value={branch}
        onChange={event => setBranch(event.target.value)} /></label>
      <label className="market-admin-wide">仓库地址<input name="repoUrl" type="url" maxLength={1024} required={repository}
        defaultValue={source?.repoUrl ?? ''} placeholder="https://git.example.com/team/catalog" /></label>
      <label>排序<input name="sortOrder" type="number" min="0" step="1" max="2147483647" required defaultValue={source?.sortOrder ?? 0} /></label>
      <label className="market-admin-checkbox"><input name="enabled" type="checkbox" defaultChecked={source?.enabled ?? true} />启用来源</label>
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
