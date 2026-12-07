import { Files, FileText, Images, Plus, Presentation, Search, Table2, type LucideIcon } from 'lucide-react'
import type { LibraryItemType } from '@agent-server/protocol'

type ModelCategory = {
  label: string
  type?: readonly LibraryItemType[]
  itemName: string
  icon: LucideIcon
}

export const modelPageCategory = { label: '页面', type: ['document', 'markdown', 'text'], itemName: '页面', icon: FileText } as const satisfies ModelCategory

export const modelCategories: readonly ModelCategory[] = [
  { label: '推荐', itemName: '资料', icon: Files },
  modelPageCategory,
  { label: '幻灯片', type: ['slides'], itemName: '幻灯片', icon: Presentation },
  { label: '电子表格', type: ['spreadsheet', 'base'], itemName: '工作表', icon: Table2 },
  { label: '图像', type: ['image'], itemName: '图像', icon: Images },
]

export function ModelLibraryEmpty({ category, visible, searching, onAdd }: {
  category: ModelCategory
  visible: boolean
  searching: boolean
  onAdd: () => void
}) {
  const Icon = searching ? Search : category.icon
  return <div className={visible ? 'model-library-empty' : undefined}>
    {visible && <Icon className="model-library-empty-icon" size={32} aria-hidden="true" />}
    <p role="status">{visible && (searching ? '未找到匹配的资料' : `暂无${category.itemName}`)}</p>
    {visible && !searching && <button className="library-button" type="button" onClick={onAdd}>
      <Plus size={17} aria-hidden="true" />{category.type ? `添加${category.itemName}` : '上传文件'}
    </button>}
  </div>
}
