import type { ErrorResponse } from '@agent-server/protocol'

export class ServiceError extends Error {
  constructor(readonly code: string, readonly status: number, readonly activeTurnId?: string,
    readonly details?: ErrorResponse['details']) {
    super(code)
  }
}
