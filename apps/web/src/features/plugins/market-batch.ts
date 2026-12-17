import { ApiError, currentSessionRevision, errorText } from '../../api/client'

// Each reviewed record has its own transaction. Stop before crossing an authorization boundary.
export async function runMarketBatch<T>(action: '删除' | '下架', targets: T[], key: (item: T) => string,
  submit: (item: T) => Promise<unknown>, session: number) {
  const failures = new Map<string, string>()
  for (const [index, target] of targets.entries()) {
    if (session !== currentSessionRevision()) return null
    try {
      await submit(target)
    } catch (error) {
      const reason = error instanceof ApiError && error.status < 500
        ? errorText(error) : action + '结果未确认，请刷新列表核实后再决定是否重试。'
      failures.set(key(target), reason)
      if (error instanceof ApiError && (error.status === 401 || error.status === 403 || error.code === 'AUTH_CONTEXT_CHANGED')) {
        for (const remaining of targets.slice(index + 1)) failures.set(key(remaining), `权限或登录状态已变化，未执行${action}。`)
        break
      }
    }
  }
  return session === currentSessionRevision() ? failures : null
}
