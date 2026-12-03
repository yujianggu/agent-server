import type { IncomingMessage, ServerResponse } from 'node:http'
import { addProjectMemberSchema, createProjectSchema, idSchema, linkProjectFileSchema, projectPinSchema } from '@agent-server/protocol'
import type { LibraryItem, ProjectFile } from '@agent-server/protocol'
import type { AttachmentService, LibrarySource } from '../../modules/attachments/ports/attachment-service.js'
import type { Actor, ConversationRepository } from '../../modules/conversations/ports/conversation-repository.js'
import type { LibraryService } from '../../modules/library/service.js'
import type { ProjectRepository } from '../../modules/projects/ports/project-repository.js'
import { HttpError, idempotencyKey, parse, readJson, success } from './boundary.js'

const catalogReadBatchSize = 20
const unavailableCatalogSources = new Set(['CAPABILITY_UNAVAILABLE', 'LIBRARY_SOURCE_UNAVAILABLE'])

export function createProjectApi(
  projects: ProjectRepository,
  access: Pick<ConversationRepository, 'authorize'>,
  attachments?: AttachmentService,
  library?: Pick<LibraryService, 'item' | 'itemSummary' | 'preview'>,
  allowLibraryExecution = false,
) {
  function projectFile(item: LibraryItem): ProjectFile {
    return {
      id: item.id, name: item.name, kind: 'catalog', canPreview: item.canPreview,
      canUseInChat: allowLibraryExecution && item.canUseInChat,
      ...(item.versionId ? { versionId: item.versionId } : {}),
      ...(item.sourceUrl ? { sourceUrl: item.sourceUrl } : {}),
    }
  }

  async function visibleCatalogSummary(actor: Actor, itemId: string, listing = false) {
    if (!library) return null
    try {
      return await library.itemSummary(actor, itemId)
    } catch (error) {
      if (error instanceof HttpError && (error.code === 'NOT_FOUND' || (listing && unavailableCatalogSources.has(error.code)))) return null
      throw error
    }
  }

  async function linkedCatalogItems(actor: Actor, id: string): Promise<ProjectFile[]> {
    const itemIds = await projects.catalogItemIds(actor, id)
    const items: ProjectFile[] = []
    for (let offset = 0; offset < itemIds.length; offset += catalogReadBatchSize) {
      const batch = itemIds.slice(offset, offset + catalogReadBatchSize)
      const catalog = await Promise.all(batch.map((itemId) => visibleCatalogSummary(actor, itemId, true)))
      items.push(...catalog.flatMap((item) => item ? [projectFile(item)] : []))
    }
    return items
  }

  async function libraryFile(actor: Actor, fileId: string, sources?: readonly LibrarySource[]) {
    if (!attachments?.canBrowseLibrary(actor)) throw new HttpError('CAPABILITY_UNAVAILABLE', 422)
    const file = await attachments.readLibraryFile(actor, fileId, sources)
    if (!file) throw new HttpError('NOT_FOUND', 404)
    return file
  }

  return async (actor: Actor, path: string, request: IncomingMessage, response: ServerResponse) => {
    const method = request.method
    if (path === '/projects' && method === 'GET') return success(response, await projects.list(actor))
    if (path === '/projects' && method === 'POST') {
      const input = createProjectSchema.safeParse(await readJson(request))
      if (!input.success) {
        const invalidName = input.error.issues.some((issue) => issue.path[0] === 'name')
        throw new HttpError(invalidName ? 'INVALID_PROJECT_NAME' : 'INVALID_INPUT', 400)
      }
      return success(response, await projects.create(actor, idempotencyKey(request), input.data), 201)
    }

    const project = /^\/projects\/([^/]+)(\/.*)?$/.exec(path)
    if (!project) throw new HttpError('NOT_FOUND', 404)
    const id = parse(idSchema, project[1])
    const action = `${method} ${project[2] ?? ''}`
    if (action === 'GET ') return success(response, await projects.detail(actor, id))
    if (action === 'DELETE ') {
      await projects.remove(actor, id)
      return success(response, id)
    }
    if (action === 'PATCH /pin') {
      const { pinned } = parse(projectPinSchema, await readJson(request))
      return success(response, await projects.pin(actor, id, pinned))
    }
    if (action === 'GET /members') return success(response, await projects.members(actor, id))
    if (action === 'POST /members') {
      const { userId } = parse(addProjectMemberSchema, await readJson(request))
      return success(response, await projects.addMember(actor, id, userId))
    }
    if (action === 'GET /files') {
      const sources = await projects.sources(actor, id)
      const legacyAvailable = attachments?.canBrowseLibrary(actor) ?? false
      const legacy = legacyAvailable && attachments ? await attachments.listLinked(actor, sources) : []
      if (!library) return success(response, { items: legacy, available: legacyAvailable })

      const catalog = await linkedCatalogItems(actor, id)
      await access.authorize(actor, id)
      return success(response, { items: [...catalog, ...legacy], available: true, catalogAvailable: true, legacyAvailable })
    }
    if (action === 'POST /files') {
      await access.authorize(actor, id)
      const { fileId } = parse(linkProjectFileSchema, await readJson(request))
      const item = await visibleCatalogSummary(actor, fileId)
      if (item) {
        await projects.linkCatalogItem(actor, id, item.id)
        return success(response, projectFile(item))
      }
      if (library && !attachments?.canBrowseLibrary(actor)) throw new HttpError('NOT_FOUND', 404)
      const { name, version } = await libraryFile(actor, fileId)
      await projects.linkSource(actor, id, { name, version })
      return success(response, { id: fileId, name })
    }
    const filePath = /^GET \/files\/([^/]+)$/.exec(action)
    if (filePath) {
      const fileId = parse(idSchema, filePath[1])
      if (library && (await projects.catalogItemIds(actor, id, fileId)).length) {
        const item = await library.item(actor, fileId)
        const text = item.canPreview && item.versionId ? (await library.preview(actor, fileId, item.versionId)).text : ''
        await access.authorize(actor, id)
        return success(response, { ...projectFile(item), text })
      }
      const sources = await projects.sources(actor, id)
      if (library && !attachments?.canBrowseLibrary(actor)) throw new HttpError('NOT_FOUND', 404)
      const { name, text } = await libraryFile(actor, fileId, sources)
      return success(response, { id: fileId, name, text })
    }
    throw new HttpError('NOT_FOUND', 404)
  }
}
