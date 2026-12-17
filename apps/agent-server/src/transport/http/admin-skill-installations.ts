import type { ServerResponse } from 'node:http'
import { adminSkillInstallationScopeSchema, adminSkillInstallationSourceSchema } from '@agent-server/protocol'
import { z } from 'zod'
import type { AdminSkillInstallationQueries } from '../../adapters/persistence/admin-skill-installations.js'
import { boundedInteger, HttpError, parse, success } from './boundary.js'

export type AdminSkillInstallations = Pick<AdminSkillInstallationQueries, 'list'>
const parameters = new Set(['keyword', 'scope', 'source', 'page', 'pageSize'])
const keywordSchema = z.string().trim().max(120).refine(keyword => !keyword.includes('\0'))

export async function listAdminSkillInstallations(repository: AdminSkillInstallations, params: URLSearchParams,
  response: ServerResponse, requireAdmin: () => Promise<void>) {
  for (const key of params.keys()) {
    if (!parameters.has(key) || params.getAll(key).length !== 1) throw new HttpError('INVALID_INPUT', 400)
  }
  const result = await repository.list({
    keyword: parse(keywordSchema, params.get('keyword') ?? ''),
    scope: parse(adminSkillInstallationScopeSchema.optional(), params.get('scope') ?? undefined),
    source: parse(adminSkillInstallationSourceSchema.optional(), params.get('source') ?? undefined),
    page: boundedInteger(params.get('page'), 1, 1, 1_000_000),
    pageSize: boundedInteger(params.get('pageSize'), 10, 1, 100),
  })
  await requireAdmin()
  return success(response, result)
}
