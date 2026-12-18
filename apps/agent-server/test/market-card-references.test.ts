import { expect, test, vi } from 'vitest'
import type { Transaction } from '../src/adapters/persistence/database.js'
import { cardReferences } from '../src/adapters/persistence/market-card-references.js'
import { packageTransaction } from '../src/modules/managed-skills/records.js'

function card(id: number) {
  return { id, source_code: 'repo', skill_code: 'skill-' + id, plugin_code: null, status: 'draft' as const }
}

function fixture() {
  const legacy = 'aaaabbbb-cccc-dddd-eeee-ffffffffffff'
  const query = vi.fn((sql: string) => {
    if (sql.includes('managed_package_installations')) return [{ repository_item_id: '1', total: '2' }]
    if (sql.includes('market_item_legacy_ids')) return [{ item_id: '2', legacy_id: legacy }]
    if (sql.includes('package_install_git_operations')) return [{
      source: 'repository', kind: 'install', package_key: 'repo_' + legacy, payload: {},
      old_path: 'someone/repo/skill-3/v1', target_path: null,
    }]
    throw new Error('unexpected query')
  })
  const tx: Transaction = {
    async rows<T extends Record<string, unknown>>(sql: string) { return query(sql) as unknown as T[] },
    async run() { throw new Error('unexpected write') },
    async exec() { throw new Error('unexpected write') },
  }
  return { tx, query }
}

test.for(['skill', 'plugin'] as const)('reads %s references in a bounded number of queries and separates cards on the same page', async kind => {
  const { tx, query } = fixture()
  const cards = Array.from({ length: 100 }, (_, index) => {
    const item = card(index + 1)
    return kind === 'skill' ? item : { ...item, plugin_code: item.skill_code, skill_code: null }
  })
  const references = await cardReferences(packageTransaction(tx, kind), cards, 'delete')
  const results = cards.map(references)
  expect(query).toHaveBeenCalledTimes(3)
  expect(query.mock.calls[0]![0]).toContain(`package_kind = '${kind}' AND scope_type = 'system'`)
  expect(query.mock.calls[1]![0]).toContain(`package_kind = '${kind}' AND status = 'pending'`)
  expect(results[0]).toEqual({ installationCount: 2, blocker: 'installed' })
  expect(results[1]?.blocker).toBe('pending')
  expect(results[2]?.blocker).toBe('pending')
  expect(results.slice(3).every(result => result.blocker === null)).toBe(true)
})

test('skips reading the Git queue when every card already has a deletion restriction', async () => {
  const { tx, query } = fixture()
  const cards = [card(1), { ...card(2), syncing: 1 }, { ...card(3), status: 'published' as const }]
  const references = await cardReferences(tx, cards, 'delete')
  expect(cards.map(references).map(result => result.blocker)).toEqual(['installed', 'sync', 'published'])
  expect(query).toHaveBeenCalledTimes(1)
})
