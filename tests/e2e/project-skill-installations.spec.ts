import { randomUUID } from 'node:crypto'
import type { Locator, Route } from '@playwright/test'
import { expect, test, type Page } from './fixture'

async function openPickerBelow(location: Locator) {
  await location.click()
  const firstOption = location.getByRole('option', { name: '用户维度' })
  await expect(firstOption).toBeVisible()
  const field = (await location.boundingBox())!
  const row = (await firstOption.boundingBox())!
  expect(row.y - field.y - field.height).toBeGreaterThanOrEqual(0)
  expect(row.y - field.y - field.height).toBeLessThanOrEqual(10)
  expect(Math.abs(row.x - field.x)).toBeLessThanOrEqual(6)
  expect(Math.abs(row.x + row.width - field.x - field.width)).toBeLessThanOrEqual(6)
}

async function whileProjectReadIsPending(page: Page, path: string, select: () => Promise<unknown>, check: () => Promise<void>) {
  const matches = (url: URL) => url.pathname === path && url.searchParams.has('projectId')
  let intercepted!: (route: Route) => void
  const pending = new Promise<Route>(resolve => { intercepted = resolve })
  await page.route(matches, intercepted, { times: 1 })
  await select()
  const route = await pending
  try {
    await check()
  } finally {
    await route.continue()
  }
}

test('项目可从作者页安装、从市场更新，卸载后个人安装仍固定到原版本', async ({ page, request }) => {
  const id = 'project-review-' + randomUUID().slice(0, 8)
  const name = '项目评审 ' + id
  const path = '/api/v1/skills/' + id
  const project = '研发协作'
  const otherProject = 'agent-server'
  const created = await request.post('/api/v1/skills', { data: { id, name, summary: '复核项目记录。' } })
  await expect(created).toBeOK()
  const headers = { 'X-Skill-Id': (await created.json()).data.workId }

  async function publish(body: string, baseCommit: string | null, projectId?: string) {
    const saved = await request.put(path + '/sources', { headers, data: {
      baseCommit, directories: [], files: [{ path: 'SKILL.md', content:
        Buffer.from(`---\nname: ${id}\ndescription: 评审\n---\n\n${body}\n`).toString('base64') }],
    } })
    await expect(saved).toBeOK()
    const { data: { commit } } = await saved.json()
    const installation = path + '/installation' + (projectId ? '?projectId=' + projectId : '')
    const installed = await request.put(installation, { headers, data: {
      source: 'mine', approval: { commit },
    } })
    await expect(installed).toBeOK()
    const { data: { version } } = await installed.json()
    const published = await request.put(path + '/publication', { headers, data: {
      version, categoryId: 'collaboration', requestId: randomUUID(),
    } })
    await expect(published).toBeOK()
    if (projectId) await expect(await request.put(installation, { headers, data: { source: 'mine', version: 1 } })).toBeOK()
    else await expect(await request.delete(installation)).toBeOK()
    return commit as string
  }

  const first = await publish('第一版评审步骤', null)
  await page.goto('/plugins?view=my-skills&skill=' + id)
  const main = page.getByRole('main')
  const sidebar = page.getByRole('complementary', { name: '插件菜单' })
  await main.getByRole('button', { name: '安装技能', exact: true }).click()
  const install = page.getByRole('dialog', { name: '安装技能', exact: true })
  const location = install.getByLabel('安装位置')
  await expect(location.getByRole('option', { name: project })).toBeAttached()
  const field = (await location.boundingBox())!
  const arrow = install.locator('.form-select svg')
  await expect(arrow).toBeVisible()
  const icon = (await arrow.boundingBox())!
  expect(field.x + field.width - icon.x - icon.width).toBeGreaterThanOrEqual(12)
  await openPickerBelow(location)
  await page.keyboard.press('Escape')
  await expect(install).toBeVisible()
  await expect(location).toHaveValue('')
  const viewport = page.viewportSize()!
  await page.setViewportSize({ width: 375, height: 300 })
  await openPickerBelow(location)
  await location.getByRole('option', { name: project, exact: true }).click()
  await page.setViewportSize(viewport)
  const otherProjectId = await install.getByRole('option', { name: otherProject, exact: true }).getAttribute('value')
  expect(otherProjectId).toBeTruthy()
  await expect(await request.put(path + '/installation?projectId=' + otherProjectId, {
    headers, data: { source: 'mine', version: 1 },
  })).toBeOK()
  await install.getByRole('button', { name: '确认安装' }).click()
  await expect(install).toBeHidden()
  const header = main.locator('.skill-detail-header')
  const projectBadge = header.getByRole('button', { name: '项目维度 · 2 个项目' })
  await expect(projectBadge).toBeVisible()
  await expect(header.getByText('未安装', { exact: true })).toHaveCount(0)
  await projectBadge.hover()
  const installedProjects = header.getByRole('list', { name: '已安装项目' })
  for (const target of [project, otherProject]) {
    await expect(installedProjects.getByRole('listitem').filter({ hasText: target })).toContainText('v1')
  }
  await projectBadge.click()
  await projectBadge.press('Escape')
  await expect(installedProjects).toBeHidden()
  await header.getByRole('button', { name: '卸载技能' }).click()
  const chooseTarget = page.getByRole('dialog', { name: '卸载技能' })
  await expect(chooseTarget.getByRole('button', { name: '确认卸载' })).toBeDisabled()
  await chooseTarget.getByLabel('卸载位置').selectOption({ label: '项目 · ' + project + ' · v1' })
  await expect(chooseTarget.getByRole('button', { name: '确认卸载' })).toBeEnabled()
  await chooseTarget.getByRole('button', { name: '取消', exact: true }).click()
  await main.getByRole('button', { name: '安装技能', exact: true }).click()
  await expect(location.getByRole('option', { name: project })).toBeAttached()
  await page.setViewportSize({ width: 320, height: 667 })
  const initialDialog = await install.boundingBox()
  await whileProjectReadIsPending(page, path + '/detail', () => location.selectOption({ label: project }), async () => {
    expect.soft(await install.boundingBox(), '读取安装记录时弹窗应保持原位').toEqual(initialDialog)
    await expect(install.getByRole('button', { name: '检查中…' })).toBeDisabled()
  })
  await expect(install.getByRole('button', { name: '已安装 v1', exact: true })).toBeDisabled()
  expect.soft(await install.boundingBox(), '显示项目安装版本时弹窗应保持原位').toEqual(initialDialog)
  await install.getByRole('button', { name: '取消', exact: true }).click()
  await page.setViewportSize(viewport)

  await sidebar.getByRole('button', { name: '技能市场', exact: true }).click()
  const card = main.getByRole('article', { name, exact: true })
  await card.getByRole('button', { name: '安装', exact: true }).click()
  await expect(card.getByRole('button', { name: '已安装 v1' })).toBeDisabled()
  await publish('第二版评审步骤', first, otherProjectId!)
  await main.getByRole('searchbox', { name: '搜索技能' }).fill(id)
  const personalUpdate = card.getByRole('button', { name: '更新到 v2' })
  await expect(personalUpdate).toBeEnabled()
  await expect(main.getByLabel('安装位置')).toHaveCount(0)
  const previousCard = await card.elementHandle()
  await card.getByRole('button', { name: '查看详情' }).click()
  const marketDetail = page.getByRole('dialog', { name, exact: true })
  const marketLocation = marketDetail.getByLabel('安装位置')
  await whileProjectReadIsPending(page, '/api/v1/skills/installations',
    () => marketLocation.selectOption({ label: project }), async () => {
      expect(await previousCard!.evaluate(node => node.isConnected)).toBe(true)
      await expect(marketDetail.locator('.managed-market-footer .market-skill-install')).toBeDisabled()
    })
  const installToProject = marketDetail.getByRole('button', { name: '安装', exact: true })
  await installToProject.click()
  const replace = page.getByRole('dialog', { name: '覆盖安装技能', exact: true })
  await expect(replace).toContainText(id)
  await expect(replace).toContainText('我的技能')
  await expect(replace).toContainText('项目「' + project + '」')
  await expect(replace).toContainText('官方技能市场')
  await expect(replace).toContainText('v1')
  await expect(replace).toContainText('v2')
  await replace.getByRole('button', { name: '取消', exact: true }).click()
  await expect(installToProject).toBeEnabled()
  await installToProject.click()
  await expect(replace).toBeVisible()
  const confirmed = page.waitForResponse(response => response.ok() && response.request().method() === 'PUT'
    && new URL(response.url()).pathname === path + '/installation')
  await replace.getByRole('button', { name: '确认覆盖安装' }).click()
  const { data: { projectId, commit } } = await (await confirmed).json()
  await expect(marketDetail.getByRole('button', { name: '已安装 v2' })).toBeDisabled()
  await marketLocation.selectOption('')
  await expect(marketDetail.getByRole('button', { name: '更新到 v2' })).toBeEnabled()
  await marketDetail.getByRole('button', { name: '关闭弹窗' }).click()
  await expect(personalUpdate).toBeEnabled()

  const marketUrl = page.url()
  const projectUrl = '/projects/' + projectId + '?tab=skills'
  await page.goto(projectUrl)
  const active = main.getByRole('region', { name: '当前项目生效的技能' }).getByRole('button').filter({ hasText: name })
  await expect(active).toHaveCount(1)
  await expect(active).toContainText('项目 · v2')
  await active.click()
  await expect(marketDetail.getByRole('article', { name: '文件预览' })).toContainText('第二版评审步骤')
  await page.goto(marketUrl)
  await sidebar.getByRole('button', { name: '已安装技能', exact: true }).click()
  const scope = main.getByRole('combobox', { name: '安装归属', exact: true })
  const search = main.getByRole('searchbox', { name: '搜索已安装技能' })
  await search.fill(id)
  await expect(card).toHaveCount(3)
  const projectCard = card.filter({ hasText: project })
  await expect(projectCard).toContainText('已安装 v2')
  await expect(card.filter({ hasText: '个人' })).toContainText('已安装 v1')

  await scope.selectOption({ label: '项目' })
  const projectGroup = main.locator('details').filter({ has: page.getByText(project, { exact: true }) })
  const otherGroup = main.locator('details').filter({ has: page.getByText(otherProject, { exact: true }) })
  await expect(card).toHaveCount(2)
  await expect(projectGroup.getByRole('article', { name })).toContainText('已安装 v2')
  await expect(otherGroup.getByRole('article', { name })).toContainText('已安装 v1')
  await projectGroup.locator('summary').click()
  await expect(projectGroup.getByRole('article', { name })).toBeHidden()
  await expect(otherGroup.getByRole('article', { name })).toBeVisible()
  await projectGroup.locator('summary').click()
  await expect(projectGroup.getByRole('article', { name })).toBeVisible()
  await expect(search).toHaveValue(id)

  await scope.selectOption({ label: '全部归属' })
  await expect(card).toHaveCount(3)
  await page.route('**/api/v1/projects', async route => {
    const response = await route.fetch()
    const body = await response.json()
    await route.fulfill({ response, json: { ...body, data: body.data.map((row: { id: string }) =>
      row.id === otherProjectId ? { ...row, role: 'member' } : row) } })
  })
  await card.filter({ hasText: otherProject }).getByRole('button', { name: '查看详情' }).click()
  const readOnlyDetail = page.getByRole('dialog', { name, exact: true })
  await expect(readOnlyDetail.getByRole('article', { name: '文件预览' })).toContainText('第一版评审步骤')
  await expect(readOnlyDetail.getByText('项目技能由项目所有者管理。')).toBeVisible()
  await expect(readOnlyDetail.getByRole('button', { name: '移除技能' })).toHaveCount(0)
  await readOnlyDetail.getByRole('button', { name: '关闭弹窗' }).click()
  await projectCard.getByRole('button', { name: '查看详情' }).click()
  const detail = page.getByRole('dialog', { name, exact: true })
  await expect(detail).toContainText(project)
  await expect(detail.getByRole('article', { name: '文件预览' })).toContainText('第二版评审步骤')
  const removal = page.waitForRequest(request => request.method() === 'DELETE' && new URL(request.url()).pathname === path + '/installation')
  await detail.getByRole('button', { name: '移除技能', exact: true }).click()
  expect(new URL((await removal).url()).searchParams.get('projectId')).toBe(projectId)
  expect((await removal).postDataJSON()).toEqual({ expectedSource: 'market', expectedCommit: commit })
  await expect(projectCard).toHaveCount(0)
  await expect(card).toHaveCount(2)
  await expect(card.filter({ hasText: otherProject })).toContainText('已安装 v1')
  await scope.selectOption({ label: '个人' })
  await expect(card).toContainText('已安装 v1')
  await card.getByRole('button', { name: '查看详情' }).click()
  await expect(detail.getByRole('article', { name: '文件预览' })).toContainText('第一版评审步骤')
  await page.unroute('**/api/v1/projects')
  await page.goto(projectUrl)
  await expect(active).toHaveCount(1)
  await expect(active).toContainText('个人 · v1')
  await active.click()
  await expect(detail).toContainText('移除个人安装会影响所有使用此个人版本的项目。')
  await page.goto('/plugins?view=my-skills&skill=' + id)
  await expect(header.getByRole('button', { name: '项目维度 · 1 个项目' })).toBeVisible()
  await header.getByRole('button', { name: '卸载技能' }).click()
  const uninstall = page.getByRole('dialog', { name: '卸载技能' })
  await expect(uninstall).toContainText('项目 · ' + otherProject + ' · v1')
  const projectRemoval = page.waitForRequest(req => req.method() === 'DELETE' && new URL(req.url()).pathname === path + '/installation')
  await uninstall.getByRole('button', { name: '确认卸载' }).click()
  expect(new URL((await projectRemoval).url()).searchParams.get('projectId')).toBe(otherProjectId)
  await expect(header.getByText('未安装', { exact: true })).toBeVisible()
})

test('切换项目遇到读取错误时保留市场分页，重试后恢复安装操作', async ({ page }) => {
  const ownerProject = { id: '10001', name: '研发协作', description: '自有项目', pinned: false, role: 'owner' }
  const memberProject = { ...ownerProject, id: '10002', name: '仅成员可读的项目', role: 'member' }
  const mine = {
    source: 'mine', version: 2, installedAt: '2026-01-01T00:00:00Z', commit: 'b'.repeat(40),
    skill: { id: 'second-skill', name: '我的同代号技能', authorName: '个人作者', summary: '同代号的个人作品' },
  }
  await page.route('**/api/v1/projects', route => route.fulfill({ json: { success: true, data: [ownerProject, memberProject] } }))
  let failProjectRead = true
  await page.route('**/api/v1/skills/installations?projectId=*', async route => {
    if (failProjectRead) {
      failProjectRead = false
      await route.fulfill({ status: 503, json: { success: false, error: { message: '暂时无法读取项目安装记录' } } })
    } else {
      await route.fulfill({ json: { success: true, data: { items: [{ ...mine, projectId: ownerProject.id }] } } })
    }
  })
  await page.route('**/api/v1/skills/second-skill/sources?**', route => route.fulfill({ json: {
    success: true, data: { commit: 'a'.repeat(40), directories: [], files: [
      { path: 'SKILL.md', content: Buffer.from('第二页技能源文件').toString('base64') },
    ] },
  } }))
  const cursors: (string | null)[] = []
  const splitCatalogRequests: string[] = []
  page.on('request', request => {
    const url = new URL(request.url())
    if (url.pathname === '/api/v1/skills/market' || (url.pathname === '/api/v1/market/items' && url.searchParams.get('kind') === 'skill')) {
      splitCatalogRequests.push(url.pathname)
    }
  })
  const repository = {
    sourceType: 'repository', item: {
      id: '9007199254740997', kind: 'skill', sourceCode: 'examples', sourceName: '示例仓库', title: '第一页仓库技能', skillCode: 'first-skill',
      summary: '安装到项目', category: '协作', tags: [], status: 'published', publishedAt: '2026-01-01T00:00:00Z',
      authorName: null, authorAvatarUrl: null, iconUrl: null, browseUrl: 'https://github.com/example/catalog',
      repoPath: '', repoPathType: 'directory', repoRefType: null, repoRef: null,
    },
  }
  const official = {
    sourceType: 'official', id: '9007199254740999', sourceCode: 'official', sourceName: '官方技能', item: {
      skill: { id: 'second-skill', name: '第二页技能', authorName: '市场作者', summary: '项目安装示例' }, installation: mine,
      publication: { commit: 'a'.repeat(40), version: 2, category: '协作', categoryId: 'collaboration',
        status: 'published', publishedAt: '2026-01-01T00:00:00Z' },
    },
  }
  await page.route('**/api/v1/market/skills?**', async route => {
    const cursor = new URL(route.request().url()).searchParams.get('cursor')
    cursors.push(cursor)
    await route.fulfill({ json: { success: true, data: {
      items: [cursor ? official : repository], categories: ['协作'], nextCursor: cursor ? null : 'second',
    } } })
  })
  await page.goto('/plugins')
  await page.getByRole('complementary', { name: '插件菜单' }).getByRole('button', { name: '技能市场', exact: true }).click()
  const main = page.getByRole('main')
  await expect(main.getByRole('article', { name: '第一页仓库技能' }).getByRole('link', { name: '查看仓库' }))
    .toHaveAttribute('href', repository.item.browseUrl)
  await main.getByRole('button', { name: '加载更多' }).click()
  const card = main.getByRole('article', { name: '第二页技能' })
  await expect(card).toContainText('second-skill')
  await expect(card).toContainText('官方技能')
  await expect(card).toContainText('市场作者')
  await expect(card.getByRole('button', { name: '安装', exact: true })).toBeEnabled()
  const initial = await card.elementHandle()
  await card.getByRole('button', { name: '查看详情' }).click()
  const detail = page.getByRole('dialog', { name: '第二页技能' })
  await expect(detail.getByLabel('安装位置').getByRole('option', { name: ownerProject.name })).toBeAttached()
  await expect(detail.getByLabel('安装位置').getByRole('option', { name: memberProject.name })).toHaveCount(0)
  await detail.getByLabel('安装位置').selectOption({ label: '研发协作' })
  const retry = detail.getByRole('button', { name: '重试', exact: true })
  await expect(retry).toBeVisible()
  await expect(detail.locator('.managed-market-footer .market-skill-install')).toBeDisabled()
  await retry.click()
  await expect(detail.getByRole('button', { name: '安装', exact: true })).toBeEnabled()
  await detail.getByRole('button', { name: '关闭弹窗' }).click()
  expect(await initial!.evaluate(node => node.isConnected)).toBe(true)
  await expect(main.getByRole('article').getByRole('heading')).toHaveText(['第一页仓库技能', '第二页技能'])
  expect(cursors).toEqual([null, 'second'])
  expect(splitCatalogRequests).toEqual([])
})
