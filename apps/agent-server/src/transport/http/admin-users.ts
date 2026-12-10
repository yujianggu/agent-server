import type { IncomingMessage, ServerResponse } from 'node:http'
import { idSchema } from '@agent-server/protocol'
import { z } from 'zod'
import type { AuthAccounts } from '../../modules/auth/accounts.js'
import { HttpError, parse, readJson, success } from './boundary.js'

export type UserAccess = Pick<AuthAccounts, 'setUserActive' | 'setPlatformRole'>

const roleInput = z.strictObject({ platformRole: z.enum(['admin', 'member']) })
const activeInput = z.strictObject({ active: z.boolean() })

export async function changeUserAccess(accounts: UserAccess, actorUserId: string, path: string, params: URLSearchParams,
  request: IncomingMessage, response: ServerResponse, requireAdmin: () => Promise<void>) {
  const match = /^\/admin\/users\/([^/]+)\/(role|active)$/.exec(path)
  if (!match || request.method !== 'PUT') throw new HttpError('NOT_FOUND', 404)
  if (params.size) throw new HttpError('INVALID_INPUT', 400)
  const userId = parse(idSchema, match[1])
  const body = await readJson(request)
  await requireAdmin()
  const updated = match[2] === 'role'
    ? await accounts.setPlatformRole(userId, parse(roleInput, body).platformRole, actorUserId)
    : await accounts.setUserActive(userId, parse(activeInput, body).active, actorUserId)
  if (!updated) throw new HttpError('ACCOUNT_ACCESS_CONFLICT', 409)
  return success(response, {})
}
