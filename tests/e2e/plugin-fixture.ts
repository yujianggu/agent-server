import type { APIRequestContext } from '@playwright/test'
import { expect, type Page } from './fixture'

export function mockEmptyManagedPluginInstallations(page: Page) {
  return page.route(url => url.pathname === '/api/v1/plugins/installations', route => route.fulfill({ json: { success: true, data: { items: [] } } }))
}

export async function seedInstalledDirectory(page: Page, request: APIRequestContext, entries: {
  plugins?: string[]
  skills?: string[]
}) {
  const response = await request.get('/api/v1/auth/session')
  await expect(response).toBeOK()
  const { data: { user } } = await response.json()
  const key = user.id
  await page.addInitScript(({ key, plugins, skills }) => {
    for (const [kind, installed] of [['plugin', plugins], ['skill', skills]] as const) {
      const storageKey = kind + '-directory.v1.' + key
      if (installed && localStorage.getItem(storageKey) === null) {
        localStorage.setItem(storageKey, JSON.stringify({ installed, custom: [] }))
      }
    }
  }, { key, ...entries })
}
