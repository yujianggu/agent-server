export interface SkillReference {
  skillCode: string
  source: string
  skillId?: string
  repositoryItemId?: string
  version: number
  sourceCommit: string
  contentHash?: string
}

export type InstalledSkill = SkillReference & { damaged?: boolean }
type Change = { current: InstalledSkill; target: SkillReference }

export interface SkillChangePlan {
  changeToken: string | null
  add: SkillReference[]
  update: Change[]
  replace: Change[]
  remove: InstalledSkill[]
}

function byCode<T extends SkillReference>(items: readonly T[]) {
  const index = new Map(items.map(item => [item.skillCode, item]))
  if (index.size !== items.length) throw new Error('Ambiguous skill inventory')
  return index
}

// Scope selects the winner before comparison. An identical pin inherited from a
// different scope does not need to be reinstalled.
export function compareSkills(changeToken: string | null, expected: readonly SkillReference[],
  installed: readonly InstalledSkill[]): SkillChangePlan {
  const desired = byCode(expected)
  const local = byCode(installed)
  const plan: SkillChangePlan = { changeToken, add: [], update: [], replace: [], remove: [] }
  for (const [code, target] of desired) {
    const current = local.get(code)
    if (!current) plan.add.push(target)
    else if (current.source !== target.source || current.skillId !== target.skillId ||
      current.repositoryItemId !== target.repositoryItemId) plan.replace.push({ current, target })
    else if (current.damaged || current.version !== target.version || current.sourceCommit !== target.sourceCommit ||
      (target.contentHash !== undefined && target.contentHash !== current.contentHash)) plan.update.push({ current, target })
  }
  for (const [code, current] of local) if (!desired.has(code)) plan.remove.push(current)
  return plan
}

export function hasChanges(plan: SkillChangePlan) {
  return plan.add.length + plan.update.length + plan.replace.length + plan.remove.length > 0
}

// Providers supply a trusted execution directory or null for a fresh, non-persistent environment.
export interface SkillInstallLocation {
  readonly directory: string
  ensureDirectory(create: boolean): Promise<boolean>
  hasInventory(): Promise<boolean>
  listInstalledSkills(expected: readonly SkillReference[], options?: { repair?: boolean }): Promise<InstalledSkill[]>
}
