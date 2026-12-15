import type { ManagedSkillDetail } from '@agent-server/protocol'

export function skillRemoval(status: 'published' | 'unlisted' | null, usage: ManagedSkillDetail['usage']) {
  const action = status ? 'archive' as const : 'delete' as const
  if (status === 'published') return { action, blocked: '先下架再归档' }
  if (!usage) return { action, blocked: '请刷新页面获取安装情况' }
  if (usage.pending) return { action, blocked: '安装记录正在同步，请稍后重试' }
  if (!status && (usage.users || usage.projects)) {
    return { action, blocked: `请先卸载（${usage.users} 位用户、${usage.projects} 个项目）` }
  }
  return { action, blocked: '' }
}
