import { z } from 'zod'
import { minimumPasswordLength } from '@agent-server/protocol'
import { ServiceError } from '../../service-error.js'

export type Account = { id: string; displayName: string; authVersion: number }
export type AccountWorkspace = { id: string; name: string }
export type AccountIdentity = { userId: string; authVersion: number }
export type PasswordIdentity = AccountIdentity & { version: number }
export type ExternalIdentity = { issuer: string; subject: string }
export type AccountToken = { token: string; expiresAt: Date }
export type AccountInvite = { email: string; workspaceId: string; displayName?: string; userId?: string }

export interface AuthAccounts {
  activeUser(userId: string): Promise<Account | null>
  workspaces(userId: string): Promise<AccountWorkspace[]>
  hasWorkspace(userId: string, workspaceId: string): Promise<boolean>
  hasLocalPassword(userId: string): Promise<boolean>
  authenticatePassword(email: string, password: string): Promise<PasswordIdentity | null>
  passwordVersionMatches(userId: string, version: number, authVersion?: number): Promise<boolean>
  verifyUserPassword(userId: string, password: string): Promise<boolean>
  createInvite(input: AccountInvite): Promise<AccountToken | null>
  acceptInvite(token: string, password: string): Promise<{ userId: string } | null>
  createReset(email: string): Promise<AccountToken | null>
  resetPassword(token: string, password: string): Promise<{ userId: string } | null>
  setUserActive(userId: string, active: boolean): Promise<boolean>
  bindExternalIdentity(identity: ExternalIdentity & { userId: string; authVersion?: number }): Promise<boolean>
  resolveExternalIdentity(identity: ExternalIdentity): Promise<AccountIdentity | null>
}

const loginEmail = z.email().max(254)

export function normalizeLoginEmail(value: string): string | null {
  const email = loginEmail.safeParse(value.trim().toLowerCase())
  return email.success ? email.data : null
}

export function normalizeAccountPassword(value: string): string | null {
  const password = value.normalize('NFC')
  if (Buffer.byteLength(password) > 256 || [...password].length < minimumPasswordLength) return null
  return password
}

export function parseNewAccountPassword(value: string): string {
  const password = normalizeAccountPassword(value)
  if (password === null) throw new ServiceError('INVALID_PASSWORD', 400)
  return password
}
