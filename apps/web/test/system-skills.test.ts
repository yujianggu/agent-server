import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { AdminSystemSkill, SystemSkillCandidate, SystemSkillPin } from '@agent-server/protocol'
import { expect, test } from 'vitest'
import { SystemSkillActions } from '../src/features/admin/SystemSkillActions'
import { AdminWorkspace } from '../src/features/admin/AdminWorkspace'
import { ApiError } from '../src/api/client'
import { systemSkillFailure, systemAction, systemCardState, systemChangeRequest, systemVersionLabel } from '../src/features/admin/system-skills'

const candidate: SystemSkillCandidate = { itemId: '1', sourceName: '官方', sourceCode: 'official', sourceType: 'official',
  title: '报表', summary: '制作报表', version: 2, commit: 'a'.repeat(40) }
const installed: SystemSkillPin = { ...candidate, version: 1, commit: 'b'.repeat(40), revision: 'rev',
  installedBy: 'admin', installedAt: '2026-12-15T09:30:00.000Z' }
const skill: AdminSystemSkill = { skillCode: 'report', candidate, installed }
const other: AdminSystemSkill = { ...skill, candidate: { ...candidate, itemId: '2', sourceName: '仓库' } }

test('system skill navigation includes a single parent and a separate market picker', () => {
  const render = (route: string) => renderToStaticMarkup(createElement(AdminWorkspace, {
    route, allowed: true, navigate() {}, sidebarOpen: true, setSidebarOpen() {},
  }))
  const overview = render('/admin/skills/overview')
  expect(overview).toMatch(/市场技能列表.*系统安装技能.*用户安装技能/)
  expect(overview).not.toContain('安装系统技能')
  expect(render('/admin/skills/system')).toMatch(/安装系统技能.*<table.*安装人.*安装时间/)
  const picker = render('/admin/skills/system/install')
  expect(picker).toContain('返回系统安装技能')
  expect(picker).toContain('value="available" selected=""')
  expect(picker).not.toContain('安装人')
  expect(render('/admin/skills/system/unknown')).toContain('页面不存在')
})

test('system skill actions distinguish a new install, replacement, upgrade and unchanged or unavailable targets', () => {
  expect(systemAction({ ...skill, installed: null })).toBe('安装')
  expect(systemAction(other)).toBe('替换')
  expect(systemAction(skill)).toBe('升级')
  expect(systemAction({ ...skill, candidate: null })).toBeUndefined()
  expect(systemAction({ ...skill, candidate: { ...candidate, version: 1 } })).toBeUndefined()
  expect(systemVersionLabel(skill, '1')).toBe('可升级 v1')
  expect(systemVersionLabel(skill, '2')).toContain('其他来源')
  expect(systemVersionLabel({ ...skill, installed: null }, '1')).toBe('未安装')
  expect(systemVersionLabel({ ...skill, candidate: null }, '1')).toBe('已安装 v1')
})

test('quick action requires an exact card match and retains other-source installation state', () => {
  const items = [skill, other]
  expect(systemCardState(items, 'report', '2')).toEqual(other)
  expect(systemCardState(items, 'report', '3')).toEqual({ ...skill, candidate: null })
  expect(systemCardState(items, 'different', '2')).toBeUndefined()
})

test('all writes include the seen system revision and only the fields needed by the endpoint', () => {
  expect(JSON.parse(systemChangeRequest({ ...skill, installed: null }, '安装').body as string))
    .toEqual({ skillCode: 'report', candidate, expectedRevision: null })
  const update = systemChangeRequest(skill, '升级')
  expect(update.method).toBe('PUT')
  expect(JSON.parse(update.body as string)).toEqual({ skillCode: 'report', candidate, expectedRevision: installed.revision })
  const remove = systemChangeRequest(skill, '卸载')
  expect(remove.method).toBe('DELETE')
  expect(JSON.parse(remove.body as string)).toEqual({ skillCode: 'report', expectedRevision: installed.revision })
})

test('stale versions and lost responses request refresh while configuration errors remain actionable', () => {
  for (const code of ['MARKET_INSTALLATION_CHANGED', 'SKILL_INSTALLATION_CHANGED', 'SKILL_VERSION_CHANGED']) {
    expect(systemSkillFailure(new ApiError(409, code, '变更'), '升级')).toMatchObject({ refresh: true })
  }
  expect(systemSkillFailure(new ApiError(409, 'MARKET_OFFICIAL_SOURCE_DISABLED', '官方市场来源已停用'), '安装'))
    .toEqual({ refresh: false, message: '官方市场来源已停用' })
  expect(systemSkillFailure(new Error('网络错误'), '卸载')).toMatchObject({ refresh: true, message: expect.stringContaining('结果未确认') })
})

test('only the system directory offers removal and both entry points gate writes on candidate availability', () => {
  const render = (item: AdminSystemSkill, view: 'installed' | 'market' | 'shortcut') =>
    renderToStaticMarkup(createElement(SystemSkillActions, { item, view, disabled: false, review() {} }))
  expect(render(skill, 'installed')).toMatch(/升级 报表.*卸载 报表/)
  expect(render({ ...skill, candidate: null }, 'installed')).toContain('卸载 报表')
  expect(render({ ...skill, candidate: null }, 'shortcut')).toBe('')
  expect(render({ ...skill, installed: null }, 'shortcut')).toContain('系统安装 报表')
  expect(render(skill, 'shortcut')).toContain('系统升级 报表')
  expect(render(other, 'market')).toContain('替换 报表')
  expect(render(other, 'market')).not.toContain('卸载')
  expect(render({ ...skill, candidate: { ...candidate, version: 1 } }, 'market')).toContain('已安装')
})

test('plugin admin has three entries and a separate picker with the shared filters', () => {
  const render = (path: string, allowed = true) => renderToStaticMarkup(createElement(AdminWorkspace, {
    route: '/admin/plugins' + path, allowed, navigate() {}, sidebarOpen: true, setSidebarOpen() {},
  }))
  const overview = render('/overview')
  expect(overview).toMatch(/市场插件列表.*系统安装插件.*用户安装插件/)
  expect(overview).not.toContain('安装系统插件')
  const system = render('/system')
  expect(system).toMatch(/安装系统插件.*<table.*插件代号.*插件名称.*安装人.*安装时间/)
  expect(system).toMatch(/class="form-select"><select name="sourceCode"/)
  const picker = render('/system/install/')
  expect(picker).toMatch(/href="\/admin\/plugins\/system".*系统安装插件.*安装系统插件/)
  expect(picker).toContain('返回系统安装插件')
  expect(picker).toMatch(/class="form-select"><select name="status".*value="available" selected=""/)
  expect(picker).not.toContain('安装人')
  const users = render('/installations')
  expect(users).toMatch(/class="form-select"><select name="scope"/)
  expect(users).toMatch(/class="form-select"><select name="source".*我的插件/)
  expect(users).toContain('用户安装插件')
  expect(users).toMatch(/class="form-select"><select aria-label="每页条数"/)
  expect(users).not.toContain('我的技能')
  expect(users).not.toContain('type="checkbox"')
  expect(users).not.toContain('卸载')
  expect(render('/system/install', false)).toContain('没有后台管理权限')
  expect(render('/system/unknown')).toContain('页面不存在')
})

test('plugin writes retain the reviewed package and conflicts name the correct object', () => {
  const target = { ...candidate, packageVersion: '1.0.2', packageDigest: 'c'.repeat(64), pluginSkills: [] }
  const update = systemChangeRequest({ ...skill, candidate: target }, '升级')
  expect(JSON.parse(update.body as string)).toEqual({ skillCode: 'report', candidate: target, expectedRevision: installed.revision })
  for (const code of ['MARKET_INSTALLATION_CHANGED', 'PLUGIN_VERSION_CHANGED', 'PLUGIN_MARKET_VERSION_CHANGED']) {
    expect(systemSkillFailure(new ApiError(409, code, '变更'), '升级', 'plugin'))
      .toMatchObject({ refresh: true, message: expect.stringContaining('插件版本') })
  }
})
