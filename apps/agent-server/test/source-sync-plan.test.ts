import { expect, test } from 'vitest'
import { planSourceSync, type ExistingSyncCard, type SyncEntry } from '../src/modules/marketplace/source-sync-plan.js'

const commit = 'c'.repeat(40)
function entry(skillCode: string, changes: Partial<SyncEntry> = {}): SyncEntry {
  return { skillCode, repoPath: 'skills/' + skillCode, title: skillCode, summary: 'Description', authorName: null,
    upstreamVersion: null, contentHash: 'a'.repeat(64), files: { commit, files: [], directories: [] }, ...changes }
}
function card(skillCode: string, changes: Partial<ExistingSyncCard> = {}): ExistingSyncCard {
  return { id: 'id-' + skillCode, skillCode, repoPath: 'skills/' + skillCode, status: 'published',
    version: 2, contentHash: 'a'.repeat(64), manual: false, ...changes }
}
function plan(entries: SyncEntry[], current: ExistingSyncCard[] = [], excluded: string[] = []) {
  return planSourceSync({ commit, entries }, current, new Set(excluded)).actions
}

test('creates v1, increments only on changed content, and follows a move under the same code', () => {
  const actions = plan([entry('new'), entry('stable'), entry('moved', { repoPath: 'other' }),
    entry('changed', { contentHash: 'b'.repeat(64), upstreamVersion: '0.1' })],
  [card('stable'), card('moved'), card('changed')])
  expect(actions).toMatchObject([
    { kind: 'create', version: 1, skillCode: 'new' },
    { kind: 'unchanged', version: 2 },
    { kind: 'update', version: 2, current: { id: 'id-moved' }, entry: { repoPath: 'other' } },
    { kind: 'update', version: 3 },
  ])
})

test('restores upstream removals, keeps manual withdrawals, skips excluded codes and never retires unmanaged cards', () => {
  const unlisted = { status: 'unlisted' as const }
  const result = plan([entry('back'), entry('manual', { contentHash: 'b'.repeat(64) }), entry('excluded')],
    [card('back', unlisted), card('manual', { ...unlisted, manual: true }), card('gone'), card('removed', unlisted),
      card('custom', { version: null, contentHash: null })], ['excluded'])
  expect(result).toMatchObject([
    { kind: 'restore', version: 2 }, { kind: 'manual', version: 3 },
    { kind: 'excluded' }, { kind: 'unlist', skillCode: 'gone', version: 2 },
  ])
})

test('adopts a manual card only by matching both code and path, protects rename collisions and all duplicate entries', () => {
  const custom = { version: null, contentHash: null }
  const result = plan([entry('custom'), entry('elsewhere'), entry('new', { repoPath: 'skills/old' }),
    entry('dup'), entry('dup', { repoPath: 'other' })],
  [card('custom', custom), card('elsewhere', { ...custom, repoPath: 'elsewhere' }), card('old'), card('dup')])
  expect(result).toMatchObject([{ kind: 'update', version: 1, current: { id: 'id-custom' } },
    { kind: 'error', skillCode: 'elsewhere' }, { kind: 'error', skillCode: 'new' },
    { kind: 'error', repoPath: 'skills/dup' }, { kind: 'error', repoPath: 'other' }])
  expect(result.slice(1).every(item => item.errorCode && item.message)).toBe(true)
})

test('refuses empty or unexpectedly destructive scans, with a five-card and fifty-percent threshold', () => {
  const cards = Array.from({ length: 10 }, (_, i) => card(String(i)))
  const listed = cards.map(item => entry(item.skillCode))
  for (const retained of [0, 5]) {
    const actions = plan(listed.slice(0, retained), cards)
    expect(actions.some(a => a.kind === 'unlist')).toBe(false)
    expect(actions.some(a => a.kind === 'error')).toBe(true)
  }
  expect(plan(listed.slice(0, 6), cards).filter(a => a.kind === 'unlist')).toHaveLength(4)
  expect(plan(listed.slice(0, 6), [...cards, card('11')]).filter(a => a.kind === 'unlist')).toHaveLength(5)
})

test('a malformed entry cannot withdraw a previously published skill, while valid additions remain available', () => {
  const { actions } = planSourceSync({ commit, entries: [entry('good')],
    errors: [{ repoPath: 'broken', errorCode: 'SKILL_ENTRY_INVALID', message: '无效' }] }, [card('missing')], new Set())
  expect(actions).toContainEqual(expect.objectContaining({ kind: 'error', skillCode: '', repoPath: 'broken' }))
  expect(actions).toContainEqual(expect.objectContaining({ kind: 'create', skillCode: 'good' }))
  expect(actions.some(a => a.kind === 'unlist')).toBe(false)
})

test('a normalized directory shared by multiple cards is never taken over in either order', () => {
  const current = card('report', { version: null, contentHash: null })
  const other = card('legacy', { repoPath: current.repoPath, version: null, contentHash: null })
  for (const cards of [[other, current], [current, other]]) {
    const actions = plan([entry('report'), entry('next')], cards)
    expect(actions).toMatchObject([
      { kind: 'error', skillCode: 'report', errorCode: 'MARKET_SYNC_CONFLICT' },
      { kind: 'create', skillCode: 'next' },
    ])
  }
})
