import { marketSyncStatusSchema } from '@agent-server/protocol'

export const syncStatus = { pending: '排队中', running: '同步中', success: '成功', partial_success: '部分成功', failed: '失败' }
const formatter = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'medium', hour12: false })
export const syncTime = (date?: string | null) => date ? formatter.format(new Date(date)) : '—'

export function sourceSyncStatus(value?: string | null) {
  const status = marketSyncStatusSchema.safeParse(value)
  return status.success ? syncStatus[status.data] : '未同步'
}
