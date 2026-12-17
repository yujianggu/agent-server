import { expect, test } from 'vitest'
import { adminSystemSkillPageSchema, systemSkillDeleteSchema, systemSkillPutSchema, systemSkillMetadataSchema,
  systemSkillInstallationSchema } from '../src/index.js'

const candidate = { itemId: '45', sourceCode: 'public', sourceName: '示例', sourceType: 'repository',
  title: '示例', summary: '说明', version: 1, commit: 'f'.repeat(40) }
const input = { skillCode: 'pdf.tool', candidate, expectedRevision: null }
const revision = '9948f030-9181-4203-9b33-08343a08025f'
test('system mutations are bound to the seen revision and exact candidate', () => {
  expect(systemSkillPutSchema.parse(input)).toEqual(input)
  for (const other of [{ expectedRevision: undefined }, { expectedRevision: 'x' }, { scope: 'user' },
    { candidate: { ...candidate, version: 0 } }, { candidate: { ...candidate, commit: 'main' } }]) {
    expect(systemSkillPutSchema.safeParse({ ...input, ...other }).success).toBe(false)
  }
  expect(systemSkillDeleteSchema.safeParse({ skillCode: input.skillCode, expectedRevision: null }).success).toBe(false)
  expect(systemSkillDeleteSchema.parse({ skillCode: input.skillCode, expectedRevision: revision })).toBeTruthy()
})

test('system directory supports external codes without exposing internal pin data', () => {
  const installedAt = new Date().toISOString()
  const pin = { ...candidate, installedAt, installedBy: '管理员', revision }
  const page = { items: [{ skillCode: input.skillCode, installed: pin, candidate: null }], total: 1 }
  expect(adminSystemSkillPageSchema.parse(page)).toEqual(page)
  expect(systemSkillInstallationSchema.parse({ scope: 'system', source: 'system', installedAt,
    skill: { id: input.skillCode, name: candidate.title, summary: candidate.summary } })).toBeTruthy()
  expect(systemSkillMetadataSchema.safeParse({ ...candidate, revision }).success).toBe(false)
})
