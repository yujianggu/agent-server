import { useRef, useState, type ReactNode } from 'react'
import { adminSkillInstallationsSchema, type AdminSkillInstallation, type MarketKind } from '@agent-server/protocol'
import { Search } from 'lucide-react'
import { Select } from '../../app/Select'
import { Modal } from '../../app/Modal'
import { MarketAdminPagination, MarketAdminSearch } from '../plugins/MarketAdminDirectory'
import { syncTime } from '../plugins/market-sync-format'
import { useInstallationDirectory } from './installation-directory'
import { installationsPath, packageLabel } from './system-skills'
import './admin-skill-installations.css'

const sources = (kind: MarketKind) => ({ mine: '我的' + packageLabel[kind], market: '官方市场', repository: '外部市场' })
const emptyFilters = { keyword: '', scope: '', source: '' }
type Filters = typeof emptyFilters

function InstallationFilters({ kind, apply }: { kind: MarketKind; apply: (filters: Filters) => void }) {
  return <MarketAdminSearch label={'用户安装' + packageLabel[kind] + '查询'} locked={false} apply={fields => apply({
    keyword: String(fields.get('keyword') ?? '').trim(),
    scope: String(fields.get('scope') ?? ''),
    source: String(fields.get('source') ?? ''),
  })} reset={() => apply({ ...emptyFilters })}>
    <label>关键词<span className="search-field">
      <Search size={16} aria-hidden="true" />
      <input name="keyword" type="search" maxLength={120} placeholder={'搜索用户、' + packageLabel[kind] + '代号、名称或项目'} />
    </span></label>
    <label>安装位置<Select name="scope" defaultValue="">
      <option value="">全部位置</option><option value="user">个人</option><option value="project">项目</option>
    </Select></label>
    <label>安装来源<Select name="source" defaultValue="">
      <option value="">全部来源</option>
      {Object.entries(sources(kind)).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </Select></label>
  </MarketAdminSearch>
}

function InstallationDetails({ kind, item, close }: { kind: MarketKind; item: AdminSkillInstallation; close: () => void }) {
  return <Modal title="安装详情" close={close} className="admin-drawer market-source-drawer">
    <div className="market-admin-form">
      <dl className="market-admin-source-details">
        <div><dt>用户</dt><dd>{item.owner.displayName || '—'}</dd></div>
        <div><dt>用户名</dt><dd>{item.owner.username}</dd></div>
        <div><dt>{packageLabel[kind]}代号</dt><dd><code>{item.skillCode}</code></dd></div>
        <div><dt>{packageLabel[kind]}名称</dt><dd>{item.name}</dd></div>
        <div><dt>安装位置</dt><dd>{item.project ? '项目' : '个人'}</dd></div>
        <div><dt>安装版本</dt><dd>v{item.version}</dd></div>
        {kind === 'plugin' && <>
          <div><dt>清单版本</dt><dd>{item.packageVersion ?? '—'}</dd></div>
          <div><dt>内置技能数</dt><dd>{item.skillCount ?? '—'}</dd></div>
        </>}
        {item.project && <>
          <div><dt>项目名称</dt><dd>{item.project.name}</dd></div>
          <div><dt>项目 ID</dt><dd>{item.project.id}</dd></div>
        </>}
        <div><dt>安装来源</dt><dd>{sources(kind)[item.source]}</dd></div>
        {item.sourceName && <div><dt>来源名称</dt><dd>{item.sourceName}</dd></div>}
        <div><dt>安装时间</dt><dd><time dateTime={item.installedAt}>{syncTime(item.installedAt)}</time></dd></div>
      </dl>
    </div>
  </Modal>
}

function InstallationRow({ kind, item }: { kind: MarketKind; item: AdminSkillInstallation }) {
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  return <tr>
    <th scope="row">{item.owner.displayName || item.owner.username}
      {item.owner.displayName && item.owner.displayName !== item.owner.username && <p className="admin-market-code">{item.owner.username}</p>}
    </th>
    <td>
      <button type="button" className="admin-market-title text-button" aria-haspopup="dialog" ref={button}
        onClick={() => setOpen(true)}><code>{item.skillCode}</code></button>
      <p className="admin-market-code">v{item.version}</p>
      {open && <InstallationDetails kind={kind} item={item} close={() => {
        setOpen(false)
        requestAnimationFrame(() => button.current?.focus({ preventScroll: true }))
      }} />}
    </td>
    <td>{item.name}</td>
    <td>{item.project ? <>项目<p className="admin-market-code">{item.project.name}</p></> : '个人'}</td>
    <td>{sources(kind)[item.source]}{item.sourceName && <p className="admin-market-code">{item.sourceName}</p>}</td>
    <td><time dateTime={item.installedAt}>{syncTime(item.installedAt)}</time></td>
  </tr>
}

export function AdminSkillInstallations({ kind, header }: { kind: MarketKind; header: ReactNode }) {
  const title = '用户安装' + packageLabel[kind]
  const { data, error, loading, reload, apply, table, pagination } = useInstallationDirectory(
    installationsPath(kind), adminSkillInstallationsSchema, emptyFilters, '无法加载' + title + '。',
  )

  return <section className="admin-market-workspace admin-market-table-workspace">
    {header}
    <div className="admin-market-directory">
      <InstallationFilters kind={kind} apply={apply} />
      <div className="admin-market-table-scroll" ref={table} role="region" aria-label={packageLabel[kind] + '安装记录'} tabIndex={0} aria-busy={loading}>
        <table className="admin-market-table admin-installations-table" aria-label={title}>
          <thead><tr>
            <th scope="col">用户</th><th scope="col">{packageLabel[kind]}代号</th><th scope="col">{packageLabel[kind]}名称</th>
            <th scope="col">安装位置</th><th scope="col">安装来源</th><th scope="col">安装时间</th>
          </tr></thead>
          <tbody>
            {data?.items.map(item => <InstallationRow kind={kind} key={item.id} item={item} />)}
            {!data?.items.length && <tr><td colSpan={6} className="admin-market-table-message">
              {loading ? <span role="status">正在加载安装记录…</span> : error ? <span role="alert">{error}{' '}
                <button type="button" className="text-button" onClick={reload}>重试</button></span> : '暂无符合条件的安装记录'}
            </td></tr>}
          </tbody>
        </table>
      </div>
      <MarketAdminPagination label={title + '分页'} {...pagination} />
    </div>
  </section>
}
