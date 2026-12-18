import { expect, test } from './fixture'

test('第二页官方插件安装冲突后可重试刷新，保留所选插件并显示新版本', async ({ page }) => {
  const success = (data: object) => ({ json: { success: true, data } })
  const source = { sourceType: 'official', sourceCode: 'ai-coding-plugins', name: '官方插件', kind: 'plugin',
    gitProvider: null, repoUrl: null, defaultBranch: null, enabled: true, sortOrder: 0 }
  const card = (number: number, version: number) => ({
    sourceType: source.sourceType, sourceCode: source.sourceCode, sourceName: source.name, id: String(number),
    item: { skill: { id: 'plugin-' + number, name: '分页插件' + number, summary: '安装分页示例' }, installation: null,
      publication: { commit: String(version).repeat(40), version, category: '协作', status: 'published', publishedAt: '2026-01-01T00:00:00Z' } },
  })
  let version = 1
  let failOnce = true
  await page.route('**/api/v1/market/sources?kind=plugin', route => route.fulfill(success({ sources: [source], canManage: false })))
  await page.route('**/api/v1/market/plugins?**', route => {
    const cursor = new URL(route.request().url()).searchParams.get('cursor')
    if (cursor && version === 2 && failOnce) {
      failOnce = false
      return route.fulfill({ status: 503, json: { success: false, error: { code: 'INTERNAL_ERROR', message: '暂时不可用' } } })
    }
    const items = [cursor ? card(2, version) : card(1, version)]
    return route.fulfill(success({ items, categories: ['协作'], nextCursor: cursor ? null : 'second-' + version }))
  })
  await page.route('**/api/v1/plugins/plugin-2/sources?**', route => {
    const selected = new URL(route.request().url()).searchParams.get('version')!
    const content = Buffer.from(JSON.stringify({ name: 'plugin-2', version: selected + '.0.0' })).toString('base64')
    return route.fulfill(success({ commit: selected.repeat(40), directories: [], files: [{ path: '.codex-plugin/plugin.json', content }] }))
  })
  await page.route('**/api/v1/plugins/plugin-2/installation', route => {
    version = 2
    return route.fulfill({ status: 409, json: { success: false, error: { code: 'PACKAGE_VERSION_CHANGED', message: '请确认新版本' } } })
  })
  await page.goto('/plugins')
  await page.getByRole('button', { name: '加载更多' }).click()
  const cardTwo = page.getByRole('article', { name: '分页插件2' })
  await cardTwo.getByRole('button', { name: '查看详情' }).click()
  const detail = page.getByRole('dialog', { name: '分页插件2' })
  const install = detail.getByRole('button', { name: '安装', exact: true })
  await install.click()
  await detail.getByRole('button', { name: '重试', exact: true }).click()
  await expect(detail.getByText('v2', { exact: true })).toBeVisible()
  await expect(detail.getByLabel('安装位置')).toBeEnabled()
  await expect(install).toBeEnabled()
  await detail.getByRole('button', { name: '关闭弹窗' }).click()
  await expect(cardTwo).toContainText('v2')
})
