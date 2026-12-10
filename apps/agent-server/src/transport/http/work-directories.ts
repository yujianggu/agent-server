import type { IncomingMessage, ServerResponse } from 'node:http'
import { setWorkDirectorySchema, workDirectoryIdSchema } from '@agent-server/protocol'
import type { Database } from '../../adapters/persistence/database.js'
import { WorkDirectoryRepository } from '../../adapters/persistence/work-directories.js'
import { HttpError, parse, readJson, success } from './boundary.js'

const base = '/admin/work-directories'

export function createWorkDirectoryApi(database: Database) {
  const repository = new WorkDirectoryRepository(database)
  return async (path: string, params: URLSearchParams, request: IncomingMessage, response: ServerResponse,
    requireAdmin: () => Promise<void>) => {
    if (params.size) throw new HttpError('INVALID_INPUT', 400)
    const method = request.method
    if (path === base) {
      if (method === 'POST') {
        const input = parse(setWorkDirectorySchema, await readJson(request))
        await requireAdmin()
        await repository.create(input.dirTypeCode, input.directoryPath)
      } else if (method !== 'GET') throw new HttpError('NOT_FOUND', 404)
    } else {
      const match = /^\/admin\/work-directories\/([^/]+)$/.exec(path)
      if (!match) throw new HttpError('NOT_FOUND', 404)
      const id = parse(workDirectoryIdSchema, match[1])
      if (method === 'GET') {
        const row = await repository.get(id)
        await requireAdmin()
        return success(response, row)
      }
      if (method === 'PUT') {
        const input = parse(setWorkDirectorySchema, await readJson(request))
        await requireAdmin()
        await repository.update(id, input.dirTypeCode, input.directoryPath)
      } else if (method === 'DELETE') {
        await requireAdmin()
        await repository.remove(id)
      } else throw new HttpError('NOT_FOUND', 404)
    }
    const list = await repository.list()
    await requireAdmin()
    return success(response, list, method === 'POST' ? 201 : 200)
  }
}
