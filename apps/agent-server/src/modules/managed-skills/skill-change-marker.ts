import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { Database, Transaction } from '../../adapters/persistence/database.js'
import { currentSkillToken, systemSkillOwner } from './resource-changes.js'
import type { SkillInstallLocation } from './skill-change-plan.js'

const invalid = Symbol('invalid marker')
const maxCachedMarkers = 256
const maxMarkerBytes = 512
const changeTokenFormat = /^(?:[0-9a-f]{64}|[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/

async function readMarker(path: string): Promise<string | typeof invalid> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > maxMarkerBytes || stat.nlink !== 1 || (stat.mode & 0o077)
      || (process.getuid && stat.uid !== process.getuid())) return invalid
    const value = (await file.readFile('utf8')).trim()
    return changeTokenFormat.test(value) ? value : invalid
  } finally { await file.close() }
}

async function stageMarker(path: string, changeToken: string) {
  const temp = path + '.' + randomUUID()
  const file = await open(temp, 'wx', 0o600)
  try {
    try { await file.writeFile(changeToken) }
    finally { await file.close() }
    return temp
  } catch (error) {
    await rm(temp, { force: true })
    throw error
  }
}

// Serialize confirmations even if no change row exists. Recheck after staging.
export async function skillTokenCurrent(tx: Transaction, userId: string, processedToken: string | null) {
  if (userId === systemSkillOwner) {
    // Also serializes confirmation with the very first system installation.
    await tx.rows('SELECT id FROM schema_migrations FOR SHARE')
    return await currentSkillToken(tx, userId) === processedToken
  }
  const [user] = await tx.rows('SELECT user_id FROM users WHERE user_id = $1 FOR UPDATE', [userId])
  if (!user) return false
  return await currentSkillToken(tx, userId, true) === processedToken
}

async function fileInfo(path: string) {
  try {
    const stat = await lstat(path, { bigint: true })
    if (!stat.isFile() || stat.nlink !== 1n) throw new Error('Invalid skill marker file')
    return stat
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

type MarkerLocation = Pick<SkillInstallLocation, 'directory' | 'ensureDirectory' | 'hasInventory'>

// Project and shared installations have separate receipts and confirmation progress.
export class SkillChangeMarker {
  private readonly cache = new Map<string, { stamp: string; token: string }>()

  constructor(private readonly database: Database) {}

  async check(location: MarkerLocation, changeToken: string | null): Promise<boolean> {
    const path = join(location.directory, '.change-token')
    if (!await location.ensureDirectory(false)) return changeToken !== null
    const stat = await fileInfo(path)
    if (!stat) {
      this.cache.delete(path)
      return changeToken !== null || await location.hasInventory()
    }
    const stamp = [stat.dev, stat.ino, stat.ctimeNs, stat.size].join('/')
    const cached = this.cache.get(path)
    if (cached?.stamp === stamp) return cached.token !== changeToken
    const token = await readMarker(path)
    if (token === invalid) return true
    if (this.cache.size >= maxCachedMarkers) this.cache.delete(this.cache.keys().next().value!)
    this.cache.set(path, { stamp, token })
    return token !== changeToken
  }

  async acknowledge(location: MarkerLocation, userId: string, processedToken: string | null): Promise<boolean> {
    const path = join(location.directory, '.change-token')
    if (!await location.ensureDirectory(true)) throw new Error('Missing skill directory')
    if (processedToken !== null && !changeTokenFormat.test(processedToken)) throw new Error('Invalid skill change token')
    const temp = processedToken === null ? undefined : await stageMarker(path, processedToken)
    try {
      return await this.database.transaction(async tx => {
        if (!await skillTokenCurrent(tx, userId, processedToken)) return false
        // Recheck ownership after waiting for concurrent confirmations.
        if (!await location.ensureDirectory(false)) throw new Error('Missing skill directory')
        if (await fileInfo(path) && await readMarker(path) === invalid) throw new Error('Skill marker conflict')
        if (temp) await rename(temp, path)
        else await rm(path, { force: true })
        this.cache.delete(path)
        return true
      })
    } finally {
      if (temp) await rm(temp, { force: true })
    }
  }
}
