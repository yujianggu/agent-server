import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { resolve } from 'node:path'
import { expect, test, type Page } from './fixture'

async function withManagedAdmin(page: Page, run: (fixture: {
  origin: string; member: string; login: (email: string, target?: Page) => Promise<void>
}) => Promise<void>) {
  // The shared preview server uses development identity. Use an isolated managed session for this flow.
  const { openDatabase } = await import('../../apps/agent-server/dist/adapters/persistence/database.js')
  const { createDatabaseAccounts } = await import('../../apps/agent-server/dist/adapters/persistence/auth-accounts.js')
  const { createDatabaseSessionAuth } = await import('../../apps/agent-server/dist/adapters/persistence/auth-sessions.js')
  const { Store } = await import('../../apps/agent-server/dist/adapters/persistence/index.js')
  const { MockProvider } = await import('../../apps/agent-server/dist/adapters/providers/index.js')
  const { createManagedAuth } = await import('../../apps/agent-server/dist/transport/http/auth.js')
  const { createDictionaryApi } = await import('../../apps/agent-server/dist/transport/http/dictionaries.js')
  const { createWorkDirectoryApi } = await import('../../apps/agent-server/dist/transport/http/work-directories.js')
  const { createAgentServer } = await import('../../apps/agent-server/dist/server.js')
  const reservation = createServer()
  reservation.listen(0, '127.0.0.1')
  await once(reservation, 'listening')
  const address = reservation.address()
  if (!address || typeof address === 'string') throw new Error('Could not allocate a managed test port')
  await new Promise<void>(done => reservation.close(() => done()))
  const origin = 'http://127.0.0.1:' + address.port
  const database = await openDatabase({})
  const accounts = createDatabaseAccounts(database)
  const store = new Store(database)
  const app = createAgentServer({
    store, provider: new MockProvider(),
    webRoot: process.env.AGENT_E2E_DIR ? resolve(process.env.AGENT_E2E_DIR, 'web') : resolve('apps/web/dist'),
    dictionaries: createDictionaryApi(database),
    workDirectories: createWorkDirectoryApi(database),
    managedAuth: createManagedAuth({ accounts, sessions: createDatabaseSessionAuth(database), publicOrigin: origin, allowLoopbackHttp: true }),
  })
  try {
    const workspaceId = randomUUID()
    const administrator = 'platform-admin@example.test'
    const member = 'dictionary-e2e@example.test'
    const password = randomUUID()
    await store.ensureLocalActor({ workspaceId, userId: randomUUID() })
    for (const email of [administrator, member]) {
      const invite = await accounts.createInvite({ email, workspaceId })
      const account = await accounts.acceptInvite(invite!.token, password)
      expect(account).toBeTruthy()
      if (email === administrator) expect(await accounts.setPlatformRole(account!.userId, 'admin')).toBe(true)
    }
    await app.start(address.port)

    async function login(email: string, target = page) {
      const login = await target.request.post(origin + '/api/v1/auth/login', {
        headers: { Origin: origin }, data: { email, password },
      })
      expect(login.status()).toBe(200)
    }
    await login(administrator)
    await run({ origin, member, login })
  } finally {
    await app.close()
  }
}

test('管理员维护数据字典、工作目录和市场卡片，普通成员直接访问时被拒绝', async ({ page }) =>
  withManagedAdmin(page, async ({ origin, member, login }) => {
    await page.goto(origin + '/admin/dictionaries')
    const nav = page.getByRole('navigation', { name: '后台管理导航' })
    const skills = nav.getByRole('region', { name: '技能管理' })
    const settings = nav.getByRole('region', { name: '系统配置' })
    await expect(skills.getByRole('link')).toHaveText(['市场卡片', '来源配置'])
    await expect(settings.getByRole('link', { name: '数据字典' })).toHaveAttribute('aria-current', 'page')
    const main = page.getByRole('main')
    await main.getByRole('button', { name: '新增字典类型' }).click()
    const type = page.getByRole('dialog', { name: '新增字典类型' })
    await type.getByLabel('字典编码').fill('SKILL_SETTINGS')
    await type.getByLabel('字典名称').fill('技能设置')
    await type.getByRole('radio', { name: '两层结构', exact: true }).check()
    await type.getByRole('button', { name: '创建字典' }).click()
    await expect(main.getByRole('heading', { name: '技能设置' })).toBeVisible()
    const collapse = page.getByRole('button', { name: '收起二级菜单', exact: true })
    const expand = page.getByRole('button', { name: '展开二级菜单', exact: true })
    const topOffset = () => main.evaluate(node => {
      return node.querySelector('[aria-label="字典类型"]')!.getBoundingClientRect().top - node.getBoundingClientRect().top
    })
    const before = await topOffset()
    await collapse.click()
    await expect(expand).toBeFocused()
    expect(await topOffset()).toBe(before)
    await expand.click()
    await expect(collapse).toBeFocused()

    async function addValue(title: string, code: string, name: string, json = '') {
      const dialog = page.getByRole('dialog', { name: title })
      await dialog.getByLabel('字典值编码').fill(code)
      await dialog.getByLabel('字典值名称').fill(name)
      if (json) await dialog.getByLabel('配置值（JSON，可选）').fill(json)
      await dialog.getByRole('button', { name: '保存', exact: true }).click()
      await expect(dialog).toBeHidden()
    }
    await main.getByRole('button', { name: '新增一级分类' }).click()
    await addValue('新增一级分类', 'display', '显示设置')
    const row = main.getByRole('row').filter({ hasText: '显示设置' })
    await row.getByRole('button', { name: '新增子项' }).click()
    await addValue('新增子项', 'page_size', '分页大小', '24')
    await row.getByRole('button', { name: '收起 显示设置' }).click()
    await expect(main.getByText('分页大小', { exact: true })).toBeHidden()
    await row.getByRole('button', { name: '展开 显示设置' }).click()
    await page.reload()
    await expect(main.getByRole('row').filter({ hasText: '分页大小' }).getByRole('cell', { name: '24', exact: true })).toBeVisible()

    await main.getByRole('button', { name: '新增字典类型' }).click()
    await type.getByLabel('字典编码').fill('OTHER_SETTINGS')
    await type.getByLabel('字典名称').fill('其他设置')
    await type.getByRole('button', { name: '创建字典' }).click()
    await expect(main.getByRole('heading', { name: '其他设置' })).toBeVisible()
    const types = main.getByRole('group', { name: '字典类型列表' })
    await types.getByRole('button', { name: '技能设置' }).click()
    const deleteButton = main.getByRole('button', { name: '删除字典', exact: true })
    const deleteType = page.getByRole('dialog', { name: '删除字典类型' })
    await deleteButton.click()
    await expect(deleteType).toContainText('SKILL_SETTINGS')
    await expect(deleteType).toContainText('2 个字典值')
    const cancelDelete = deleteType.getByRole('button', { name: '取消', exact: true })
    await expect(cancelDelete).toBeFocused()
    await cancelDelete.click()
    await expect(deleteButton).toBeFocused()
    await expect(main.getByRole('heading', { name: '技能设置' })).toBeVisible()
    await deleteButton.click()
    const session = await page.request.get(origin + '/api/v1/auth/session')
    const { data: { context } } = await session.json() as { data: { context: string } }
    const concurrentChange = await page.request.post(origin + '/api/v1/admin/dictionaries/SKILL_SETTINGS/values', {
      headers: { Origin: origin, 'X-Agent-Session-Context': context },
      data: { code: 'concurrent', name: '并发新增' },
    })
    await expect(concurrentChange).toBeOK()
    await deleteType.getByRole('button', { name: '确认删除', exact: true }).click()
    await expect(deleteType.getByRole('alert')).toHaveText('字典已有变更，请关闭弹窗后重新确认。')
    await cancelDelete.click()
    await deleteButton.click()
    await expect(deleteType).toContainText('3 个字典值')
    await deleteType.getByRole('button', { name: '确认删除', exact: true }).click()
    await expect(types.getByRole('button', { name: '技能设置' })).toHaveCount(0)
    await expect(main.getByRole('searchbox', { name: '搜索字典类型' })).toBeFocused()
    await expect(main.getByRole('heading', { name: '其他设置' })).toBeVisible()
    await deleteButton.click()
    await deleteType.getByRole('button', { name: '确认删除', exact: true }).click()
    await expect(types.getByRole('button', { name: '其他设置' })).toHaveCount(0)
    await expect(types.getByRole('button').filter({ hasText: 'sys_server_dir_type' })).toBeVisible()
    await page.reload()
    await expect(types.getByRole('button').filter({ hasText: 'sys_server_dir_type' })).toBeVisible()

    await test.step('按字典类型新增、编辑、筛选及删除独立工作目录记录', async () => {
      const headers = { Origin: origin, 'X-Agent-Session-Context': context }
      const dictionaryValues = origin + '/api/v1/admin/dictionaries/sys_server_dir_type/values'
      const records = origin + '/api/v1/admin/work-directories'
      const customType = 'session_archive'
      await expect(await page.request.post(dictionaryValues, {
        headers, data: { code: customType, name: '会话存档' },
      })).toBeOK()
      await expect(await page.request.post(dictionaryValues, {
        headers, data: { code: 'old_archive', name: '停用类型', enabled: false },
      })).toBeOK()

      await settings.getByRole('link', { name: '工作目录' }).click()
      await expect(page).toHaveURL(origin + '/admin/work-directories')
      const breadcrumb = main.getByRole('navigation', { name: '面包屑' })
      await expect(breadcrumb.getByRole('link', { name: '后台管理' })).toBeVisible()
      await breadcrumb.getByRole('link', { name: '系统配置', exact: true }).click()
      await expect(page).toHaveURL(origin + '/admin/settings/overview')
      await page.reload()
      await main.getByRole('navigation', { name: '管理入口' }).getByRole('link', { name: '工作目录' }).click()
      await expect(breadcrumb.getByRole('heading', { name: '工作目录' })).toHaveAttribute('aria-current', 'page')

      const table = main.getByRole('table', { name: '工作目录' })
      const pages = main.getByRole('navigation', { name: '工作目录分页' })
      await expect(pages.getByText('共 0 条')).toBeVisible()
      await expect(table.getByText('暂无工作目录记录')).toBeVisible()
      const add = main.getByRole('button', { name: '新增', exact: true })
      const create = page.getByRole('dialog', { name: '新增工作目录' })
      const edit = page.getByRole('dialog', { name: '编辑工作目录' })
      const remove = page.getByRole('dialog', { name: '删除工作目录' })
      const choice = create.getByRole('combobox', { name: '目录类型', exact: true })
      const rowFor = (path: string) => table.getByRole('row').filter({ has: page.getByRole('cell', { name: path, exact: true }) })
      const firstPath = 'archives/first'
      const otherPath = 'archives/second'

      for (const path of [firstPath, otherPath]) {
        await add.click()
        await expect(choice).toBeVisible()
        const options = await choice.locator('option').evaluateAll(nodes =>
          nodes.map(node => (node as HTMLOptionElement).value).filter(Boolean).sort())
        expect(options).toEqual(['plugin_repo_dir', 'project-root-dir', customType, 'skill_repo_dir'].sort())
        await choice.selectOption(customType)
        await create.getByLabel('目录路径', { exact: true }).fill(path)
        await create.getByRole('button', { name: '保存', exact: true }).click()
        await expect(rowFor(path)).toContainText('会话存档')
      }
      await expect(pages.getByText('共 2 条')).toBeVisible()
      await page.reload()
      const changedPath = 'content/moved'
      await rowFor(firstPath).getByRole('button', { name: '编辑' }).click()
      await expect(edit.getByLabel('目录类型')).toHaveValue(customType)
      await expect(edit.getByLabel('目录路径')).toHaveValue(firstPath)
      await edit.getByLabel('目录类型').selectOption('skill_repo_dir')
      await edit.getByLabel('目录路径').fill(changedPath)
      await edit.getByRole('button', { name: '保存' }).click()
      await expect(rowFor(changedPath)).toContainText('skill_repo_dir')
      await expect(rowFor(otherPath)).toContainText('会话存档')
      await expect(rowFor(firstPath)).toHaveCount(0)

      const viewport = page.viewportSize()!
      await page.setViewportSize({ width: 375, height: 800 })
      for (const name of ['编辑', '删除']) {
        const visible = await rowFor(changedPath).getByRole('button', { name, exact: true }).evaluate(button => {
          const scroller = button.closest('[role="region"]')!
          const bounds = scroller.getBoundingClientRect()
          const control = button.getBoundingClientRect()
          return scroller.scrollLeft === 0 && control.left >= bounds.left && control.right <= Math.min(bounds.right, window.innerWidth)
        })
        expect(visible).toBe(true)
      }
      await page.setViewportSize(viewport)

      await settings.getByRole('link', { name: '数据字典' }).click()
      await types.getByRole('button').filter({ hasText: 'sys_server_dir_type' }).click()
      const archiveValue = main.getByRole('row').filter({ hasText: customType })
      await archiveValue.getByRole('button', { name: '删除' }).click()
      const confirmDelete = page.getByRole('dialog', { name: '删除字典值' })
      await confirmDelete.getByRole('button', { name: '确认删除' }).click()
      await expect(confirmDelete.getByRole('alert')).toContainText('工作目录')
      await confirmDelete.getByRole('button', { name: '取消' }).click()
      await settings.getByRole('link', { name: '工作目录' }).click()

      await rowFor(otherPath).getByRole('button', { name: '删除' }).click()
      await remove.getByRole('button', { name: '取消' }).click()
      await expect(rowFor(otherPath)).toBeVisible()
      await rowFor(otherPath).getByRole('button', { name: '删除' }).click()
      await remove.getByRole('button', { name: '确认删除' }).click()
      await expect(rowFor(otherPath)).toHaveCount(0)
      await expect(rowFor(changedPath)).toBeVisible()
      await expect(pages.getByText('共 1 条')).toBeVisible()
      await expect(await page.request.delete(dictionaryValues + '/' + customType, { headers })).toBeOK()

      for (let i = 1; i <= 11; i++) {
        await expect(await page.request.post(records, {
          headers, data: { dirTypeCode: 'plugin_repo_dir', directoryPath: 'plugins/example-' + i },
        })).toBeOK()
      }
      await page.reload()
      await expect(pages.getByText('共 12 条')).toBeVisible()
      await pages.getByRole('combobox', { name: '每页条数' }).selectOption('10')
      await expect(table.locator('tbody tr')).toHaveCount(10)
      await pages.getByRole('button', { name: '下一页' }).click()
      await expect(table.locator('tbody tr')).toHaveCount(2)
      const filters = main.getByRole('search', { name: '工作目录搜索' })
      const keyword = filters.getByRole('searchbox', { name: '关键词' })
      const filterType = filters.getByRole('combobox', { name: '目录类型' })
      await keyword.fill('CONTENT/MOVED')
      await filterType.selectOption('plugin_repo_dir')
      await filters.getByRole('button', { name: '查询', exact: true }).click()
      await expect(table.getByText('暂无符合条件的工作目录')).toBeVisible()
      await filterType.selectOption('skill_repo_dir')
      await filters.getByRole('button', { name: '查询', exact: true }).click()
      await expect(pages.getByRole('button', { name: '第 1 页' })).toHaveAttribute('aria-current', 'page')
      await expect(pages.getByText('共 1 条')).toBeVisible()
      await expect(rowFor(changedPath)).toBeVisible()
      await filters.getByRole('button', { name: '重置', exact: true }).click()
      await expect(keyword).toHaveValue('')
      await expect(pages.getByText('共 12 条')).toBeVisible()
      await pages.getByRole('combobox', { name: '每页条数' }).selectOption('20')
      await expect(table.locator('tbody tr')).toHaveCount(12)
    })

    await test.step('新增、筛选和维护仓库来源', async () => {
      await skills.getByRole('link', { name: '来源配置' }).click()
      const breadcrumb = main.getByRole('navigation', { name: '面包屑' })
      await expect(breadcrumb.getByRole('heading', { name: '来源配置' })).toHaveAttribute('aria-current', 'page')
      const table = main.getByRole('table', { name: '来源配置' })
      const official = table.getByRole('row').filter({ hasText: '官方技能' })
      await expect(official.getByText('只读', { exact: true })).toBeVisible()
      await expect(official.getByRole('button')).toHaveCount(0)

      await main.getByRole('button', { name: '添加仓库来源' }).click()
      const editor = page.getByRole('dialog', { name: '添加仓库来源' })
      await expect(editor.getByLabel('所属市场')).toHaveValue('技能')
      await editor.getByLabel('来源编码').fill('test-catalog')
      await editor.getByLabel('来源名称').fill('测试仓库')
      await editor.getByLabel('仓库地址').fill('https://github.com/example/catalog')
      await editor.getByRole('button', { name: '保存来源' }).click()
      const source = table.getByRole('row').filter({ hasText: '测试仓库' })
      await expect(source).toContainText('test-catalog')
      const pages = main.getByRole('navigation', { name: '来源配置分页' })
      await expect(pages.getByText('共 2 条')).toBeVisible()

      const filters = main.getByRole('search', { name: '来源配置查询' })
      await filters.getByRole('searchbox', { name: '关键词' }).fill('test-catalog')
      await filters.getByRole('combobox', { name: '状态', exact: true }).selectOption('enabled')
      await filters.getByRole('button', { name: '查询', exact: true }).click()
      await expect(pages.getByText('共 1 条')).toBeVisible()
      await source.getByRole('button', { name: '停用 测试仓库' }).click()
      await expect(table.getByText('暂无符合条件的来源')).toBeVisible()
      await filters.getByRole('button', { name: '重置', exact: true }).click()
      await source.getByRole('button', { name: '启用 测试仓库' }).click()
      await expect(source.getByRole('button', { name: '停用 测试仓库' })).toBeEnabled()
      await page.reload()
      await expect(pages.getByText('共 2 条')).toBeVisible()
      await expect(source.getByRole('button', { name: '停用 测试仓库' })).toBeEnabled()

      for (let index = 1; index <= 19; index++) {
        await expect(await page.request.post(origin + '/api/v1/admin/skills/sources', {
          headers: { Origin: origin, 'X-Agent-Session-Context': context }, data: {
            sourceCode: `zz-source-${index}`, name: `分页来源 ${index}`, kind: 'skill', gitProvider: 'github',
            repoUrl: `https://github.com/example/catalog-${index}`, defaultBranch: 'main',
          },
        })).toBeOK()
      }
      await page.reload()
      await expect(pages.getByText('共 21 条')).toBeVisible()
      await pages.getByRole('combobox', { name: '每页条数' }).selectOption('10')
      const tableRegion = main.getByRole('region', { name: '来源列表' })
      await tableRegion.evaluate(region => { region.scrollTop = region.scrollHeight })
      await expect.poll(() => tableRegion.evaluate(region => region.scrollTop)).toBeGreaterThan(0)
      const jump = pages.getByRole('spinbutton', { name: '跳转页码' })
      await jump.fill('3')
      await pages.getByRole('button', { name: '下一页' }).click()
      await expect(table.getByRole('cell', { name: '11', exact: true })).toBeVisible()
      await expect.poll(() => tableRegion.evaluate(region => region.scrollTop)).toBe(0)
      await pages.getByRole('button', { name: '上一页' }).click()
      await expect(jump).toHaveValue('1')
    })

    await test.step('按条件查询、分页和预览市场卡片', async () => {
      const marketPath = origin + '/api/v1/admin/skills'
      const headers = { Origin: origin, 'X-Agent-Session-Context': context }
      for (let index = 1; index <= 11; index++) {
        await expect(await page.request.post(marketPath + '/items', { headers, data: {
          sourceCode: 'test-catalog', kind: 'skill', repoPath: `skills/card-${index}`,
          title: index === 11 ? '精选技能' : `测试技能 ${index}`, summary: '分页回归数据。',
          status: index === 11 ? 'published' : 'draft',
        } })).toBeOK()
      }
      await skills.getByRole('link', { name: '市场卡片' }).click()
      const breadcrumb = main.getByRole('navigation', { name: '面包屑' })
      const currentCrumb = breadcrumb.getByRole('heading', { name: '市场卡片', exact: true })
      await expect(currentCrumb).toHaveAttribute('aria-current', 'page')
      await expect(breadcrumb.getByRole('link', { name: '市场卡片', exact: true })).toHaveCount(0)
      const parentCrumb = breadcrumb.getByRole('link', { name: '技能管理', exact: true })
      for (const property of ['font-size', 'font-weight', 'color']) {
        const value = await parentCrumb.evaluate((link, property) => getComputedStyle(link).getPropertyValue(property), property)
        await expect(currentCrumb).toHaveCSS(property, value)
      }
      const filters = main.getByRole('search', { name: '市场卡片查询' })
      const table = main.getByRole('table', { name: '市场卡片' })
      const paginator = main.getByRole('navigation', { name: '市场卡片分页' })
      await expect(table.getByRole('row')).toHaveCount(12)
      await paginator.getByRole('combobox', { name: '每页条数' }).selectOption('10')
      await expect(table.getByRole('row')).toHaveCount(11)
      await paginator.getByRole('button', { name: '下一页' }).click()
      await expect(table.getByRole('row')).toHaveCount(2)
      await expect(table.getByRole('cell', { name: '11', exact: true })).toBeVisible()
      await paginator.getByRole('spinbutton', { name: '跳转页码' }).fill('1')
      await paginator.getByRole('button', { name: '前往' }).click()
      await expect(table.getByRole('row')).toHaveCount(11)

      await filters.getByRole('searchbox', { name: '关键词' }).fill('精选技能')
      await filters.getByRole('combobox', { name: '来源' }).selectOption('test-catalog')
      await filters.getByRole('combobox', { name: '上架状态' }).selectOption('published')
      await filters.getByRole('button', { name: '查询', exact: true }).click()
      await expect(paginator.getByText('共 1 条')).toBeVisible()
      await table.getByRole('button', { name: '预览 精选技能' }).click()
      const preview = page.getByRole('dialog', { name: '预览卡片' })
      await expect(preview.getByRole('heading', { name: '精选技能' })).toBeVisible()
      await preview.getByRole('button', { name: '返回列表' }).click()
      await filters.getByRole('button', { name: '重置', exact: true }).click()
      await expect(paginator.getByText('共 11 条')).toBeVisible()

      await expect(await page.request.post(marketPath + '/items', { headers, data: {
        sourceCode: 'test-catalog', kind: 'skill', repoPath: 'skills/another-draft', title: '额外草稿', summary: '页码回退验证。',
      } })).toBeOK()
      await filters.getByRole('combobox', { name: '上架状态' }).selectOption('draft')
      await filters.getByRole('button', { name: '查询', exact: true }).click()
      await paginator.getByRole('button', { name: '下一页' }).click()
      await expect(paginator.getByRole('button', { name: '第 2 页', exact: true })).toHaveAttribute('aria-current', 'page')
      await table.getByRole('button', { name: /^上架 / }).click()
      await expect(paginator.getByText('共 10 条')).toBeVisible()
      await expect(paginator.getByRole('button', { name: '第 1 页', exact: true })).toHaveAttribute('aria-current', 'page')
      await main.getByRole('button', { name: '新建卡片' }).click()
      const newCard = page.getByRole('dialog', { name: '新建卡片' })
      await newCard.getByLabel('标题').fill('新增草稿')
      await newCard.getByLabel('简介').fill('列表增长后保留当前页。')
      await newCard.getByLabel('仓库内路径').fill('skills/added-draft')
      await newCard.getByRole('button', { name: '保存卡片' }).click()
      await expect(paginator.getByText('共 11 条')).toBeVisible()
      await expect(paginator.getByRole('button', { name: '第 1 页', exact: true })).toHaveAttribute('aria-current', 'page')

      await breadcrumb.getByRole('link', { name: '技能管理', exact: true }).press('Enter')
      await expect(page).toHaveURL(origin + '/admin/skills/overview')
      await expect(breadcrumb.getByRole('heading', { name: '技能管理', exact: true })).toBeFocused()
      const entries = main.getByRole('navigation', { name: '管理入口' })
      await expect(entries.getByRole('link', { name: '来源配置', exact: true })).toBeVisible()
      await page.reload()
      await expect(breadcrumb.getByRole('heading', { name: '技能管理', exact: true })).toBeVisible()
      await breadcrumb.getByRole('link', { name: '后台管理', exact: true }).click()
      await expect(page).toHaveURL(origin + '/admin/overview')
      await expect(breadcrumb.getByRole('heading', { name: '后台管理', exact: true })).toBeFocused()
      await expect(entries.getByRole('link', { name: '数据字典', exact: true })).toBeVisible()
      await entries.getByRole('link', { name: '技能管理', exact: true }).click()
      await entries.getByRole('link', { name: '市场卡片', exact: true }).click()
      await expect(page).toHaveURL(origin + '/admin')
      await expect(breadcrumb.getByRole('heading', { name: '市场卡片', exact: true })).toBeFocused()
    })

    await login(member)
    await page.goto(origin + '/admin/work-directories')
    await expect(main.getByRole('heading', { name: '没有后台管理权限' })).toBeVisible()
    await page.goto(origin + '/admin/dictionaries')
    await expect(main.getByRole('heading', { name: '没有后台管理权限' })).toBeVisible()
    await expect(page.getByRole('button', { name: '后台管理', exact: true })).toHaveCount(0)
  }))

test('管理员按名称和状态查询项目，查看完整项目 ID 及已移除项目详情', async ({ page, browser }) =>
  withManagedAdmin(page, async ({ origin, member, login }) => {
    const projectsApi = origin + '/api/v1/projects'
    const session = await page.request.get(origin + '/api/v1/auth/session')
    const { data: { context } } = await session.json() as { data: { context: string } }
    const headers = { Origin: origin, 'X-Agent-Session-Context': context }
    const projects: { id: string; name: string }[] = []
    for (let index = 0; index < 12; index++) {
      const response = await page.request.post(projectsApi, {
        headers: { ...headers, 'Idempotency-Key': randomUUID() },
        data: { name: `台账验收项目 ${index}`, description: '仅项目所有者可查看的说明。', icon: 'folder' },
      })
      await expect(response).toBeOK()
      const { data } = await response.json() as { data: { id: string; name: string } }
      expect(data.id).toMatch(/^[1-9][0-9]{0,18}$/)
      projects.push(data)
    }
    const [removed] = projects
    await expect(await page.request.delete(projectsApi + '/' + removed.id, { headers })).toBeOK()

    await page.goto(origin + '/admin/overview')
    const main = page.getByRole('main')
    const nav = page.getByRole('navigation', { name: '后台管理导航' })
    await expect(nav.getByRole('link', { name: '项目管理', exact: true })).toBeVisible()
    await page.route(/\/api\/v1\/admin\/projects\?/, route => route.fulfill({
      status: 503, json: { success: false, error: { code: 'CAPABILITY_UNAVAILABLE', message: '项目列表暂时不可用' } },
    }), { times: 1 })
    await main.getByRole('navigation', { name: '管理入口' }).getByRole('link', { name: '项目管理', exact: true }).click()
    await expect(page).toHaveURL(origin + '/admin/projects')
    await main.getByRole('alert').getByRole('button', { name: '重试' }).click()
    const filters = main.getByRole('search', { name: '搜索项目' })
    const table = main.getByRole('table', { name: '项目记录' })
    const pagination = main.getByRole('navigation', { name: '项目列表分页' })
    await expect(table.getByRole('columnheader', { name: '项目 ID' })).toBeVisible()
    await expect(pagination.getByText('共 11 条')).toBeVisible()
    await expect(table.getByRole('row')).toHaveCount(11)
    await pagination.getByRole('button', { name: '下一页' }).click()
    await expect(table.getByRole('row')).toHaveCount(2)

    await filters.getByRole('searchbox', { name: '关键词' }).fill('台账验收项目 11')
    await filters.getByRole('button', { name: '查询' }).click()
    await expect(pagination.getByText('共 1 条')).toBeVisible()
    await expect(table.getByRole('cell', { name: projects[11].id, exact: true })).toBeVisible()
    await filters.getByRole('button', { name: '重置' }).click()
    await expect(pagination.getByText('共 11 条')).toBeVisible()
    await filters.getByRole('combobox', { name: '项目状态' }).selectOption('removed')
    await filters.getByRole('button', { name: '查询' }).click()
    await expect(pagination.getByText('共 1 条')).toBeVisible()
    await expect(table.getByRole('cell', { name: removed.id, exact: true })).toBeVisible()
    const detailPath = origin + '/admin/projects/' + removed.id
    await page.route(origin + '/api/v1/admin/projects/' + removed.id, route => route.fulfill({
      status: 503, json: { success: false, error: { code: 'CAPABILITY_UNAVAILABLE', message: '项目详情暂时不可用' } },
    }), { times: 1 })
    await table.getByRole('link', { name: removed.name }).click()
    await expect(page).toHaveURL(detailPath)
    await expect(main.getByRole('heading', { name: '项目详情' })).toBeFocused()
    await main.getByRole('alert').getByRole('button', { name: '重试' }).click()
    await expect(main.getByRole('heading', { name: removed.name })).toBeVisible()
    await expect(main.getByText(removed.id, { exact: true })).toBeVisible()
    await expect(main.getByText('移除时间', { exact: true })).toBeVisible()
    await expect(main.getByText('仅项目所有者可查看的说明。')).toHaveCount(0)
    await main.getByRole('link', { name: '返回列表' }).click()
    await expect(filters.getByRole('combobox', { name: '项目状态' })).toHaveValue('removed')
    await expect(table.getByRole('link', { name: removed.name })).toBeVisible()
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(table.getByRole('rowheader', { name: new RegExp(removed.name) }).getByText(removed.id, { exact: true })).toBeVisible()
    const directPage = await page.context().newPage()
    await directPage.goto(detailPath)
    await expect(directPage.getByRole('heading', { name: removed.name })).toBeVisible()

    const memberPage = await browser.newPage()
    try {
      await login(member, memberPage)
      await memberPage.goto(detailPath)
      await expect(memberPage.getByRole('heading', { name: '没有后台管理权限' })).toBeVisible()
    } finally {
      await memberPage.close()
    }
  }))
