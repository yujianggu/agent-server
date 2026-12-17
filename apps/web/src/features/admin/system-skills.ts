import type { AdminSystemSkill } from '@agent-server/protocol'
import { ApiError, errorText, write } from '../../api/client'

export const systemSkillsPath = '/admin/skills/system'
export const systemInstallPath = systemSkillsPath + '/install'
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

export function systemSkillFailure(error: unknown, action: SystemAction) {
  if (!(error instanceof ApiError) || error.status >= 500) {
    const reason = error instanceof ApiError ? errorText(error) + ' ' : ''
    return { refresh: true, message: reason + action + '结果未确认，请刷新列表核实后再决定是否重试。' }
  }
  if (['MARKET_INSTALLATION_CHANGED', 'SKILL_INSTALLATION_CHANGED', 'SKILL_VERSION_CHANGED', 'MARKET_ITEM_CHANGED'].includes(error.code)) {
    return { refresh: true, message: '技能版本或安装状态已变更，请刷新列表后重新确认。' }
  }
  return { refresh: false, message: errorText(error) }
}
