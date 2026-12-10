import { randomUUID } from 'node:crypto'
import { expect, test } from './fixture'

test('旧资料链接打开后使用数字地址并保留原有资料和链接', async ({ page, request }) => {
  const { data: sources } = await (await request.get('/api/v1/library/sources')).json() as { data: { kind: string; id: string }[] }
  const sourceId = sources.find(({ kind }) => kind === 'model')!.id
  const name = `旧空间 ${randomUUID().slice(0, 8)}`
  const headers = () => ({ 'Idempotency-Key': randomUUID() })
  const created = await request.post('/api/v1/library/spaces', { headers: headers(), data: { sourceId, name } })
  await expect(created).toBeOK()
  const { data: space } = await created.json() as { data: { id: string; overview: { revision: number } } }
  const itemName = `旧资料 ${randomUUID().slice(0, 8)}.md`
  const added = await request.post('/api/v1/library/files', { headers: headers(), data: {
    kind: 'upload', sourceId, spaceId: space.id, name: itemName, contentBase64: Buffer.from('可读取的旧内容').toString('base64'),
  } })
  await expect(added).toBeOK()
  const { data: item } = await added.json() as { data: { id: string; versionId: string } }
  for (const id of [sourceId, space.id, item.id, item.versionId]) expect(id).toMatch(/^[1-9]\d*$/)
  const old = { source: randomUUID(), space: randomUUID(), item: randomUUID() }
  for (const [resource, oldId, id] of [
    ['sources', old.source, sourceId], ['spaces', old.space, space.id], ['files', old.item, item.id],
  ]) await page.route(`**/api/v1/library/${resource}/${oldId}`, async (route) => {
    await route.fulfill({ response: await request.get(`/api/v1/library/${resource}/${id}`) })
  })
  const overview = await request.patch(`/api/v1/library/spaces/${space.id}/overview`, { data: {
    markdown: `[资料](/library/items/${old.item})`, revision: space.overview.revision,
  } })
  await expect(overview).toBeOK()

  await page.goto(`/library/sources/${old.source}?view=mine`)
  await expect(page).toHaveURL(`/library/sources/${sourceId}?view=mine`)
  await page.goto(`/library/spaces/${old.space}`)
  await expect(page).toHaveURL(`/library/spaces/${space.id}`)
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
  await page.getByRole('region', { name: '概览' }).getByRole('link', { name: itemName }).click()
  await expect(page.getByRole('dialog', { name: itemName })).toBeVisible()
  await page.goto(`/library/items/${old.item}`)
  await expect(page).toHaveURL(`/library/items/${item.id}`)
  await expect(page.getByRole('dialog', { name: itemName })).toBeVisible()
})

test('模型存储空间支持按类型浏览、搜索、切换视图和创建', async ({ page, request }) => {
  const suffix = randomUUID().slice(0, 8)
  const markdown = `报告 ${suffix}.md`
  const text = `备注 ${suffix}.txt`
  const spreadsheet = `统计 ${suffix}.csv`
  const sources = await request.get('/api/v1/library/sources')
  expect(sources.ok()).toBe(true)
  const { data } = await sources.json() as { data: { kind: string; id: string }[] }
  const source = data.find(({ kind }) => kind === 'model')!
  for (const name of [markdown, text, spreadsheet]) {
    const response = await request.post('/api/v1/library/files', {
      headers: { 'Idempotency-Key': randomUUID() },
      data: { kind: 'upload', sourceId: source.id, name, contentBase64: Buffer.from('巡检资料').toString('base64') },
    })
    expect(response.status()).toBe(201)
  }

  await page.goto('/')
  await page.getByRole('navigation', { name: '一级菜单' }).getByRole('button', { name: '资料空间', exact: true }).click()
  const sidebar = page.getByRole('complementary', { name: '资料空间菜单' })
  await sidebar.getByRole('link', { name: '模型存储空间', exact: true }).click()
  const main = page.getByRole('main')
  await expect(main.getByRole('heading', { name: '模型存储空间', exact: true })).toBeVisible()
  const categories = main.getByRole('group', { name: '资料类型' })
  await expect(categories.getByRole('button')).toHaveText(['推荐', '页面', '幻灯片', '电子表格', '图像'])
  await expect(main.getByRole('button', { name: '列表视图', pressed: true })).toBeVisible()
  const search = main.getByRole('searchbox', { name: '搜索资料' })
  await search.fill(suffix)
  await expect(main.getByRole('button', { name: spreadsheet, exact: true })).toBeVisible()
  await categories.getByRole('button', { name: '页面', exact: true }).click()
  await expect(main.getByRole('button', { name: markdown, exact: true })).toBeVisible()
  await expect(main.getByRole('button', { name: text, exact: true })).toBeVisible()
  await expect(main.getByRole('button', { name: spreadsheet, exact: true })).toBeHidden()
  await main.getByRole('button', { name: '卡片视图' }).click()
  await expect(main.getByRole('button', { name: '卡片视图', pressed: true })).toBeVisible()
  await main.getByRole('button', { name: markdown, exact: true }).click()
  await expect(page.getByRole('dialog', { name: markdown, exact: true })).toBeVisible()
  await page.keyboard.press('Escape')

  const create = main.getByRole('button', { name: '创建', exact: true })
  await create.click()
  await main.getByRole('button', { name: '上传文件', exact: true }).click()
  const upload = page.getByRole('dialog', { name: '添加资料', exact: true })
  await expect(upload.getByLabel('选择文件')).toBeVisible()
  await upload.getByRole('button', { name: '取消', exact: true }).click()
  await create.click()
  await main.getByRole('button', { name: '创建资料空间', exact: true }).click()
  const space = page.getByRole('dialog', { name: '创建资料空间', exact: true })
  const spaceName = `归档 ${suffix}`
  await space.getByRole('textbox', { name: '资料空间名称' }).fill(spaceName)
  await space.getByRole('button', { name: '创建', exact: true }).click()
  await expect(main.getByRole('heading', { name: spaceName, exact: true })).toBeVisible()
  await expect(sidebar.getByRole('link', { name: spaceName, exact: true })).toBeVisible()
})

test('模型存储空间的空分类可添加对应资料，搜索无结果有独立提示', async ({ page, request }) => {
  const sources = await request.get('/api/v1/library/sources')
  expect(sources.ok()).toBe(true)
  const { data } = await sources.json() as { data: { kind: string; id: string }[] }
  const model = data.find(({ kind }) => kind === 'model')!
  const catalog = (url: URL) => url.pathname === '/api/v1/library/files' && url.searchParams.get('sourceId') === model.id
  await page.route(catalog, (route) => {
    const params = new URL(route.request().url()).searchParams
    const nextCursor = params.get('type') === 'slides' && !params.has('cursor') ? 'next-page' : null
    return route.fulfill({ json: { success: true, data: { items: [], nextCursor } } })
  })
  await page.goto(`/library/sources/${model.id}`)

  const main = page.getByRole('main')
  const categories = main.getByRole('group', { name: '资料类型' })
  const results = main.getByRole('region', { name: '资料列表' })
  await expect(results.getByText('暂无资料', { exact: true })).toBeVisible()
  await results.getByRole('button', { name: '上传文件', exact: true }).click()
  const add = page.getByRole('dialog', { name: '添加资料', exact: true })
  await expect(add.getByLabel('选择文件')).toBeVisible()
  await add.getByRole('button', { name: '取消', exact: true }).click()

  for (const [category, itemName, formats] of [
    ['幻灯片', '幻灯片', '.pptx'],
    ['图像', '图像', '.png,.jpg,.jpeg,.webp'],
    ['电子表格', '工作表', '.csv,.xlsx'],
  ] as const) {
    await categories.getByRole('button', { name: category, exact: true }).click()
    const emptyTitle = results.getByText(`暂无${itemName}`, { exact: true })
    if (category === '幻灯片') {
      const more = results.getByRole('button', { name: '加载更多', exact: true })
      await expect(more).toBeVisible()
      await expect(emptyTitle).toBeHidden()
      await more.click()
    }
    await expect(emptyTitle).toBeVisible()
    await results.getByRole('button', { name: `添加${itemName}`, exact: true }).click()
    await expect(add.getByLabel('选择文件')).toHaveAttribute('accept', formats)
    await add.getByRole('button', { name: '取消', exact: true }).click()
  }

  const search = main.getByRole('searchbox', { name: '搜索资料' })
  await search.fill('查询不存在的工作表')
  await expect(results.getByText('未找到匹配的资料', { exact: true })).toBeVisible()
  await expect(results.getByRole('button', { name: '添加工作表', exact: true })).toBeHidden()
  await search.clear()
  await expect(results.getByText('暂无工作表', { exact: true })).toBeVisible()

  await categories.getByRole('button', { name: '图像', exact: true }).click()
  await results.getByRole('button', { name: '添加图像', exact: true }).click()
  await page.unroute(catalog)
  const fileInput = add.getByLabel('选择文件')
  await fileInput.setInputFiles({ name: '不匹配.md', mimeType: 'text/markdown', buffer: Buffer.from('# 文档') })
  await add.getByRole('button', { name: '添加资料', exact: true }).click()
  await expect(add.getByRole('alert')).toHaveText('请选择当前分类支持的文件格式')
  const image = `巡检图像 ${randomUUID().slice(0, 8)}.png`
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=', 'base64')
  await fileInput.setInputFiles({ name: image, mimeType: 'image/png', buffer: png })
  await add.getByRole('button', { name: '添加资料', exact: true }).click()
  await expect(results.getByRole('button', { name: image, exact: true })).toBeVisible()
  await results.getByRole('button', { name: image, exact: true }).click()
  await expect(page.getByRole('dialog', { name: image, exact: true }).getByRole('button', { name: '下载' })).toBeVisible()
})

test('模型存储空间从页面空态及创建菜单在线新建 Markdown', async ({ page, request }) => {
  const sources = await request.get('/api/v1/library/sources')
  expect(sources.ok()).toBe(true)
  const { data } = await sources.json() as { data: { kind: string; id: string }[] }
  const model = data.find(({ kind }) => kind === 'model')!
  const catalog = (url: URL) => url.pathname === '/api/v1/library/files' && url.searchParams.get('sourceId') === model.id
  await page.route(catalog, (route) => route.fulfill({ json: { success: true, data: { items: [], nextCursor: null } } }))
  await page.goto(`/library/sources/${model.id}`)

  const main = page.getByRole('main')
  const categories = main.getByRole('group', { name: '资料类型' })
  const pages = categories.getByRole('button', { name: '页面', exact: true })
  const results = main.getByRole('region', { name: '资料列表' })
  await pages.click()
  await results.getByRole('button', { name: '添加页面', exact: true }).click()
  const editor = page.getByRole('dialog', { name: '添加页面', exact: true })
  const save = editor.getByRole('button', { name: '保存', exact: true })
  await expect(save).toBeDisabled()
  await expect(editor.locator('input[type="file"]')).toHaveCount(0)
  const title = `在线巡检 ${randomUUID().slice(0, 8)}`
  const markdown = '# 巡检纪要\n\n- **已复核**\n  - 复核记录\n'
  const body = editor.getByRole('textbox', { name: 'Markdown 正文' })
  await editor.getByRole('textbox', { name: '文件名' }).fill(title)
  await body.fill(markdown)
  await page.unroute(catalog)
  const saveRequests: string[] = []
  const saveRoute = '**/api/v1/library/files'
  await page.route(saveRoute, async (route) => {
    const key = route.request().headers()['idempotency-key'] ?? ''
    saveRequests.push(key)
    const response = await route.fetch()
    if (saveRequests.length === 1) {
      await route.fulfill({ status: 503, json: { success: false, error: { code: 'REQUEST_FAILED', message: '暂时无法确认保存' } } })
    } else await route.fulfill({ response })
  })
  await save.click()
  await expect(editor.getByRole('alert')).toBeVisible()
  await expect(body).toHaveValue(markdown)
  await save.click()
  const created = results.getByRole('button', { name: title + '.md', exact: true })
  await expect(created).toBeVisible()
  expect(saveRequests[0]).toBeTruthy()
  expect(saveRequests).toEqual([saveRequests[0], saveRequests[0]])
  await page.unroute(saveRoute)
  await page.reload()
  await pages.click()
  await expect(created).toHaveCount(1)
  await created.click()
  const detail = page.getByRole('dialog', { name: title + '.md', exact: true })
  await detail.getByRole('button', { name: '预览原文' }).click()
  const content = detail.locator('pre')
  await expect(content).toHaveText(markdown)
  expect(await content.textContent()).toBe(markdown)
  await page.keyboard.press('Escape')

  await categories.getByRole('button', { name: '推荐', exact: true }).click()
  await main.getByRole('button', { name: '创建', exact: true }).click()
  await main.getByRole('button', { name: '添加页面', exact: true }).click()
  await editor.getByRole('textbox', { name: '文件名' }).fill(`  ${title} 补充.MD  `)
  await body.fill('补充记录')
  await save.click()
  await expect(pages).toHaveAttribute('aria-pressed', 'true')
  await expect(results.getByRole('button', { name: title + ' 补充.md', exact: true })).toBeVisible()
})

test('创建资料空间、保存 Markdown、添加资料并从同一空间发起聊天', async ({ page }) => {
  const spaceName = `巡检复核 ${randomUUID().slice(0, 8)}`
  const report = '巡检简报.md'
  const markdown = '**空间用途**：集中查看本周的测试巡检纪要。'
  const question = '请根据刚附上的资料概括巡检结果'
  await page.goto('/')
  const rail = page.getByRole('navigation', { name: '一级菜单' })
  await rail.getByRole('button', { name: '资料空间', exact: true }).click()
  const sidebar = page.getByRole('complementary', { name: '资料空间菜单' })
  await expect(page.getByRole('heading', { name: '全部资料', exact: true })).toBeVisible()
  await sidebar.getByRole('button', { name: '在模型存储空间创建资料空间', exact: true }).click()
  const create = page.getByRole('dialog', { name: '创建资料空间', exact: true })
  await expect(create.getByRole('button', { name: '创建', exact: true })).toBeDisabled()
  await create.getByRole('textbox', { name: '资料空间名称' }).fill(spaceName)
  await create.getByRole('button', { name: '创建', exact: true }).click()
  await expect(page).toHaveURL(/\/library\/spaces\/[\w-]+$/)
  await expect(page.getByRole('heading', { name: spaceName, exact: true })).toBeVisible()
  const spaceUrl = page.url()
  const overview = page.getByRole('region', { name: '概览', exact: true })

  await page.getByRole('button', { name: '添加资料', exact: true }).click()
  const upload = page.getByRole('dialog', { name: '添加资料', exact: true })
  await expect(upload.getByRole('combobox', { name: '资料空间', exact: true }).locator('option:checked')).toHaveText(spaceName)
  await upload.getByLabel('选择文件').setInputFiles({ name: report, mimeType: 'text/markdown', buffer: Buffer.from('已完成例行设备检查。') })
  await upload.getByRole('button', { name: '添加资料', exact: true }).click()
  await expect(page.getByRole('button', { name: report, exact: true })).toBeVisible()

  await overview.getByRole('button', { name: '填写概览' }).click()
  await overview.getByRole('textbox', { name: '概览 Markdown 源码' }).fill(markdown)
  await overview.getByRole('combobox', { name: '插入资料链接' }).selectOption({ label: report })
  await overview.getByRole('button', { name: '预览', exact: true }).click()
  await expect(overview.getByRole('link', { name: report })).toBeVisible()
  await overview.getByRole('button', { name: '保存概览' }).click()
  await expect(overview.locator('strong')).toHaveText('空间用途')
  await page.reload()
  await expect(overview.getByRole('link', { name: report })).toBeVisible()
  await overview.getByRole('link', { name: report }).click()
  const file = page.getByRole('dialog', { name: report, exact: true })
  await file.getByRole('button', { name: '预览原文' }).click()
  await expect(file.getByText('已完成例行设备检查。')).toBeVisible()
  await file.getByRole('button', { name: '在聊天中使用' }).click()

  const draft = page.getByRole('textbox', { name: '输入消息' })
  await draft.fill(question)
  await page.getByRole('button', { name: '最小化聊天', exact: true }).click()
  await expect(draft).toBeHidden()
  await page.getByRole('button', { name: '恢复聊天', exact: true }).click()
  await expect(draft).toHaveValue(question)
  await expect(page.getByRole('button', { name: `移除 ${report}` })).toBeVisible()
  await page.getByRole('button', { name: '发送', exact: true }).click()
  await expect(page).toHaveURL(/\/c\/[\w-]+$/)
  const reply = page.getByRole('article', { name: 'Codex 回复' }).last()
  await expect(reply).toContainText('这是本地模拟回复')
  await reply.getByRole('button', { name: '保存回复到模型存储空间' }).click()
  await expect(page.getByRole('status').filter({ hasText: '已将回复保存到模型存储空间' })).toBeVisible()
  await page.getByRole('button', { name: '最小化聊天', exact: true }).click()
  await expect(page).toHaveURL(spaceUrl)
  await page.getByRole('button', { name: '恢复聊天', exact: true }).click()
  await expect(page.getByRole('article', { name: '你的消息' }).last()).toContainText(question)
})
