import type { Conversation, HomeWorkItem } from '@agent-server/protocol'
import { conversationUrl } from '../../app/navigation'
import { chatUrl } from '../chat/routes'

export const workKinds = {
  issue: '质量问题',
  'work-order': '工单',
  verification: '验证任务',
} as const

export const workFilters = ['全部', '质量问题', '工单', '验证任务', '分析草稿'] as const
export type WorkFilter = typeof workFilters[number]

interface Activity {
  key: string
  title: string
  kind: HomeWorkItem['kind'] | 'conversation' | 'draft'
  type: string
  metadata: string
  updatedAt?: string
  destination: { href: string } | { item: HomeWorkItem }
}

const todayTime = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
const otherDay = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' })

export function activityDate(value: string) {
  const date = new Date(value)
  const now = new Date()
  if (date.toDateString() === now.toDateString()) return '今天 ' + todayTime.format(date)
  if (date.getFullYear() !== now.getFullYear()) return date.getFullYear() + '年' + otherDay.format(date)
  return otherDay.format(date)
}

function itemState(item: HomeWorkItem) {
  if (item.completedAt) return '已登记'
  return item.task ? '待处理' : '跟进中'
}

export function workActivities(items: HomeWorkItem[], conversations: Conversation[], draftText?: string, draftUpdatedAt?: string) {
  const activities: Activity[] = items.map(item => ({
    key: 'work-' + item.id, title: item.title, kind: item.kind, type: workKinds[item.kind],
    metadata: [item.source || '工作台', item.reference, itemState(item)].filter(Boolean).join(' · '),
    updatedAt: item.updatedAt, destination: { item },
  }))
  const chats: Activity[] = conversations.map(chat => ({
    key: 'chat-' + chat.id, title: chat.title, kind: 'conversation', type: '分析会话',
    metadata: chat.projectName, updatedAt: chat.updatedAt, destination: { href: conversationUrl(chat.id) },
  }))
  const drafts: Activity[] = draftText?.trim() ? [{
    key: 'draft', title: draftText.trim().split('\n')[0]!, kind: 'draft', type: '分析草稿',
    metadata: '个人聊天 · 未发送', updatedAt: draftUpdatedAt, destination: { href: chatUrl() },
  }] : []
  return [...drafts, ...activities, ...chats].sort((a, b) =>
    (b.updatedAt ? Date.parse(b.updatedAt) : Infinity) - (a.updatedAt ? Date.parse(a.updatedAt) : Infinity))
}

export function pendingItems(items: HomeWorkItem[]) {
  return items.filter(item => item.task && !item.completedAt).sort((a, b) =>
    (a.dueDate ?? '9999-12-31').localeCompare(b.dueDate ?? '9999-12-31') || b.updatedAt.localeCompare(a.updatedAt))
}

export function workAnalysis(item: HomeWorkItem) {
  return [
    '请分析' + workKinds[item.kind] + '「' + item.title + '」，梳理已有证据、待确认项与下一步。',
    item.source && '来源系统：' + item.source,
    item.reference && '业务编号：' + item.reference,
    item.summary && '工作进展：' + item.summary,
    item.task && '跟进事项：' + item.task,
    item.dueDate && '截止日期：' + item.dueDate,
    item.completionNote && '处理记录：' + item.completionNote,
  ].filter(Boolean).join('\n')
}
