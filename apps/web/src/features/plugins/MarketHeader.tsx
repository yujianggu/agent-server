import type { ReactNode, Ref } from 'react'
import { Search, type LucideIcon } from 'lucide-react'

export function MarketHeader({ title, description, icon: Icon, searchLabel, searchPlaceholder, searchRef, showSearch = true, query, onSearch, children }: {
  title: string
  description?: string
  icon: LucideIcon
  searchLabel: string
  searchPlaceholder?: string
  searchRef?: Ref<HTMLInputElement>
  showSearch?: boolean
  query: string
  onSearch: (query: string) => void
  children: ReactNode
}) {
  return <header className="market-header">
    <div className="market-heading">
      <span className="market-glyph"><Icon size={22} aria-hidden="true" /></span>
      <div>
        <h1 tabIndex={-1}>{title}</h1>
        {description && <p>{description}</p>}
      </div>
    </div>
    {(showSearch || children) && <div className="market-actions">
      {showSearch && <label className="search-field">
        <Search size={17} aria-hidden="true" />
        <input ref={searchRef} type="search" aria-label={searchLabel} placeholder={searchPlaceholder ?? searchLabel} value={query}
          onChange={event => onSearch(event.target.value)} />
      </label>}
      {children}
    </div>}
  </header>
}
