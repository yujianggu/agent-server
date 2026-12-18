import type { AdminSystemSkill, MarketKind } from '@agent-server/protocol'
import { ApiError, errorText, write } from '../../api/client'

export const packageLabel = { skill: '技能', plugin: '插件' } as const
export const adminRoot = (kind: MarketKind) => '/admin/' + kind + 's'
export const systemPath = (kind: MarketKind) => adminRoot(kind) + '/system'
export const installationsPath = (kind: MarketKind) => adminRoot(kind) + '/installations'
export type SystemAction = '安装' | '替换' | '升级' | '卸载'

export function systemAction({ installed, candidate }: AdminSystemSkill): SystemAction | undefined {
  if (!candidate) return
  if (!installed) return '安装'
  if (installed.itemId !== candidate.itemId) return '替换'
  if (installed.version < candidate.version) return '升级'
}

export function systemVersionLabel(skill: AdminSystemSkill, itemId: string) {
  const pin = skill.installed
  if (!pin) return '未安装'
  const status = pin.itemId !== itemId ? '其他来源' : systemAction(skill) === '升级' ? '可升级' : '已安装'
  return status + ' v' + pin.version
}

// Different sources may share a code. Only the matching card can supply the target.
export function systemCardState(items: AdminSystemSkill[], skillCode: string, itemId: string) {
  const matches = items.filter(skill => skill.skillCode === skillCode)
  const exact = matches.find(skill => skill.candidate?.itemId === itemId)
  if (exact) return exact
  if (matches.length) return { skillCode, installed: matches[0]!.installed, candidate: null }
}

export function systemChangeRequest({ installed, candidate, skillCode }: AdminSystemSkill, action: SystemAction) {
  const expectedRevision = installed?.revision ?? null
  return action === '卸载' ? write({ skillCode, expectedRevision }, 'DELETE')
    : write({ skillCode, candidate, expectedRevision }, 'PUT')
}

const staleChanges = new Set([
  'MARKET_INSTALLATION_CHANGED', 'MARKET_ITEM_CHANGED', 'SKILL_INSTALLATION_CHANGED', 'SKILL_VERSION_CHANGED',
  'PLUGIN_VERSION_CHANGED', 'PLUGIN_MARKET_VERSION_CHANGED',
])

export function systemSkillFailure(error: unknown, action: SystemAction, kind: MarketKind = 'skill') {
  if (!(error instanceof ApiError) || error.status >= 500) {
    const reason = error instanceof ApiError ? errorText(error) + ' ' : ''
    return { refresh: true, message: reason + action + '结果未确认，请刷新列表核实后再决定是否重试。' }
  }
  if (staleChanges.has(error.code)) {
    return { refresh: true, message: packageLabel[kind] + '版本或安装状态已变更，请刷新列表后重新确认。' }
  }
  return { refresh: false, message: errorText(error) }
}
