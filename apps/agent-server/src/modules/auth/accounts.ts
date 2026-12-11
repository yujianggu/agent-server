import { z } from 'zod'
import { minimumPasswordLength } from '@agent-server/protocol'
import { ServiceError } from '../../service-error.js'
import { normalizeUsername } from './username.js'

export type PlatformRole = 'member' | 'admin'
export type Account = { id: string; username: string; displayName: string; avatarKey: string | null; platformRole: PlatformRole; authVersion: number }
export type AccountIdentity = { userId: string; authVersion: number }
export type PasswordIdentity = AccountIdentity & { version: number }
export type ExternalIdentity = { issuer: string; subject: string }
export type IdentityProviderConfig = { providerCode: string; displayName: string; issuer: string; adapterType: 'oidc' }
export type BoundExternalIdentity = { id: string; providerCode: string; displayName: string; subject: string }
export type AccountToken = { token: string; expiresAt: Date }
export type AccountInvite = { email: string; displayName?: string; userId?: string }

export const accountProfileSchema = z.strictObject({
  displayName: z.string().trim().min(1).refine(name => [...name].length <= 255 && !/\p{Cc}/u.test(name)),
  avatarKey: z.string().max(512).regex(/^[a-zA-Z0-9_-][a-zA-Z0-9._-]*(?:\/[a-zA-Z0-9_-][a-zA-Z0-9._-]*)*$/).nullable(),
})
export type AccountProfile = z.infer<typeof accountProfileSchema>

export interface AuthAccounts {
  updateProfile(userId: string, authVersion: number, profile: AccountProfile): Promise<boolean>
  activeUser(userId: string): Promise<Account | null>
  hasLocalPassword(userId: string): Promise<boolean>
  isPlatformAdmin(userId: string): Promise<boolean>
  recordSuccessfulLogin(userId: string, authVersion: number): Promise<boolean>
  authenticatePassword(identifier: string, password: string, beforeVerify?: (userId: string | null) => void): Promise<PasswordIdentity | null>
  passwordVersionMatches(userId: string, version: number, authVersion?: number): Promise<boolean>
  verifyUserPassword(userId: string, password: string): Promise<boolean>
  createInvite(input: AccountInvite): Promise<AccountToken | null>
  acceptInvite(token: string, password: string): Promise<{ userId: string } | null>
  createReset(email: string): Promise<AccountToken | null>
  resetPassword(token: string, password: string): Promise<{ userId: string } | null>
  setPlatformRole(userId: string, role: PlatformRole, actorUserId?: string): Promise<boolean>
  setUserActive(userId: string, active: boolean, actorUserId?: string): Promise<boolean>
  syncIdentityProviders(providers: readonly IdentityProviderConfig[], options?: { disableMissing?: boolean }): Promise<void>
  listExternalIdentities(userId: string): Promise<BoundExternalIdentity[]>
  unbindExternalIdentity(input: { userId: string; authVersion: number; id: string }): Promise<boolean>
  bindExternalIdentity(identity: ExternalIdentity & { userId: string; authVersion?: number }): Promise<boolean>
  resolveExternalIdentity(identity: ExternalIdentity): Promise<AccountIdentity | null>
}

const loginEmail = z.email().max(254)

export function normalizeLoginEmail(value: string): string | null {
  const email = loginEmail.safeParse(value.trim().toLowerCase())
  return email.success ? email.data : null
}

export function normalizeLoginIdentifier(value: string): string | null {
  return value.includes('@') ? normalizeLoginEmail(value) : normalizeUsername(value)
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
