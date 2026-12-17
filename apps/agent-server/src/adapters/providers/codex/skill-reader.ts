import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { managedSkillFileBytes, managedSkillSourceBytes } from '@agent-server/protocol'
import { object, type CodexConnection } from './connection.js'
import { invalidateSkillLoad, verifySkillEntry, type LoadedSkills } from './skill-loader.js'

const maxConcurrentReads = Math.floor(managedSkillSourceBytes / managedSkillFileBytes)

export const skillReaderTool = {
  type: 'function',
  name: 'read_project_skill',
  description: 'Read SKILL.md for a project skill by its exact declared name when its instructions are needed.',
  inputSchema: {
    type: 'object', properties: { name: { type: 'string' } }, required: ['name'], additionalProperties: false,
  },
}

// Only the verified canonical entry may be read. No argument ever becomes a filesystem path.
async function readEntry(loaded: LoadedSkills, path: string) {
  await verifySkillEntry(loaded, path)
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat({ bigint: true })
    await verifySkillEntry(loaded, path, stat)
    const size = Number(stat.size)
    const bytes = Buffer.alloc(size + 1)
    const { bytesRead } = await file.read(bytes)
    if (bytesRead !== size || bytes.subarray(0, bytesRead).includes(0)) throw new Error('Invalid skill text')
    await verifySkillEntry(loaded, path, await file.stat({ bigint: true }))
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, bytesRead))
  } finally { await file.close() }
}

export function bindSkillReader(
  connection: CodexConnection, threadId: string, turnId: string, loaded: LoadedSkills, signal: AbortSignal,
) {
  let active = true
  let reading = 0
  const denied = { success: false, contentItems: [{ type: 'inputText', text: 'Project skill unavailable.' }] }
  const allowed = () => active && !signal.aborted && !connection.closed
  const release = connection.bindTool(threadId, async params => {
    if (!allowed() || reading >= maxConcurrentReads || params.threadId !== threadId || params.turnId !== turnId ||
        params.tool !== skillReaderTool.name || params.namespace != null) return denied
    const args = object(params.arguments)
    const path = typeof args.name === 'string' && Object.keys(args).length === 1 && loaded.get(args.name)
    if (!path) return denied
    reading++
    try {
      const text = await readEntry(loaded, path)
      return allowed() ? { success: true, contentItems: [{ type: 'inputText', text }] } : denied
    } catch {
      invalidateSkillLoad(connection)
      return denied
    } finally { reading-- }
  })
  return () => {
    active = false
    release()
  }
}
