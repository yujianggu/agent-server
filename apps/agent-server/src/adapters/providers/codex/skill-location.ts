import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, readlink } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { managedSkillCommitSchema, marketSkillCodeSchema } from '@agent-server/protocol'
import { z } from 'zod'
import { safeSkillSegment } from '../../../modules/managed-skills/git-repository.js'
import type { InstalledSkill, SkillInstallLocation, SkillReference } from '../../../modules/managed-skills/skill-change-plan.js'

const identity = z.string().regex(/^[1-9]\d{0,18}$/)
const digest = z.string().regex(/^[0-9a-f]{64}$/)
const receipt = z.array(z.strictObject({
  skillCode: marketSkillCodeSchema,
  version: z.int().positive(),
  sourceCommit: managedSkillCommitSchema,
  contentHash: digest.optional(),
  source: z.enum(['mine', 'market', 'repository']),
  skillId: identity.optional(),
  repositoryItemId: identity.optional(),
  linkHash: digest.optional(),
  previousLinkHash: digest.optional(),
}).refine(item => item.source === 'repository'
  ? !!item.repositoryItemId && !item.skillId : !!item.skillId && !item.repositoryItemId))

export type LocalPin = z.infer<typeof receipt>[number]
export const inventoryName = '.agent-server-skills.json'
export const pendingName = '.agent-server-skills.pending.json'
export const maxReceiptBytes = 8 * 1024 * 1024
export const linkHash = (target: string) => createHash('sha256').update(target).digest('hex')

export function publicPin({ linkHash: _current, previousLinkHash: _old, ...pin }: LocalPin) {
  return pin
}

export function parsePins(raw: unknown) {
  const pins = receipt.parse(raw)
  if (new Set(pins.map(pin => safeSkillSegment(pin.skillCode))).size !== pins.length) throw new Error('Ambiguous skill inventory')
  return pins
}

async function info(path: string) {
  try { return await lstat(path) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

async function checkDirectory(path: string, create: boolean) {
  if (create) await mkdir(path, { recursive: true, mode: 0o700 })
  const stat = await info(path)
  if (!stat) return false
  if (!stat.isDirectory() || stat.mode & 0o022 || (process.getuid && stat.uid !== process.getuid())) {
    throw new Error('Unsafe project skill directory')
  }
  return true
}

async function inventoryExists(path: string) {
  const stat = await info(path)
  if (stat && !stat.isFile()) throw new Error('Invalid skill inventory')
  return !!stat
}

export async function readInventory(directory: string, name: typeof inventoryName | typeof pendingName) {
  const path = join(directory, name)
  if (!await inventoryExists(path)) return undefined
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > maxReceiptBytes || stat.nlink !== 1 || (stat.mode & 0o077)
      || (process.getuid && stat.uid !== process.getuid())) throw new Error('Invalid skill inventory')
    const pins = parsePins(JSON.parse(await file.readFile('utf8')))
    if (name === inventoryName && pins.some(pin => pin.previousLinkHash)) throw new Error('Invalid skill inventory')
    return pins
  } finally { await file.close() }
}

export class SkillNameConflict extends Error {}
export class SkillLinkDrift extends Error {}

// Bind the comparison to the exact redirection seen locally without adding
// untrusted link text or a provider-specific field to the shared plan.
const observedDrift = new WeakMap<InstalledSkill, string>()
export function observedLinkDrift(pin: InstalledSkill) {
  return observedDrift.get(pin)
}

// A private receipt identifies the managed slot. In repair mode a redirected
// link is inspected as literal text only, never as a source of installation files.
export async function managedLink(path: string, pin?: LocalPin, repair = false) {
  const stat = await info(path)
  if (!stat) return undefined
  if (!stat.isSymbolicLink() || !(pin?.linkHash || pin?.previousLinkHash)) {
    throw new SkillNameConflict('Project skill name conflict')
  }
  if (stat.nlink !== 1 || (process.getuid && stat.uid !== process.getuid())) throw new Error('Unsafe skill link')
  const target = await readlink(path)
  const hash = linkHash(target)
  if (!repair && hash !== pin.linkHash && hash !== pin.previousLinkHash) throw new SkillLinkDrift('Unverified skill link')
  return target
}

async function inspectEntry(directory: string, item: LocalPin, repair: boolean): Promise<InstalledSkill> {
  const pin = publicPin(item)
  const root = join(directory, safeSkillSegment(pin.skillCode))
  if (repair) {
    try {
      const target = await managedLink(root, item, true)
      const hash = target && linkHash(target)
      if (hash && hash === item.linkHash) return pin
      const damaged = { ...pin, damaged: true }
      if (hash) observedDrift.set(damaged, hash)
      return damaged
    } catch (error) {
      if (error instanceof SkillNameConflict) return { ...pin, damaged: true }
      throw error
    }
  }
  if (item.linkHash || item.previousLinkHash) return await managedLink(root, item) ? pin : { ...pin, damaged: true }
  // Legacy directories can be inspected but the installer never replaces them.
  const folder = await info(root)
  if (!folder) return { ...pin, damaged: true }
  if (!folder.isDirectory()) throw new Error('Unverified skill directory')
  const entry = await info(join(root, 'SKILL.md'))
  if (entry && !entry.isFile()) throw new Error('Unverified skill entry')
  return entry?.size ? pin : { ...pin, damaged: true }
}

async function inBatches<T, R>(items: readonly T[], visit: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = []
  for (let i = 0; i < items.length; i += 16) {
    results.push(...await Promise.all(items.slice(i, i + 16).map(visit)))
  }
  return results
}

export function codexSkillLocation(workspace: string): SkillInstallLocation {
  if (!isAbsolute(workspace)) throw new Error('Expected a physical project directory')
  const parent = join(workspace, '.agents')
  const directory = join(parent, 'skills')
  const ensureDirectory = async (create: boolean) => {
    if (!await checkDirectory(workspace, false)) throw new Error('Missing project directory')
    return await checkDirectory(parent, create) && await checkDirectory(directory, create)
  }
  return {
    directory, ensureDirectory,
    async hasInventory() {
      return await ensureDirectory(false) && (await inventoryExists(join(directory, pendingName))
        || await inventoryExists(join(directory, inventoryName)))
    },
    async listInstalledSkills(expected, options) {
      if (!await ensureDirectory(false)) return []
      const pending = await readInventory(directory, pendingName)
      const pins = pending ?? await readInventory(directory, inventoryName) ?? []
      const repair = options?.repair === true
      if (!repair) {
        const names = new Set(pins.map(pin => pin.skillCode))
        await inBatches(expected.filter(pin => !names.has(pin.skillCode)), async pin => {
          if (await info(join(directory, safeSkillSegment(pin.skillCode)))) throw new SkillNameConflict('Project skill name conflict')
        })
      }
      const installed = await inBatches(pins, pin => inspectEntry(directory, pin, repair))
      return pending ? installed.map(pin => pin.damaged ? pin : { ...pin, damaged: true }) : installed
    },
  }
}
