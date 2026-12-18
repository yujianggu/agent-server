import { useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, Trash2 } from 'lucide-react'
import { Select } from '../../app/Select'
import './market-admin-directory.css'

export const marketStatusLabels = { draft: '草稿', published: '已上架', unlisted: '已下架' } as const

export function MarketSelectionActions({ count, locked, remove, children }: {
  count: number; locked: boolean; remove: () => void; children?: ReactNode
}) {
  return <div className="market-source-selection">
    <span aria-live="polite">{count > 0 && `已选 ${count} 项`}</span>
    {children}
    <button type="button" className="market-admin-button market-admin-delete" disabled={locked || !count} onClick={remove}>
      <Trash2 size={15} aria-hidden="true" />删除
    </button>
  </div>
}

export function MarketSelectPage({ count, total, locked, select }: {
  count: number; total: number; locked: boolean; select: (all: boolean) => void
}) {
  return <input className="market-source-check" type="checkbox" aria-label="全选当前页"
    checked={total > 0 && count === total} disabled={locked || !total}
    ref={input => { if (input) input.indeterminate = count > 0 && count < total }}
    onChange={event => select(event.target.checked)} />
}

const pageSizes = [10, 20, 50]

export function MarketAdminSearch({ label, children, locked, apply, reset }: {
  label: string; children: ReactNode; locked: boolean; apply: (fields: FormData) => void; reset: () => void
}) {
  return <form className="admin-market-search" role="search" aria-label={label} onSubmit={event => {
    event.preventDefault()
    apply(new FormData(event.currentTarget))
  }} onReset={reset}>
    <div className="admin-market-search-fields">{children}</div>
    <div className="admin-market-search-actions">
      <button type="submit" className="solid-button" disabled={locked}>查询</button>
      <button type="reset" className="market-admin-button" disabled={locked}>重置</button>
    </div>
  </form>
}

export function MarketAdminPagination({ label, total, page, pageSize, filters, disabled, selectPage, selectPageSize }: {
  label: string; total?: number; page: number; pageSize: number; filters: object; disabled: boolean
  selectPage: (next: number) => void; selectPageSize: (next: number) => void
}) {
  const [jump, setJump] = useState<{ filters: object; page: number; total: number | undefined; text: string }>()
  const lastPage = total === undefined ? page : Math.max(1, Math.ceil(total / pageSize))
  const firstShown = Math.max(1, Math.min(page - 2, lastPage - 4))
  const shownPages = Array.from({ length: Math.min(5, lastPage) }, (_, index) => firstShown + index)

  function goToPage(next: number) {
    setJump(undefined)
    selectPage(next)
  }

  return <nav className="admin-market-pagination" aria-label={label}>
    <span className="admin-market-total" aria-live="polite">共 {total ?? '—'} 条</span>
    <Select aria-label="每页条数" value={pageSize} disabled={disabled} onChange={event => {
      setJump(undefined)
      selectPageSize(Number(event.target.value))
    }}>
      {pageSizes.map(size => <option key={size} value={size}>{size} 条/页</option>)}
    </Select>
    <div className="admin-market-page-numbers">
      <button type="button" className="icon-button" aria-label="上一页" disabled={disabled || page === 1}
        onClick={() => goToPage(page - 1)}><ChevronLeft size={17} aria-hidden="true" /></button>
      {shownPages.map(number => <button type="button" key={number} className="icon-button" aria-label={`第 ${number} 页`}
        aria-current={number === page ? 'page' : undefined} disabled={disabled} onClick={() => goToPage(number)}>{number}</button>)}
      <button type="button" className="icon-button" aria-label="下一页" disabled={disabled || page === lastPage}
        onClick={() => goToPage(page + 1)}><ChevronRight size={17} aria-hidden="true" /></button>
    </div>
    <form className="admin-market-jump" onSubmit={event => {
      event.preventDefault()
      const next = Number(new FormData(event.currentTarget).get('page'))
      if (!disabled && Number.isInteger(next) && next >= 1 && next <= lastPage) goToPage(next)
    }}>
      <button type="submit" className="text-button" disabled={disabled}>前往</button>
      <input type="number" name="page" min={1} max={lastPage} step={1} required aria-label="跳转页码"
        value={jump?.filters === filters && jump.page === page && jump.total === total ? jump.text : page}
        onChange={event => setJump({ filters, page, total, text: event.target.value })} disabled={disabled} />
      <span>页</span>
    </form>
  </nav>
}
