import { randomUUID } from 'node:crypto'
import { expect, test } from './fixture'

test('插件与技能市场分别显示对应来源并打开仓库位置', async ({ page, request }) => {
  const suffix = randomUUID().slice(0, 8)
  const pluginSource = { sourceCode: 'plugins-' + suffix, name: '公开插件 ' + suffix, kind: 'plugin' }
  const skillSource = { sourceCode: 'skills-' + suffix, name: '供应质量 ' + suffix, kind: 'skill' }
  const category = '质量协作 ' + suffix
  const skill = '质量报告 ' + suffix
  const plugin = '工单助手 ' + suffix
  for (const source of [pluginSource, skillSource]) {
    const created = await request.post('/api/v1/market/admin/sources', {
      data: { ...source, enabled: true, gitProvider: 'gitlab', repoUrl: 'https://git.example.test/supply/catalog', defaultBranch: 'main' },
    })
    expect(created.ok()).toBe(true)
  }
  for (const item of [
    { kind: 'plugin', sourceCode: pluginSource.sourceCode, title: plugin, repoPath: 'plugins/tickets' },
    { kind: 'skill', sourceCode: skillSource.sourceCode, title: skill, repoPath: 'skills/report/SKILL.md', repoPathType: 'file', iconUrl: 'https://assets.example.test/quality.png' },
  ]) {
    const response = await request.post('/api/v1/market/admin/items', {
      data: { summary: '工作区质量工具', category, tags: ['验收'], status: 'published', ...item },
    })
    expect(response.ok()).toBe(true)
  }
  await page.route('https://assets.example.test/quality.png', route => route.fulfill({
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="24" height="24" fill="green"/></svg>',
  }))
  await page.goto('/plugins')
  const main = page.getByRole('main')
  const sidebar = page.getByRole('complementary', { name: '插件菜单' })
  const pluginMarket = sidebar.getByRole('button', { name: '插件市场', exact: true })
  const skillMarket = sidebar.getByRole('button', { name: '技能市场', exact: true })
  await expect(pluginMarket).toHaveAttribute('aria-current', 'page')
  await expect(main.getByRole('heading', { level: 1 })).toHaveText('插件市场')
  await expect(main.getByRole('searchbox', { name: '搜索插件' })).toBeVisible()
  const source = main.getByRole('combobox', { name: '来源', exact: true })
  await source.selectOption({ label: pluginSource.name })
  await expect(source.locator('option').filter({ hasText: skillSource.name })).toHaveCount(0)
  const pluginCard = main.getByRole('article', { name: plugin })
  await expect(pluginCard.getByRole('button', { name: '等待管理员同步' })).toBeDisabled()
  await expect(pluginCard.getByRole('link', { name: '查看仓库' }))
    .toHaveAttribute('href', 'https://git.example.test/supply/catalog/-/tree/main/plugins/tickets?ref_type=heads')
  await expect(main.getByRole('article', { name: skill })).toHaveCount(0)

  await skillMarket.click()
  await expect(skillMarket).toHaveAttribute('aria-current', 'page')
  await expect(pluginMarket).not.toHaveAttribute('aria-current', 'page')
  await expect(main.getByRole('heading', { level: 1 })).toHaveText('技能市场')
  await expect(main.getByRole('searchbox', { name: '搜索技能' })).toBeVisible()
  await source.selectOption({ label: skillSource.name })
  await expect(source.locator('option').filter({ hasText: pluginSource.name })).toHaveCount(0)
  await main.getByRole('combobox', { name: '分类', exact: true }).selectOption({ label: category })
  const skillCard = main.getByRole('article', { name: skill })
  await expect(skillCard.getByRole('button', { name: '等待管理员同步' })).toBeDisabled()
  await expect(skillCard).toContainText(skillSource.name)
  await expect(skillCard.getByText('report', { exact: true })).toBeVisible()
  await expect(skillCard.getByRole('link', { name: '查看仓库' }))
    .toHaveAttribute('href', 'https://git.example.test/supply/catalog/-/blob/main/skills/report/SKILL.md?ref_type=heads')
  await expect.poll(() => skillCard.locator('img').first().evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(24)
  await expect(skillCard.getByText('验收', { exact: true })).toBeVisible()
  await expect(main.getByRole('article', { name: plugin })).toHaveCount(0)
  const byCode = page.waitForResponse(response => {
    const url = new URL(response.url())
    return url.pathname === '/api/v1/market/skills' && url.searchParams.get('q') === 'report'
  })
  await main.getByRole('searchbox', { name: '搜索技能' }).fill('report')
  expect((await (await byCode).json()).data.items).toMatchObject([{ item: { title: skill, skillCode: 'report' } }])
  await expect(skillCard).toBeVisible()
  await main.getByRole('searchbox', { name: '搜索技能' }).fill('无匹配技能')
  await expect(skillCard).toHaveCount(0)
  await expect(main.getByText('没有符合条件的技能')).toBeVisible()

  await main.getByRole('button', { name: '管理市场', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: '来源配置', exact: true }).click()
  await expect(dialog.getByText(skillSource.name, { exact: true })).toBeVisible()
  await expect(dialog.getByText(pluginSource.name, { exact: true })).toHaveCount(0)
  await dialog.getByRole('button', { name: '市场卡片', exact: true }).click()
  await expect(dialog.getByRole('listitem').filter({ hasText: skill })).toContainText('report')
  await dialog.getByRole('button', { name: '新建卡片', exact: true }).click()
  const formSource = dialog.getByRole('combobox', { name: '来源', exact: true })
  await expect(dialog.locator('.form-select select[name="category"] option').filter({ hasText: '办公' })).toHaveCount(1)
  await expect(formSource.locator('option').filter({ hasText: skillSource.name })).toHaveCount(1)
  await expect(formSource.locator('option').filter({ hasText: pluginSource.name })).toHaveCount(0)
})

test('维护者可以配置来源、预览草稿、上架卡片和停用来源', async ({ page }) => {
  const suffix = randomUUID().slice(0, 8)
  const sourceCode = 'catalog-' + suffix
  const sourceName = '企业智能 ' + suffix
  const title = '发布检查器 ' + suffix
  await page.goto('/plugins')
  const main = page.getByRole('main')
  await main.getByRole('button', { name: '管理市场', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: '来源配置', exact: true }).click()
  await dialog.getByRole('button', { name: '添加仓库来源', exact: true }).click()
  await expect(dialog.getByLabel('所属市场')).toHaveValue('插件')
  await expect(dialog.getByLabel('在市场启用')).not.toBeChecked()
  await dialog.getByLabel('在市场启用').check()
  await dialog.getByLabel('来源编码').fill(sourceCode)
  await dialog.getByLabel('来源名称').fill(sourceName)
  await dialog.getByLabel('Git 平台').selectOption('github')
  await dialog.getByLabel('仓库地址').fill('https://github.com/example/catalog')
  await dialog.getByLabel('分支', { exact: true }).fill('main')
  await dialog.getByRole('button', { name: '保存来源', exact: true }).click()
  await expect(dialog.getByText(sourceName, { exact: true })).toBeVisible()

  await dialog.getByRole('button', { name: '市场卡片', exact: true }).click()
  await dialog.getByRole('button', { name: '新建卡片', exact: true }).click()
  await dialog.getByRole('combobox', { name: '来源', exact: true }).selectOption({ label: sourceName })
  await dialog.getByLabel('标题').fill(title)
  const category = dialog.getByRole('combobox', { name: '分类', exact: true })
  await category.selectOption({ index: 1 })
  const selected = await category.inputValue()
  expect(selected).not.toBe('')
  await dialog.getByLabel('简介').fill('检查发布之前的文件。')
  await dialog.getByRole('button', { name: '预览卡片', exact: true }).click()
  await expect(dialog.getByText(title, { exact: true })).toBeVisible()
  await expect(dialog.getByRole('article', { name: '卡片预览' })).toContainText(selected)
  await dialog.getByRole('button', { name: '返回编辑', exact: true }).click()
  await dialog.getByRole('button', { name: '保存卡片', exact: true }).click()
  const item = dialog.getByRole('listitem').filter({ hasText: title })
  await item.getByRole('button', { name: `上架 ${title}`, exact: true }).click()
  await expect(dialog.getByRole('status').filter({ hasText: '已上架卡片。' })).toBeVisible()
  await page.keyboard.press('Escape')
  const card = main.getByRole('article', { name: title })
  await expect(card).toBeVisible()
  await expect(card).toContainText(selected)

  await main.getByRole('button', { name: '管理市场', exact: true }).click()
  await dialog.getByRole('button', { name: '来源配置', exact: true }).click()
  const source = dialog.getByRole('listitem').filter({ hasText: sourceName })
  await source.getByRole('button', { name: `编辑 ${sourceName}`, exact: true }).click()
  await dialog.getByLabel('在市场启用').uncheck()
  await dialog.getByRole('button', { name: '保存来源', exact: true }).click()
  await expect(dialog.getByRole('status').filter({ hasText: '已保存来源。' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(card).toHaveCount(0)
})

test('官方技能 展示可安装的发布快照，并保留已安装的版本', async ({ page, request }) => {
  const suffix = randomUUID().slice(0, 8)
  const id = `market-review-${suffix}`
  const title = `评审助手 ${suffix}`
  const category = '审核'
  const endpoint = `/api/v1/skills/${id}`
  const created = await request.post('/api/v1/skills', { data: { id, name: title, summary: '整理评审意见。' } })
  await expect(created).toBeOK()
  const headers = { 'X-Skill-Id': (await created.json()).data.workId }
  const first = await request.put(`${endpoint}/sources`, { headers, data: {
    baseCommit: null,
    directories: ['references'],
    files: [
      { path: 'SKILL.md', content: Buffer.from(`---\nname: ${id}\ndescription: 整理评审意见\n---\n\n# 评审流程\n\n打开[示例](references/example.md)。`).toString('base64') },
      { path: 'references/example.md', content: Buffer.from('# 已发布的示例\n').toString('base64') },
    ],
  } })
  await expect(first).toBeOK()
  const { data: { commit, directories, files } } = await first.json()
  const authorInstall = await request.put(`${endpoint}/installation`, { headers, data: {
    source: 'mine', approval: { commit },
  } })
  await expect(authorInstall).toBeOK()
  const { data: { version } } = await authorInstall.json()
  await expect(await request.delete(`${endpoint}/installation`)).toBeOK()

  await page.goto('/plugins')
  const sidebar = page.getByRole('complementary', { name: '插件菜单' })
  await sidebar.getByRole('button', { name: '技能市场', exact: true }).click()
  const main = page.getByRole('main')
  await main.getByRole('combobox', { name: '来源', exact: true }).selectOption({ label: '官方技能' })
  await main.getByRole('searchbox', { name: '搜索技能' }).fill(id)
  await expect(main.getByText('没有符合条件的技能')).toBeVisible()

  const published = await request.put(`${endpoint}/publication`, { headers, data: { version, categoryId: 'review', requestId: randomUUID() } })
  await expect(published).toBeOK()
  const nextDraft = await request.put(`${endpoint}/sources`, { headers, data: {
    baseCommit: commit, directories,
    files: files.map((file: { path: string; content: string }) => file.path === 'references/example.md'
      ? { ...file, content: Buffer.from('# 草稿中的修改\n').toString('base64') } : file),
  } })
  await expect(nextDraft).toBeOK()

  await main.getByRole('searchbox', { name: '搜索技能' }).fill(title)
  await main.getByRole('combobox', { name: '分类', exact: true }).selectOption({ label: category })
  const card = main.getByRole('article', { name: title, exact: true })
  await card.getByRole('button', { name: '查看详情' }).click()
  const detail = page.getByRole('dialog', { name: title })
  await expect(detail.getByText('评审流程', { exact: true })).toBeVisible()
  await detail.getByRole('button', { name: '示例', exact: true }).click()
  await expect(detail.getByText('已发布的示例', { exact: true })).toBeVisible()
  await expect(detail.getByText('草稿中的修改', { exact: true })).toHaveCount(0)
  await expect(detail.getByRole('button', { name: '保存文件' })).toHaveCount(0)
  await detail.getByRole('button', { name: '安装', exact: true }).click()
  await expect(detail.getByRole('button', { name: `已安装 v${version}`, exact: true })).toBeDisabled()

  // Simulate another session switching to the author's copy while the original market dialog is open.
  const installation = endpoint + '/installation'
  const mine = { source: 'mine', version }
  const conflict = await request.put(installation, { headers, data: mine })
  expect(conflict.status()).toBe(409)
  const { error: { details: { skillReplacement: { replacementToken } } } } = await conflict.json()
  await expect(await request.put(installation, { headers, data: { ...mine, replacementToken } })).toBeOK()
  const removal = page.waitForResponse(response => response.request().method() === 'DELETE' && new URL(response.url()).pathname === installation)
  await detail.getByRole('button', { name: '卸载', exact: true }).click()
  expect((await removal).status()).toBe(409)
  await expect(detail.getByRole('alert')).toContainText('安装记录已变更')
  await detail.getByRole('button', { name: '安装', exact: true }).click()
  const restore = page.getByRole('dialog', { name: '覆盖安装技能' })
  await expect(restore).toContainText('我的技能')
  await restore.getByRole('button', { name: '确认覆盖安装' }).click()
  await expect(detail.getByRole('button', { name: `已安装 v${version}`, exact: true })).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(card.getByRole('button', { name: `已安装 v${version}`, exact: true })).toBeDisabled()

  const cardStyle = () => card.evaluate(element => {
    const style = getComputedStyle(element)
    const grid = getComputedStyle(element.parentElement!)
    return [style.padding, style.border, style.borderRadius, style.boxShadow, grid.gridTemplateColumns.split(' ').length, grid.gap]
  })
  const marketStyle = await cardStyle()
  for (const view of ['我的技能', '已安装技能']) {
    await sidebar.getByRole('button', { name: view, exact: true }).click()
    await expect(card.getByRole('heading', { name: title })).toBeVisible()
    expect(await cardStyle()).toEqual(marketStyle)
    await card.getByRole('button', { name: '查看详情', exact: true }).click()
    if (view === '我的技能') {
      await expect(main.getByRole('heading', { level: 1, name: title })).toBeVisible()
      await expect(main.getByText('草稿有修改', { exact: true })).toBeVisible()
      await main.getByRole('button', { name: '安装技能', exact: true }).click()
      const install = page.getByRole('dialog', { name: '安装技能', exact: true })
      await install.getByLabel('源文件版本').selectOption(String(version))
      await install.getByRole('button', { name: '确认安装' }).click()
      const replace = page.getByRole('dialog', { name: '覆盖安装技能' })
      await expect(replace).toContainText('官方技能市场')
      await expect(replace).toContainText('当前账号')
      await replace.getByRole('button', { name: '确认覆盖安装' }).click()
      await expect(main.getByText(`用户维度 · v${version}`, { exact: true })).toBeVisible()
      await page.goBack()
    } else {
      await expect(detail.getByRole('button', { name: '移除技能' })).toBeVisible()
      await page.keyboard.press('Escape')
    }
  }
  await sidebar.getByRole('button', { name: '技能市场', exact: true }).click()
  await main.getByRole('searchbox', { name: '搜索技能' }).fill(id)
  await card.getByRole('button', { name: '安装', exact: true }).click()
  const replace = page.getByRole('dialog', { name: '覆盖安装技能' })
  await expect(replace).toContainText('我的技能')
  await replace.getByRole('button', { name: '确认覆盖安装' }).click()
  await expect(card.getByRole('button', { name: `已安装 v${version}`, exact: true })).toBeDisabled()
  const unlisted = await request.delete(`${endpoint}/publication`, { headers, maxRetries: 1 })
  await expect(unlisted).toBeOK()
  await main.getByRole('searchbox', { name: '搜索技能' }).fill(title)
  await expect(card).toHaveCount(0)
  const installed = await request.get(`${endpoint}/sources?view=installed`)
  await expect(installed).toBeOK()
  const { data: current } = await installed.json()
  const installedExample = current.files.find((file: { path: string }) => file.path === 'references/example.md')
  expect(installedExample).toBeDefined()
  expect(Buffer.from(installedExample.content, 'base64').toString()).toContain('已发布的示例')
})

test('外部插件共用来源筛选和版本预览，只允许安装可执行的整包', async ({ page }) => {
  const source = { kind: 'plugin', name: '团队仓库', sourceType: 'repository', sourceCode: 'team', gitProvider: 'github',
    enabled: true, sortOrder: 1, pluginsRoot: 'plugins', repoUrl: 'https://github.com/example/plugins', defaultBranch: 'main' }
  const time = '2026-01-01T00:00:00Z'
  const cards = ['应用插件', '周报插件'].map((title, index) => ({ sourceType: 'repository', item: {
    id: String(index + 1), title, version: 2, syncManaged: true, kind: 'plugin', category: null, tags: [], status: 'published',
    publishedAt: time, pluginCode: index ? 'weekly' : 'app', skillCode: null, sourceCode: source.sourceCode, sourceName: source.name,
    authorName: null, summary: '预览整包', authorAvatarUrl: null, iconUrl: null, browseUrl: source.repoUrl,
    repoPath: index ? 'plugins/weekly' : 'plugins/app', repoPathType: 'directory', repoRefType: null, repoRef: null,
  } }))
  const success = (data: object) => ({ json: { success: true, data } })
  const file = (path: string, text: string) => ({ path, content: Buffer.from(text).toString('base64') })
  const manifest = (fields: object) => file('.codex-plugin/plugin.json', JSON.stringify({ version: '1.0.0', ...fields }))
  const files = [
    [manifest({ name: 'app', apps: './.app.json' }), file('.app.json', '{}')],
    [manifest({ name: 'weekly', skills: './skills/' }),
      file('skills/summary/SKILL.md', '---\nname: summary\ndescription: 周报摘要\n---\n# 汇总本周记录\n\n按日期整理记录。')],
  ]
  const commit = 'a'.repeat(40)
  const submissions: unknown[] = []
  let version = 2
  const installed = { itemId: '2', title: '周报插件', sourceCode: 'team', sourceName: source.name, summary: '预览整包',
    authorName: null, version: 2, latestVersion: 3, commit, installedAt: time }
  await page.route('**/api/v1/market/sources?kind=plugin', route => route.fulfill(success({ sources: [source], canManage: false })))
  await page.route('**/api/v1/market/plugins?**', route => route.fulfill(success({
    items: cards.map(card => ({ ...card, item: { ...card.item, version } })), categories: [], nextCursor: null,
  })))
  await page.route('**/api/v1/market/plugin-installations**', route => route.fulfill(success({
    items: submissions.length > 1 && !route.request().url().includes('scope=project') ? [installed] : [],
  })))
  for (const [index, entries] of files.entries()) {
    await page.route('**/api/v1/market/items/' + (index + 1) + '/sources?version=2',
      route => route.fulfill(success({ commit, directories: [], files: entries })))
  }
  await page.route('**/api/v1/market/items/*/installation', route => {
    submissions.push(route.request().postDataJSON())
    if (submissions.length === 1) return route.fulfill({ status: 409, json: {
      success: false, error: { requestId: 'test', code: 'MARKET_ITEM_CHANGED', message: '版本已变更' },
    } })
    return route.fulfill(success(installed))
  })
  await page.goto('/plugins')
  await page.getByRole('tab', { name: source.name }).click()
  await expect(page.getByRole('combobox', { name: '来源', exact: true })).toHaveValue('team')
  const dialog = page.getByRole('dialog', { name: '安装插件' })
  await page.getByRole('article', { name: '应用插件' }).getByRole('button', { name: '安装', exact: true }).click()
  await expect(dialog).toContainText('包含 0 个技能')
  await expect(dialog.getByRole('button', { name: '暂不可安装' })).toBeDisabled()
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  expect(submissions).toHaveLength(0)

  const weekly = page.getByRole('article', { name: '周报插件' })
  await weekly.getByRole('button', { name: '安装', exact: true }).click()
  await expect(dialog).toContainText('包含 1 个技能')
  await dialog.getByRole('list', { name: '内置技能' }).getByRole('button', { name: 'summary' }).click()
  await expect(dialog.getByText('汇总本周记录', { exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: '确认安装' }).click()
  await expect(dialog.getByRole('alert')).toContainText('请刷新后重新确认')
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  await weekly.getByRole('button', { name: '安装', exact: true }).click()
  await dialog.getByRole('button', { name: '确认安装' }).click()
  await expect(weekly.getByRole('button', { name: '可更新 · 选择位置' })).toBeVisible()
  expect(submissions).toEqual([{ expectedVersion: 2 }, { expectedVersion: 2 }])

  version = 3
  await page.route('**/api/v1/market/items/2/sources?version=3', route => route.fulfill(success({
    commit, directories: [], executable: false, compatibilityReason: 'SKILL_BODY_REQUIRED',
    files: [manifest({ name: 'weekly', skills: './skills/' }), file('skills/summary/SKILL.md', '---\nname: summary\ndescription: 周报摘要\n---\n# 只有标题')],
  })))
  await page.route('**/api/v1/market/items/2/installation/sources', route =>
    route.fulfill(success({ commit, directories: [], files: files[1] })))
  await page.reload()
  await weekly.getByRole('button', { name: '可更新 · 选择位置' }).click()
  await expect(dialog).toContainText('缺少正文')
  await expect(dialog.getByRole('button', { name: '暂不可安装' })).toBeDisabled()
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  await page.getByRole('complementary', { name: '插件菜单' }).getByRole('button', { name: '已安装插件', exact: true }).click()
  await weekly.getByRole('button', { name: '查看详情' }).click()
  const detail = page.getByRole('dialog', { name: '周报插件' })
  await expect(detail).toContainText('缺少正文')
  await expect(detail.getByRole('button', { name: '更新到 v3' })).toBeDisabled()
  await expect(detail).toContainText('已安装 v2')
})
