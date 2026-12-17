import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { managedSkillCommitSchema, marketSkillCodeSchema } from '@agent-server/protocol'
import { z } from 'zod'
import type { SkillNotice } from '../turns/ports/turn-provider.js'
import type { SkillInstallLocation, SkillReference } from './skill-change-plan.js'

const filename = '.agent-server-skill-errors.json'
const byteLimit = 8 * 1024 * 1024
const delays = [0, 60_000, 300_000, 1_800_000]
const timestamp = z.int().nonnegative()
const failure = z.strictObject({
  skillCode: marketSkillCodeSchema, source: z.enum(['mine', 'market', 'repository']),
  skillId: z.string().regex(/^\d{1,19}$/).optional(), repositoryItemId: z.string().regex(/^\d{1,19}$/).optional(),
  version: z.int().positive(), sourceCommit: managedSkillCommitSchema, contentHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  errorCode: z.string().regex(/^SKILL_[A-Z_]{1,64}$/), retryCount: z.int().positive(),
  firstFailedAt: timestamp, lastFailedAt: timestamp, nextRetryAt: timestamp, notified: z.boolean(),
})

type Failure = z.infer<typeof failure>
export type Failures = ReadonlyMap<string, Failure>
export function samePin(a: SkillReference, b: SkillReference) {
  return a.skillCode === b.skillCode && a.source === b.source && a.sourceCommit === b.sourceCommit &&
    a.version === b.version && a.skillId === b.skillId && a.repositoryItemId === b.repositoryItemId && a.contentHash === b.contentHash
}

export function dueForRetry(item: Failure, mentions: ReadonlySet<string>, now: number) {
  return item.nextRetryAt <= now || mentions.has(item.skillCode.toLowerCase().normalize('NFC'))
}

// Only authoritative pins can create records. Local metadata schedules attempts, never grants access.
export function recordFailures(previous: Failures, pins: readonly SkillReference[], failed: ReadonlyMap<string, string>,
  deferred: ReadonlySet<string>, now: number) {
  const errors = new Map<string, Failure>()
  const notices: SkillNotice[] = []
  for (const pin of pins) {
    const { skillCode, version } = pin
    const prior = previous.get(skillCode)
    if (prior && deferred.has(skillCode) && samePin(prior, pin)) {
      errors.set(skillCode, prior)
      continue
    }
    const errorCode = failed.get(skillCode)
    if (!errorCode) {
      if (prior?.notified) notices.push({ skillCode, version, errorCode: prior.errorCode,
        state: 'recovered', notify: true, retryCount: prior.retryCount })
      continue
    }
    const old = prior && samePin(prior, pin) && prior.errorCode === errorCode ? prior : undefined
    const retryCount = (old?.retryCount ?? 0) + 1
    const nextRetryAt = now + delays[Math.min(retryCount, delays.length) - 1]!
    errors.set(skillCode, failure.parse({ ...pin, errorCode, retryCount, firstFailedAt: old?.firstFailedAt ?? now,
      lastFailedAt: now, nextRetryAt, notified: true }))
    notices.push({ skillCode, version, errorCode, state: 'unavailable', notify: !old?.notified, retryCount })
  }
  return { errors, notices }
}

async function existing(path: string) {
  const stat = await lstat(path).catch(error => {
    if (error.code !== 'ENOENT') throw error
    return undefined
  })
  if (stat && (!stat.isFile() || stat.nlink !== 1 || stat.size > byteLimit || (stat.mode & 0o077) ||
      (process.getuid && stat.uid !== process.getuid()))) throw new Error('Unsafe skill failure state')
  return stat
}

export async function readFailures(location: SkillInstallLocation): Promise<Failures> {
  if (!await location.ensureDirectory(false)) return new Map()
  const path = join(location.directory, filename)
  const stat = await existing(path)
  if (!stat) return new Map()
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const opened = await file.stat()
    if (opened.ino !== stat.ino || opened.dev !== stat.dev || opened.ctimeMs !== stat.ctimeMs) throw new Error('Changed skill failure state')
    const items = z.array(failure).parse(JSON.parse(await file.readFile('utf8')))
    const result = new Map(items.map(item => [item.skillCode, item]))
    if (result.size !== items.length) throw new Error('Ambiguous skill failure state')
    return result
  } finally { await file.close() }
}

export async function saveFailures(location: SkillInstallLocation, errors: Failures, previous?: Failures) {
  if (!await location.ensureDirectory(!!errors.size)) return
  const path = join(location.directory, filename)
  const stat = await existing(path)
  if (previous && !isDeepStrictEqual(await readFailures(location), previous)) throw new Error('Stale skill failure state')
  const verifyFile = async () => {
    const current = await existing(path)
    if (current?.ino !== stat?.ino || current?.dev !== stat?.dev || current?.ctimeMs !== stat?.ctimeMs) {
      throw new Error('Changed skill failure state')
    }
  }
  if (!errors.size) {
    await verifyFile()
    if (stat) await unlink(path)
    return
  }
  const body = JSON.stringify([...errors.values()])
  if (Buffer.byteLength(body) > byteLimit) throw new Error('Skill failure state too large')
  const temp = path + '.' + randomUUID()
  const file = await open(temp, 'wx', 0o600)
  try {
    try { await file.writeFile(body) }
    finally { await file.close() }
    if (!await location.ensureDirectory(false)) throw new Error('Missing project skill directory')
    await verifyFile()
    await rename(temp, path)
  } catch (error) {
    await unlink(temp).catch(e => { if (e.code !== 'ENOENT') throw e })
    throw error
  }
}
