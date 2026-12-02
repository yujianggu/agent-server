import Markdown, { defaultUrlTransform } from 'react-markdown'
import { libraryItemReference } from './model'

export function LibraryMarkdown({ markdown, labels, onOpenItem }: {
  markdown: string
  labels: Readonly<Record<string, string>>
  onOpenItem: (id: string) => void
}) {
  return <div className="library-markdown"><Markdown skipHtml disallowedElements={['img']} urlTransform={defaultUrlTransform}
    components={{ a: ({ href, children }) => {
      const id = href && libraryItemReference(href)
      if (id) return labels[id] ? <a href={href} onClick={(event) => {
        if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        onOpenItem(id)
      }}>{labels[id]}</a> : null
      return href ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <>{children}</>
    } }}>{markdown}</Markdown></div>
}
