import type { IncomingMessage, ServerResponse } from 'node:http'
import { taskInputSchema, taskPatchSchema, taskReferenceSchema } from '@agent-server/protocol'
import { z } from 'zod'
import type { Actor } from '../../modules/conversations/ports/conversation-repository.js'
import type { TaskRepository } from '../../modules/tasks/ports/task-repository.js'
import { HttpError, idempotencyKey, parse, readJson, success } from './boundary.js'

const emptyObject = z.strictObject({})

export function createTaskApi(tasks: TaskRepository, requireExecution: (actor: Actor) => void) {
  return async (actor: Actor, path: string, request: IncomingMessage, response: ServerResponse) => {
    const method = request.method
    if (path === '/tasks' && method === 'GET') return success(response, await tasks.list(actor))
    if (path === '/tasks' && method === 'POST') {
      requireExecution(actor)
      const key = idempotencyKey(request)
      const input = parse(taskInputSchema, await readJson(request))
      return success(response, await tasks.create(actor, key, input), 201)
    }

    const match = /^\/tasks\/([^/]+)(\/run)?$/.exec(path)
    if (!match) throw new HttpError('NOT_FOUND', 404)
    const id = parse(taskReferenceSchema, match[1])
    const action = `${method} ${match[2] ?? ''}`
    if (action === 'GET ') return success(response, await tasks.detail(actor, id))
    if (action === 'PATCH ') {
      requireExecution(actor)
      return success(response, await tasks.update(actor, id, parse(taskPatchSchema, await readJson(request))))
    }
    if (action === 'POST /run') {
      requireExecution(actor)
      const key = idempotencyKey(request)
      if (Number(request.headers['content-length']) > 0 || request.headers['transfer-encoding']) {
        parse(emptyObject, await readJson(request))
      }
      return success(response, await tasks.run(actor, id, key), 202)
    }
    throw new HttpError('NOT_FOUND', 404)
  }
}
