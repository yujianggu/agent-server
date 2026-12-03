import { AsyncLocalStorage } from 'node:async_hooks'

const auditUser = new AsyncLocalStorage<string>()

export function withAuditUser<T>(userId: string, task: () => T): T {
  return auditUser.run(userId, task)
}

export function auditUserId(): string | undefined {
  return auditUser.getStore()
}
