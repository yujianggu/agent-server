import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  confirmDataDictionaryImportSchema, createDataDictionarySchema, createDataDictionaryValueSchema,
  dataDictionaryCodeSchema, dataDictionaryDocumentSchema, dataDictionaryMaxBytes, updateDataDictionarySchema,
  updateDataDictionaryValueSchema,
} from '@agent-server/protocol'
import { z } from 'zod'
import { DataDictionaryRepository } from '../../adapters/persistence/data-dictionaries.js'
import type { Database } from '../../adapters/persistence/database.js'
import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import { HttpError, parse, readJson, success } from './boundary.js'

const root = '/admin/dictionaries'
const publicRoot = '/dictionaries'
const notFound = () => new HttpError('NOT_FOUND', 404)
const emptyObject = z.strictObject({})
const dictionaryETag = z.string().regex(/^"[a-f0-9]{64}"$/).optional()

export function createDictionaryApi(database: Database) {
  const dictionaries = new DataDictionaryRepository(database)
  return async (_actor: Actor, path: string, params: URLSearchParams, request: IncomingMessage, response: ServerResponse,
    requireActiveSession: () => Promise<void>) => {
    if (params.size) throw new HttpError('INVALID_INPUT', 400)
    const method = request.method
    if (path === publicRoot || path.startsWith(publicRoot + '/')) {
      const match = /^\/([^/]+)$/.exec(path.slice(publicRoot.length))
      if (method !== 'GET' || !match) throw notFound()
      const result = await dictionaries.detail(parse(dataDictionaryCodeSchema, match[1]), true)
      await requireActiveSession()
      return success(response, result)
    }
    if (path !== root && !path.startsWith(root + '/')) throw notFound()
    const route = path.slice(root.length)
    if (method === 'GET' && !route) {
      const result = await dictionaries.list()
      await requireActiveSession()
      return success(response, result)
    }
    if (method === 'POST' && !route) {
      const input = parse(createDataDictionarySchema, await readJson(request))
      await requireActiveSession()
      return success(response, await dictionaries.create(input), 201)
    }
    if (method === 'POST' && route === '/import/preview') {
      const document = parse(dataDictionaryDocumentSchema, await readJson(request, dataDictionaryMaxBytes))
      await requireActiveSession()
      return success(response, await dictionaries.previewImport(document))
    }
    if (method === 'POST' && route === '/import') {
      const { document, revision } = parse(confirmDataDictionaryImportSchema, await readJson(request, dataDictionaryMaxBytes + 1024))
      await requireActiveSession()
      return success(response, await dictionaries.confirmImport(document, revision))
    }

    const match = /^\/([^/]+)(?:\/(export|values)(?:\/([^/]+))?)?$/.exec(route)
    if (!match) throw notFound()
    const code = parse(dataDictionaryCodeSchema, match[1])
    const [, , resource, rawValue] = match
    if (method === 'GET' && !resource) {
      const { detail, revision } = await dictionaries.versionedDetail(code)
      await requireActiveSession()
      response.setHeader('ETag', revision)
      return success(response, detail)
    }
    if (method === 'GET' && resource === 'export' && !rawValue) {
      const result = await dictionaries.export(code)
      await requireActiveSession()
      return success(response, result)
    }
    if (method === 'PATCH' && !resource) {
      const patch = parse(updateDataDictionarySchema, await readJson(request))
      await requireActiveSession()
      return success(response, await dictionaries.update(code, patch))
    }
    if (method === 'DELETE' && (!resource || (resource === 'values' && rawValue))) {
      if (Number(request.headers['content-length']) > 0 || request.headers['transfer-encoding']) {
        parse(emptyObject, await readJson(request))
      }
      const valueCode = rawValue ? parse(dataDictionaryCodeSchema, rawValue) : undefined
      await requireActiveSession()
      const result = valueCode ? await dictionaries.deleteValue(code, valueCode)
        : await dictionaries.deleteType(code, parse(dictionaryETag, request.headers['if-match']))
      return success(response, result)
    }
    if (resource !== 'values') throw notFound()
    if (method === 'POST' && !rawValue) {
      const input = parse(createDataDictionaryValueSchema, await readJson(request))
      await requireActiveSession()
      return success(response, await dictionaries.addValue(code, input), 201)
    }
    if (!rawValue) throw notFound()
    const valueCode = parse(dataDictionaryCodeSchema, rawValue)
    if (method === 'PATCH') {
      const patch = parse(updateDataDictionaryValueSchema, await readJson(request))
      await requireActiveSession()
      return success(response, await dictionaries.updateValue(code, valueCode, patch))
    }
    throw notFound()
  }
}
