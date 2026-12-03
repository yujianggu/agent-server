import { modelOptionSchema, type ModelCatalog, type ModelOption } from '@agent-server/protocol'
import { object, RpcFailure, type CodexConnection, type RpcObject } from './connection.js'

const pageSize = 50
const maxPages = 4
const maxCursorLength = 4_096

function visibleOption(model: RpcObject): ModelOption | undefined {
  if (model.hidden !== false) return
  const name = typeof model.displayName === 'string' ? model.displayName.trim() : ''
  const description = typeof model.description === 'string' ? model.description.trim() : ''
  const option = modelOptionSchema.safeParse({
    id: model.model, name: name || model.model, ...(description ? { description } : {}),
  })
  return option.success ? option.data : undefined
}

export async function readModelCatalog(connection: CodexConnection, configuredModel?: string): Promise<ModelCatalog> {
  const models = new Map<string, ModelOption>()
  const seenCursors = new Set<string>()
  let cursor: string | undefined
  let defaultId: string | undefined
  let configuredAlias: string | undefined
  for (let page = 0; page < maxPages; page++) {
    const { data, nextCursor } = await connection.request('model/list', { cursor, limit: pageSize, includeHidden: false })
    if (!Array.isArray(data) || data.length > pageSize) throw new RpcFailure('invalid')
    for (const entry of data) {
      const model = object(entry)
      const option = visibleOption(model)
      if (!option) continue
      if (!models.has(option.id)) models.set(option.id, option)
      if (model.isDefault === true) defaultId ??= option.id
      if (configuredModel && model.id === configuredModel) configuredAlias ??= option.id
    }
    if (nextCursor === null) {
      const defaultModelId = configuredModel
        ? models.has(configuredModel) ? configuredModel : configuredAlias
        : defaultId
      return { models: [...models.values()], ...(defaultModelId ? { defaultModelId } : {}) }
    }
    if (typeof nextCursor !== 'string' || !nextCursor || nextCursor.length > maxCursorLength || seenCursors.has(nextCursor)) {
      throw new RpcFailure('invalid')
    }
    cursor = nextCursor
    seenCursors.add(nextCursor)
  }
  throw new RpcFailure('invalid')
}
