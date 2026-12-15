import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { link, open, rm, writeFile } from 'node:fs/promises'
import { marketGitCredentialSchema, type MarketGitCredential, type MarketKind, type RepositoryMarketSource } from '@agent-server/protocol'
import { officialRepositoryUrl } from '../../modules/marketplace/links.js'
import { ServiceError } from '../../service-error.js'

type Binding = Pick<RepositoryMarketSource, 'gitProvider' | 'repoUrl'> & { sourceCode: string; kind: MarketKind }
let serverKey: Buffer | undefined

function decodeKey(value: string) {
  const key = Buffer.from(value, 'base64url')
  if (key.length !== 32 || key.toString('base64url') !== value) throw new Error('Invalid AGENT_MARKET_TOKEN_KEY')
  return key
}

async function readPrivateKey(path: string) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size !== 43 || (info.mode & 0o077) || (process.getuid && info.uid !== process.getuid())) {
      throw new Error('Invalid local market key file or permissions')
    }
    return decodeKey(await file.readFile('utf8'))
  } finally { await file.close() }
}

async function localKey(path: string) {
  try { return await readPrivateKey(path) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  // Publish a complete key without ever replacing a concurrent server's key.
  const temp = path + '.' + randomUUID()
  await writeFile(temp, randomBytes(32).toString('base64url'), { mode: 0o600, flag: 'wx' })
  try { await link(temp, path) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  } finally { await rm(temp) }
  return readPrivateKey(path)
}

export async function initializeMarketTokenKey(dataDir: string, local: boolean) {
  const encoded = process.env.AGENT_MARKET_TOKEN_KEY
  serverKey = encoded !== undefined ? decodeKey(encoded) : local ? await localKey(dataDir + '.market-token-key') : undefined
}

function key() {
  if (serverKey) return serverKey
  const encoded = process.env.AGENT_MARKET_TOKEN_KEY
  if (!encoded) throw new ServiceError('MARKET_GIT_KEY_UNAVAILABLE', 503)
  return decodeKey(encoded)
}

function context(binding: Binding) {
  const { sourceCode, kind, gitProvider, repoUrl } = binding
  return Buffer.from(JSON.stringify(['market-source-v1', 'official', sourceCode, kind, gitProvider, officialRepositoryUrl(gitProvider, repoUrl)]))
}

export function sealMarketCredential(binding: Binding, credential: MarketGitCredential): string {
  const parsed = marketGitCredentialSchema.safeParse(credential)
  if (!parsed.success) throw new ServiceError('INVALID_INPUT', 400)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key(), iv)
  cipher.setAAD(context(binding))
  const data = Buffer.concat([cipher.update(JSON.stringify(parsed.data), 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64url')
}

export function openMarketCredential(binding: Binding, ciphertext: string | null): MarketGitCredential {
  if (!ciphertext) throw new ServiceError('MARKET_GIT_CREDENTIAL_REQUIRED', 409)
  const secret = key()
  try {
    const bytes = Buffer.from(ciphertext, 'base64url')
    if (bytes.length <= 28 || bytes.toString('base64url') !== ciphertext) throw new Error('Invalid envelope')
    const decipher = createDecipheriv('aes-256-gcm', secret, bytes.subarray(0, 12), { authTagLength: 16 })
    decipher.setAAD(context(binding))
    decipher.setAuthTag(bytes.subarray(12, 28))
    const data = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()])
    return marketGitCredentialSchema.parse(JSON.parse(data.toString('utf8')))
  } catch {
    throw new ServiceError('MARKET_GIT_CREDENTIAL_INVALID', 409)
  }
}
