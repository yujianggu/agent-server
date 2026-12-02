export type AuthenticatedSession = Readonly<{
  sessionId: string
  userId: string
  accountVersion: number
}>

export type LoginSessionGrant = Readonly<{
  credential: string
  expiresAt: Date
}>

export interface SessionAuth {
  issue(userId: string, accountVersion: number): Promise<LoginSessionGrant>
  authenticate(credential: string): Promise<AuthenticatedSession | null>
  isActive(session: AuthenticatedSession): Promise<boolean>
  revoke(sessionId: string): Promise<void>
  revokeAll(userId: string): Promise<void>
}
