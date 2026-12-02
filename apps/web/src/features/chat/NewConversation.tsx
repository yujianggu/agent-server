import { ClipboardList, ListChecks, NotebookPen } from 'lucide-react'
import type { ReactNode } from 'react'

const examples = [
  { icon: ClipboardList, title: '拆解一个任务', description: '列出步骤、依赖和验收条件',
    text: '帮我拆解接下来的工作，包括关键步骤、依赖和验收条件。先向我确认任务背景。' },
  { icon: ListChecks, title: '整理待办事项', description: '从零散笔记提炼下一步',
    text: '我会贴上一段工作笔记。帮我提取待办、负责人和截止时间，并标出仍需确认的信息。' },
  { icon: NotebookPen, title: '起草一份文档', description: '从提纲开始组织内容',
    text: '帮我拟一份设计文档提纲，包含目标、设计方案、验证方式和待确认问题。' },
]

export function NewConversation({ composer, suggest }: { composer: ReactNode; suggest: (text: string) => void }) {
  return <div className="new-workspace">
    <div className="mode-control" aria-label="会话模式">
      <button type="button" disabled>聊天</button>
      <button type="button" aria-pressed="true" className="selected">工作</button>
    </div>
    <div className="new-scroll">
      <section className="new-content">
        <h1>我们要做什么？</h1>
        {composer}
        <div className="suggestions" aria-label="建议任务">
          {examples.map(({ icon: Icon, title, description, text }) => <button className="suggestion" type="button"
            key={title} onClick={() => suggest(text)}>
            <Icon size={19} /><span><strong>{title}</strong><small>{description}</small></span>
          </button>)}
        </div>
      </section>
    </div>
  </div>
}
