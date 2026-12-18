import type { IncomingMessage, ServerResponse } from 'node:http'
import { expect, test, vi } from 'vitest'
import type { MarketplaceRepository } from '../src/modules/marketplace/marketplace-repository.js'
import { createMarketApi, createSkillMarketAdminApi } from '../src/transport/http/market.js'

test.for([
  '/market/sources?kind=skill', '/market/items?kind=plugin', '/market/items/1',
  '/market/skill-installations', '/market/plugin-installations?scope=project',
  '/admin/plugins/items', '/admin/plugins/items/1', '/admin/plugins/sources',
])('rechecks access before sending a completed market query %s', async path => {
  const url = new URL(path, 'http://localhost')
  const query = vi.fn(async () => [])
  const store = {
    sources: query, items: query, item: query,
    skillInstallations: { list: query }, pluginInstallations: { list: query },
  } as unknown as MarketplaceRepository
  const route = path.startsWith('/market/') ? createMarketApi(store) : createSkillMarketAdminApi(store, 'plugin')
  const response = { writeHead: vi.fn(), end: vi.fn() }
  const recheck = async () => {
    expect(query).toHaveBeenCalledOnce()
    throw new Error('session revoked')
  }
  await expect(route({ userId: 'test' }, url.pathname, url.searchParams, { method: 'GET' } as IncomingMessage,
    response as unknown as ServerResponse, recheck)).rejects.toThrow('session revoked')
  expect(response.end).not.toHaveBeenCalled()
})
