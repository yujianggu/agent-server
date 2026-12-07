import { useCallback, useState, type ReactNode } from 'react'
import { Box, Check, Copy, ExternalLink, Puzzle, UserRound } from 'lucide-react'
import type { MarketItem, MarketKind } from '@agent-server/protocol'
import { useProjectPages, useProjectRequest } from '../projects/queries'
import { ProjectStatus } from '../projects/ProjectStatus'
import { MarketAdmin } from './MarketAdmin'
import { MarketHeader } from './MarketHeader'
import { marketApi } from './market-api'
import './market.css'

const publicationDate = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium' })

function CatalogImage({ url, className, fallback }: { url: string | null; className: string; fallback: ReactNode }) {
  const [failed, setFailed] = useState<string>()
  return <span className={className} aria-hidden="true">
    {url && failed !== url ? <img src={url} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(url)} /> : fallback}
  </span>
}

function MarketCard({ item, copied, copy }: { item: MarketItem; copied: boolean; copy: (item: MarketItem) => Promise<void> }) {
  const Icon = item.kind === 'skill' ? Box : Puzzle
  return <article className="market-card" aria-label={item.title}>
    <header className="market-card-heading">
      <CatalogImage url={item.iconUrl} className="market-card-icon" fallback={<Icon size={22} />} />
      <div>
        <h2>{item.title}</h2>
        {item.authorName && <p className="market-card-author">
          <CatalogImage url={item.authorAvatarUrl} className="market-card-avatar" fallback={<UserRound size={12} />} />
          <span>{item.authorName}</span>
        </p>}
      </div>
    </header>
    <p className="market-card-description">{item.summary}</p>
    {(item.category || item.tags.length > 0) && <ul className="market-card-labels" aria-label="分类和标签">
      {item.category && <li className="market-card-category">{item.category}</li>}
      {item.tags.map(tag => <li key={tag}>{tag}</li>)}
    </ul>}
    <footer className="market-card-footer">
      <div className="market-card-meta">
        <span>{item.sourceName}</span>
        {item.publishedAt && <time dateTime={item.publishedAt}>{publicationDate.format(new Date(item.publishedAt))}上架</time>}
      </div>
      <div className="market-card-actions">
        <a className="market-card-link" href={item.browseUrl} target="_blank" rel="noopener noreferrer">
          <ExternalLink size={15} aria-hidden="true" />查看仓库
        </a>
        <button type="button" className="icon-button market-copy" aria-label="复制链接" title={copied ? '已复制' : '复制链接'} onClick={() => void copy(item)}>
          {copied ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
        </button>
      </div>
    </footer>
  </article>
}

export function MarketCatalog({ kind }: { kind: MarketKind }) {
  const [query, setQuery] = useState('')
  const [sourceCode, setSourceCode] = useState('')
  const [category, setCategory] = useState('')
  const [copyNotice, setCopyNotice] = useState<{ id: string; text: string; error: boolean }>()
  const [classification, setClassification] = useState<{ sourceCode: string; values: string[] }>()
  const loadSources = useCallback((signal: AbortSignal) => marketApi.sources(kind, signal), [kind])
  const sources = useProjectRequest(loadSources, '市场来源加载失败。')
  const enabledSourceCode = sources.data?.sources.some(source => source.sourceCode === sourceCode) ? sourceCode : ''
  const term = query.trim()
  const load = useCallback(async (cursor: string | undefined, signal: AbortSignal) => {
    const page = await marketApi.items({ kind, sourceCode: enabledSourceCode, category, q: term, cursor }, signal)
    if (!cursor && !signal.aborted) setClassification({ sourceCode: enabledSourceCode, values: page.categories })
    return page
  }, [kind, enabledSourceCode, category, term])
  const listing = useProjectPages<MarketItem>(load, '市场条目加载失败。')
  const items = [...new Map(listing.page?.items.map(item => [item.id, item])).values()]
  const availableCategories = classification?.sourceCode === enabledSourceCode ? classification.values : []
  const categories = category && !availableCategories.includes(category) ? [...availableCategories, category] : availableCategories
  const kindName = kind === 'skill' ? '技能' : '插件'
  const title = kindName + '市场'

  function reload() {
    sources.reload()
    listing.reload()
  }

  async function copy(item: MarketItem) {
    try {
      await navigator.clipboard.writeText(item.browseUrl)
      setCopyNotice({ id: item.id, text: '已复制 ' + item.title + ' 的仓库链接。', error: false })
    } catch {
      setCopyNotice({ id: item.id, text: '无法复制链接。可通过「查看仓库」打开并复制地址。', error: true })
    }
  }

  return <div className="plugin-page market-catalog">
    <MarketHeader title={title} description={kind === 'skill' ? '浏览工作区已上架的技能。' : '浏览工作区已上架的插件。'}
      icon={kind === 'skill' ? Box : Puzzle} searchLabel={'搜索' + kindName} query={query}
      onSearch={value => { setQuery(value.slice(0, 120)); setCopyNotice(undefined) }}>
      {sources.data?.canManage && <MarketAdmin kind={kind} onChanged={reload} />}
    </MarketHeader>
    <div className="market-filters" role="group" aria-label="市场筛选">
      <label>来源<select aria-label="来源" value={enabledSourceCode} disabled={!sources.data}
        onChange={event => { setSourceCode(event.target.value); setCategory(''); setCopyNotice(undefined) }}>
        <option value="">全部来源</option>
        {sources.data?.sources.map(source => <option value={source.sourceCode} key={source.sourceCode}>{source.name}</option>)}
      </select></label>
      <label>分类<select aria-label="分类" value={category} onChange={event => { setCategory(event.target.value); setCopyNotice(undefined) }}>
        <option value="">全部分类</option>
        {categories.map(name => <option value={name} key={name}>{name}</option>)}
      </select></label>
    </div>
    <ProjectStatus error={sources.error} loading={false} reload={sources.reload} label="" />
    <ProjectStatus error={listing.error} loading={!listing.page && listing.loading} reload={listing.reload} label="正在加载市场条目…" />
    {!!items.length && <section aria-label={title + '条目'} className="market-card-grid">
      {items.map(item => <MarketCard item={item} copied={copyNotice?.id === item.id && !copyNotice.error} copy={copy} key={item.id} />)}
    </section>}
    {listing.page && !listing.loading && !items.length && <p className="market-empty">
      {term || enabledSourceCode || category ? '没有符合条件的' + kindName : '暂无已上架' + kindName}
    </p>}
    {listing.moreError && <p className="market-notice" role="alert">{listing.moreError}</p>}
    {listing.page?.nextCursor && <button type="button" className="market-card-link market-more"
      disabled={listing.loading || listing.moreLoading} onClick={() => void listing.loadMore()}>
      {listing.moreLoading ? '正在加载…' : listing.moreError ? '重试加载更多' : '加载更多'}
    </button>}
    {copyNotice && <p className="market-notice" role={copyNotice.error ? 'alert' : 'status'}>{copyNotice.text}</p>}
  </div>
}
