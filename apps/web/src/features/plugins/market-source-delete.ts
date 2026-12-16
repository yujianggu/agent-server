import { marketSourceIdentifierSchema } from '@agent-server/protocol'
import { ApiError, currentSessionRevision, errorText, request } from '../../api/client'

// Each source has its own deletion checks and transaction. Never continue under a different account.
export async function deleteMarketSources(codes: string[], session = currentSessionRevision()) {
  const failures = new Map<string, string>()
  for (const [index, code] of codes.entries()) {
    if (session !== currentSessionRevision()) return null
    try {
      await request('/admin/market/sources/' + encodeURIComponent(code), marketSourceIdentifierSchema, { method: 'DELETE' })
    } catch (error) {
      failures.set(code, errorText(error, '删除结果未确认，请刷新列表后检查。'))
      if (error instanceof ApiError && (error.status === 401 || error.status === 403 || error.code === 'AUTH_CONTEXT_CHANGED')) {
        for (const remaining of codes.slice(index + 1)) failures.set(remaining, '权限或登录状态已变化，未执行删除。')
        break
      }
    }
  }
  return session === currentSessionRevision() ? failures : null
}
