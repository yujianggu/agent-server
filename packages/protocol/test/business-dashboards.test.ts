import { expect, test } from 'vitest'
import {
  businessDashboardCreateReportInputSchema, businessDashboardDirectorySchema, businessDashboardFolderInputSchema, businessDashboardPinInputSchema,
  businessDashboardPinSchema, businessDashboardReportInputSchema,
} from '../src/business-dashboards.js'

const folderId = 'c7ccdb1b-b5d4-417e-ab77-fd4deb3dbcd7'

test('allows only creation requests to omit the dashboard folder', () => {
  const input = { name: '合格率', embedUrl: 'https://bi.example/embed' }
  expect(businessDashboardCreateReportInputSchema.parse(input)).toEqual(input)
  expect(businessDashboardCreateReportInputSchema.parse({ ...input, folderId })).toEqual({ ...input, folderId })
  expect(businessDashboardCreateReportInputSchema.safeParse({ ...input, folderId: null }).success).toBe(false)
  expect(businessDashboardCreateReportInputSchema.safeParse({ ...input, extra: true }).success).toBe(false)
  expect(businessDashboardReportInputSchema.safeParse(input).success).toBe(false)
})

test('trims directory metadata and accepts an HTTPS embed link with filters', () => {
  expect(businessDashboardFolderInputSchema.parse({ name: ' 质量分析 ' })).toEqual({ name: '质量分析' })
  expect(businessDashboardReportInputSchema.parse({
    folderId, name: ' 合格率 ', embedUrl: ' https://bi.example/embed?a=1#trend ',
  })).toEqual({ folderId, name: '合格率', embedUrl: 'https://bi.example/embed?a=1#trend' })
})

test('rejects invalid identifiers, unsafe URLs, and unknown input fields', () => {
  for (const embedUrl of ['http://bi.example/embed', '//bi.example/embed', 'https:///bi.example',
    'https://a:b@bi.example', 'javascript:alert(1)', 'https://bi.example\\report', 'https://bi.example/a\nb',
    'https://bi.example/' + 'a'.repeat(2050)]) {
    expect(businessDashboardReportInputSchema.safeParse({ folderId, name: '报表', embedUrl }).success).toBe(false)
  }
  expect(businessDashboardReportInputSchema.safeParse({ folderId: 'other', name: '报表', embedUrl: 'https://bi.example' }).success).toBe(false)
  expect(businessDashboardFolderInputSchema.safeParse({ name: '  ' }).success).toBe(false)
  expect(businessDashboardFolderInputSchema.safeParse({ name: 'a\u0000b' }).success).toBe(false)
  expect(businessDashboardFolderInputSchema.safeParse({ name: '质量', workspaceId: folderId }).success).toBe(false)
})

test('defaults older dashboard directories to no pins and accepts only boolean pin changes', () => {
  expect(businessDashboardDirectorySchema.parse({ canManage: false, folders: [] }).pinnedReportIds).toEqual([])
  expect(businessDashboardDirectorySchema.parse({ canManage: false, folders: [], pinnedReportIds: [folderId] }).pinnedReportIds).toEqual([folderId])
  expect(businessDashboardPinInputSchema.parse({ pinned: false })).toEqual({ pinned: false })
  expect(businessDashboardPinSchema.parse({ id: folderId, pinned: true })).toEqual({ id: folderId, pinned: true })
  expect(businessDashboardPinInputSchema.safeParse({ pinned: 'true' }).success).toBe(false)
  expect(businessDashboardPinInputSchema.safeParse({ pinned: true, userId: 'other-user' }).success).toBe(false)
})
