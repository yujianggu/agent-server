import { useState, type Ref } from 'react'
import { ArrowRight, PanelsTopLeft, Search } from 'lucide-react'
import { InternalLink, type Navigate } from '../../app/navigation'
import { businessSystemsUrl, quickSystemResults } from './model'
import type { BusinessSystemDirectoryRequest } from './queries'
import './business-systems.css'

export function DirectoryStatus({ directory }: { directory: BusinessSystemDirectoryRequest }) {
  if (directory.error) return <div className="business-systems-status">
    <p role="alert">{directory.error}</p>
    <button type="button" className="text-button" onClick={directory.reload}>重试</button>
  </div>
  return <p className="business-systems-status" role="status">正在加载业务系统…</p>
}

export function BusinessSystemQuickList({ directory, navigate, searchRef }: {
  directory: BusinessSystemDirectoryRequest
  navigate: Navigate
  searchRef?: Ref<HTMLInputElement>
}) {
  const [search, setSearch] = useState('')
  const results = directory.data && quickSystemResults(directory.data, search)
  return <div className="business-system-quick-content">
    <h2>业务系统</h2>
    <label className="search-field business-system-quick-search">
      <Search size={16} aria-hidden="true" />
      <input type="search" aria-label="搜索系统名称" placeholder="搜索系统名称" ref={searchRef}
        value={search} onChange={(event) => setSearch(event.target.value)} />
    </label>
    {!results ? <DirectoryStatus directory={directory} /> : results.length ? <ul className="business-system-quick-results">
      {results.map(({ id, categoryId, name }) => <li key={id}>
        <InternalLink className="business-system-quick-item" href={businessSystemsUrl({ systemId: id, categoryId })} navigate={navigate}>
          <span className="business-system-glyph"><PanelsTopLeft size={15} aria-hidden="true" /></span>
          <span>{name}</span>
        </InternalLink>
      </li>)}
    </ul> : <p className="business-systems-status" role="status">{search.trim() ? '未找到匹配的业务系统' : '暂无业务系统'}</p>}
    <InternalLink className="business-system-quick-all" href={businessSystemsUrl()} navigate={navigate}>
      查看全部系统<ArrowRight size={16} aria-hidden="true" />
    </InternalLink>
  </div>
}
