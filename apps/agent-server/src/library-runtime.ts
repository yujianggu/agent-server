import { idSchema } from '@agent-server/protocol'
import { z } from 'zod'
import { createFilesystemLibraryBlobStore } from './adapters/library-blobs.js'
import { createBosConnector, createBosLibraryBlobStore, type BosConnectionOptions, type BosReadConnectorOptions } from './adapters/library/bos.js'
import { createMultiBosConnector, type BosMount } from './adapters/library/bos-mounts.js'
import { createFeishuConnector, type FeishuConnectorOptions } from './adapters/library/feishu.js'
import type { VendorConnector } from './adapters/library/vendor.js'
import type { Actor } from './modules/conversations/ports/conversation-repository.js'

export function assertLibraryProvider(provider: 'codex' | 'mock', env: NodeJS.ProcessEnv) {
  if (provider === 'mock') return
  const configured = Object.entries(env).some(([name, value]) => value && (
    name === 'AGENT_LIBRARY_BLOB_DIR' || name === 'AGENT_LIBRARY_CURSOR_KEY'
    || /^AGENT_(?:LIBRARY_(?:NATIVE_)?BOS_|FEISHU_)/.test(name)
  ))
  if (configured) throw new Error('Enterprise library storage and credentials require AGENT_PROVIDER=mock')
}

function cursorKey(value: string | undefined) {
  if (value === undefined) return undefined
  const key = Buffer.from(value, 'base64url')
  if (key.byteLength !== 32 || key.toString('base64url') !== value) throw new Error('Invalid AGENT_LIBRARY_CURSOR_KEY')
  return key
}

export function readBosSettings(env: NodeJS.ProcessEnv, namespace: string): BosConnectionOptions | undefined {
  const endpoint = env[`${namespace}_ENDPOINT`]
  const bucket = env[`${namespace}_BUCKET`]
  const prefix = env[`${namespace}_PREFIX`]
  const accessKeyId = env[`${namespace}_ACCESS_KEY_ID`]
  const secretAccessKey = env[`${namespace}_SECRET_ACCESS_KEY`]
  const securityToken = env[`${namespace}_SECURITY_TOKEN`]
  if ([endpoint, bucket, prefix, accessKeyId, secretAccessKey, securityToken].every((value) => value === undefined)) return undefined
  if (!endpoint || !bucket || !prefix || !accessKeyId || !secretAccessKey) {
    throw new Error(`Incomplete ${namespace} storage configuration`)
  }
  return { endpoint, bucket, prefix, accessKeyId, secretAccessKey, securityToken }
}

export function bosReaderPolicy(workspaceId: string | undefined, readerIds: string | undefined) {
  const workspace = idSchema.safeParse(workspaceId)
  const readers = (readerIds ?? '').split(',').map((value) => value.trim()).filter(Boolean)
  if (!workspace.success || !readers.length || readers.some((reader) => !idSchema.safeParse(reader).success)) {
    throw new Error('BOS requires a workspace and an explicit reader allowlist')
  }
  const allowed = new Set(readers)
  return (actor: Actor) => actor.workspaceId === workspace.data && allowed.has(actor.userId)
}

const mountSchema = z.array(z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,23}$/).refine((id) => id !== 'default'),
  label: z.string().trim().min(1).max(80).refine((label) => !/[\u0000-\u001f]/.test(label)),
})).min(1).max(8).refine((mounts) => new Set(mounts.map(({ id }) => id)).size === mounts.length)

export function readBosMounts(env: NodeJS.ProcessEnv): BosMount[] {
  const config = env.AGENT_LIBRARY_BOS_MOUNTS
  if (config === undefined) return []
  let input: unknown
  try { input = JSON.parse(config) } catch { throw new Error('Invalid AGENT_LIBRARY_BOS_MOUNTS') }
  const parsed = mountSchema.safeParse(input)
  if (!parsed.success) throw new Error('Invalid AGENT_LIBRARY_BOS_MOUNTS')
  return parsed.data.map(({ id, label }) => {
    const namespace = 'AGENT_LIBRARY_BOS_' + id.toUpperCase().replaceAll('-', '_')
    const settings = readBosSettings(env, namespace)
    if (!settings) throw new Error('Missing settings for ' + namespace)
    const authorize = bosReaderPolicy(env[namespace + '_WORKSPACE_ID'], env[namespace + '_READER_IDS'])
    return { id, label, options: { ...settings, authorize } }
  })
}

export function libraryRuntime(env: NodeJS.ProcessEnv, filesystemRoot?: string, feishu?: FeishuConnectorOptions) {
  const readBos = readBosSettings(env, 'AGENT_LIBRARY_BOS')
  const nativeBos = readBosSettings(env, 'AGENT_LIBRARY_NATIVE_BOS')
  const mounts = readBosMounts(env)
  const hasNamedMounts = mounts.length > 0
  if (readBos) {
    const authorize = bosReaderPolicy(env.AGENT_LIBRARY_BOS_WORKSPACE_ID, env.AGENT_LIBRARY_BOS_READER_IDS)
    mounts.unshift({ id: 'default', label: '默认挂载', options: { ...readBos, authorize } })
  }
  const asFolder = (prefix: string) => prefix.endsWith('/') ? prefix : `${prefix}/`
  if (nativeBos && mounts.some(({ options }) => {
    if (options.bucket !== nativeBos.bucket) return false
    const readable = asFolder(options.prefix)
    const writable = asFolder(nativeBos.prefix)
    return readable.startsWith(writable) || writable.startsWith(readable)
  })) throw new Error('BOS read and private upload prefixes must be disjoint')

  const connectors: VendorConnector[] = []
  if (hasNamedMounts) connectors.push(createMultiBosConnector(mounts))
  else if (mounts[0]) connectors.push(createBosConnector(mounts[0].options))
  if (feishu) connectors.push(createFeishuConnector(feishu))
  const blobs = nativeBos ? createBosLibraryBlobStore(nativeBos)
    : filesystemRoot ? createFilesystemLibraryBlobStore(filesystemRoot) : undefined
  return { connectors, blobs, cursorKey: cursorKey(env.AGENT_LIBRARY_CURSOR_KEY) }
}
