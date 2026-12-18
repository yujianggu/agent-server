import { expect, it } from 'vitest'
import {
  errorSchema, managedPackageVersionInstallSchema, managedSkillInstallSchema, managedSkillUninstallSchema, repositorySkillInstallSchema,
} from '../src/index.js'

const replacementToken = 'ab'.repeat(32)
const replacement = {
  skillCode: 'demo', replacementToken, project: { id: '102', name: '研发' },
  currentSource: 'repository', currentVersion: 1, currentSourceInfo: { sourceName: '团队仓库', sourceCode: 'team' },
  targetSource: 'market', targetVersion: 2, targetSourceInfo: { sourceName: '官方插件', sourceCode: 'official-plugin' },
}

it('requires both the displayed source and commit on guarded managed skill removal', () => {
  const source = { expectedSource: 'mine' }
  const commit = { expectedCommit: 'c'.repeat(40) }
  for (const input of [{ ...source, ...commit }, { expectedSource: 'market', expectedCommit: 'd'.repeat(64) }]) {
    expect(managedSkillUninstallSchema.parse(input)).toEqual(input)
  }
  for (const invalid of [{}, source, commit, { ...source, ...commit, force: true },
    { ...commit, expectedSource: 'repository' }, { ...source, expectedCommit: 'not-a-commit' }]) {
    expect(managedSkillUninstallSchema.safeParse(invalid).success).toBe(false)
  }
})

it('parses replacement details only for a real source and a full confirmation token', () => {
  const error = { code: 'SKILL_INSTALL_REPLACEMENT_REQUIRED', requestId: 'request', message: '确认覆盖' }
  const parse = (fields: object) => errorSchema.safeParse({ ...error, details: { skillReplacement: fields } })
  expect(parse(replacement).data?.details?.skillReplacement).toEqual(replacement)
  expect(parse({ ...replacement, project: null, targetSource: 'mine', targetSourceInfo: null, currentVersion: null }).success).toBe(true)
  for (const invalid of [{ currentSource: 'system' }, { skillCode: '' }, { replacementToken: 'g'.repeat(64) },
    { targetSource: 'system' }, { targetVersion: 0 }, { currentVersion: -1 }, { project: { id: '102', name: '' } },
    { targetSourceInfo: { sourceName: '团队', sourceCode: 'bad code' } }]) {
    expect(parse({ ...replacement, ...invalid }).success).toBe(false)
  }
})

it('requires only a valid draft commit when installing an author draft', () => {
  const parse = (approval: object) => managedSkillInstallSchema.safeParse({ source: 'mine', approval })
  const commit = 'a'.repeat(40)
  expect(parse({ commit }).success).toBe(true)
  for (const invalid of [{}, { commit: 'short' }, { commit, scenario: 'example', result: 'ok' }]) {
    expect(parse(invalid).success).toBe(false)
  }
})

it('accepts optional confirmation for managed and repository skills, excluding plugins', () => {
  const version = { source: 'market', version: 2 }
  const draft = { source: 'mine', approval: { commit: 'b'.repeat(40) } }
  for (const input of [version, draft]) {
    expect(managedSkillInstallSchema.parse(input)).toEqual(input)
    expect(managedSkillInstallSchema.parse({ ...input, replacementToken })).toEqual({ ...input, replacementToken })
    expect(managedSkillInstallSchema.safeParse({ ...input, replacementToken: '' }).success).toBe(false)
  }
  expect(managedPackageVersionInstallSchema.safeParse({ ...version, replacementToken }).success).toBe(false)
  expect(repositorySkillInstallSchema.parse({})).toEqual({})
  expect(repositorySkillInstallSchema.parse({ replacementToken })).toEqual({ replacementToken })
  expect(repositorySkillInstallSchema.safeParse({ replacementToken: 'a'.repeat(63) }).success).toBe(false)
  expect(repositorySkillInstallSchema.safeParse({ overwrite: true }).success).toBe(false)
})
