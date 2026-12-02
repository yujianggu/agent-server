export class ServiceError extends Error {
  constructor(readonly code: string, readonly status: number, readonly activeTurnId?: string) {
    super(code)
  }
}
