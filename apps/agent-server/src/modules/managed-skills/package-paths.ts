import { managedSkillIdSchema } from '@agent-server/protocol'
import { normalizeUsername } from '../auth/username.js'
import type { PackageKind } from './records.js'

export function managedSkillMarketPath(id: string): string {
  return `skills/${managedSkillIdSchema.parse(id)}`
}

export function packageDraftPath(kind: PackageKind, username: string, id: string): string {
  if (normalizeUsername(username) !== username) throw new Error('Invalid package author username')
  return `${kind === 'skill' ? 'skills' : 'plugins'}/${username}/${managedSkillIdSchema.parse(id)}`
}
