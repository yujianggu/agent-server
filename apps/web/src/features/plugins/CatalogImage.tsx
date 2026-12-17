import { useState, type ReactNode } from 'react'

export function CatalogImage({ url, className, fallback }: { url: string | null; className: string; fallback: ReactNode }) {
  const [failed, setFailed] = useState<string>()
  return <span className={className} aria-hidden="true">
    {url && failed !== url ? <img src={url} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(url)} /> : fallback}
  </span>
}
