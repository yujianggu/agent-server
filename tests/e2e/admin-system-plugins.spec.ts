import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { adminSystemSkillPageSchema } from '@agent-server/protocol'
import { pathPart } from '../../apps/agent-server/src/modules/managed-skills/git-path-part'
import { expect, test, type Page } from './fixture'
import { openAdminGroup, withManagedAdmin } from './admin-fixture'
import { publishOfficialSkill, syncTeamSkill } from './system-skill-fixture'

test('插件管理支持按固定版本安装、手动升级、替换和卸载，用户安装保持独立只读', async ({ page }) =>
  withManagedAdmin(page, async ({ origin, member, login }) => {
    test.setTimeout(120_000)
    const sync = await syncTeamSkill(page, origin, 'plugin')
    await page.goto(origin + '/admin')
    const group = await openAdminGroup(page, '插件管理')
    await expect(group.getByRole('link')).toHaveText(['市场插件列表', '系统安装插件', '用户安装插件'])
    await group.getByRole('link', { name: '市场插件列表' }).click()
    const market = page.getByRole('table', { name: '市场插件列表' })
    const dialog = page.getByRole('dialog')
    await market.getByRole('button', { name: '系统安装 团队日报插件' }).click()
    await expect(dialog).toContainText('2.0.1')
    await dialog.getByRole('button', { name: '确认安装' }).click()
    await expect(market).toContainText('已安装', { timeout: 20_000 })
    await sync()
    await publishOfficialSkill(page, origin, 'plugin')
    const system = group.getByRole('link', { name: '系统安装插件' })
    await system.click()
    const installed = page.getByRole('table', { name: '系统安装插件' })
    await expect(installed).toContainText('v1')
    await expect(installed).toContainText('v2')
    await installed.getByRole('button', { name: '升级 团队日报插件' }).click()
    await expect(dialog).toContainText('2.0.2')
    await dialog.getByRole('button', { name: '确认升级' }).click()
    await expect(dialog).toBeHidden({ timeout: 20_000 })
    await installed.getByRole('button', { name: 'daily-report' }).click()
    await expect(dialog).toContainText('2.0.2')
    await expect(dialog).toContainText('plugin.json')
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: '安装系统插件', exact: true }).click()
    await expect(page).toHaveURL(origin + '/admin/plugins/system/install')
    await page.reload()
    await openAdminGroup(page, '插件管理')
    await expect(system).toHaveAttribute('aria-current', 'page')
    const picker = page.getByRole('table', { name: '安装系统插件' })
    const filters = page.getByRole('search', { name: '安装系统插件查询' })
    await expect(filters.getByLabel('安装状态')).toHaveValue('available')
    await expect(filters.locator('.form-select select')).toHaveCount(2)
    await picker.getByRole('button', { name: '替换 官方日报插件' }).click()
    await expect(dialog).toContainText('团队来源')
    await expect(dialog).toContainText('1.0.0')
    await dialog.getByRole('button', { name: '确认替换' }).click()
    await expect(dialog).toBeHidden({ timeout: 20_000 })
    await page.getByRole('button', { name: '返回系统安装插件' }).click()
    await expect(installed).toContainText('官方日报插件')
    await installed.getByRole('button', { name: '卸载 官方日报插件' }).click()
    await dialog.getByRole('button', { name: '确认卸载' }).click()
    await expect(installed).toContainText('暂无符合条件的系统安装插件')
    await group.getByRole('link', { name: '用户安装插件' }).click()
    const users = page.getByRole('table', { name: '用户安装插件' })
    const search = page.getByRole('search', { name: '用户安装插件查询' })
    await expect(search.locator('.form-select select')).toHaveCount(2)
    await search.getByLabel('安装来源').selectOption('mine')
    await search.getByLabel('安装位置').selectOption('user')
    await search.getByRole('button', { name: '查询' }).click()
    await expect(users.getByRole('checkbox')).toHaveCount(0)
    await expect(users).toContainText('官方日报插件')
    await users.getByRole('button', { name: 'daily-report' }).press('Enter')
    await expect(dialog).toContainText('1.0.0')
    await expect(dialog.getByRole('button', { name: '卸载' })).toHaveCount(0)
    await login(member)
    const session = await page.request.get(origin + '/api/v1/auth/session')
    const headers = { 'X-Agent-Session-Context': (await session.json()).data.context }
    for (const path of ['system', 'installations', 'system/files']) {
      expect((await page.request.get(origin + '/api/v1/admin/plugins/' + path, { headers })).status()).toBe(403)
    }
  }, true))

test('同步插件使用通用下拉框，系统安装的卡片下架后仍受删除保护', async ({ page }) =>
  withManagedAdmin(page, async ({ origin }) => {
    test.setTimeout(90_000)
    await syncTeamSkill(page, origin, 'plugin')
    await page.goto(origin + '/admin/plugins')
    const table = page.getByRole('table', { name: '市场插件列表' })
    const search = page.getByRole('search', { name: '市场插件列表查询' })
    await expect(search.locator('.form-select select')).toHaveCount(2)
    await search.getByLabel('来源').selectOption('team')
    await search.getByLabel('上架状态').selectOption('published')
    await search.getByRole('button', { name: '查询' }).click()
    const dialog = page.getByRole('dialog')
    await table.getByRole('button', { name: 'daily-report' }).click()
    await expect(dialog).toContainText('plugin.json')
    await expect(dialog).toContainText('2.0.1')
    await page.keyboard.press('Escape')
    await table.getByRole('button', { name: '修改 团队日报插件' }).click()
    await expect(dialog.locator('.form-select select')).toHaveCount(4)
    await expect(dialog.getByLabel('来源', { exact: true })).toBeDisabled()
    const categories = dialog.getByRole('combobox', { name: '分类', exact: true })
    await expect(categories.locator('option').nth(1)).toBeAttached()
    await categories.selectOption({ index: 1 })
    const category = await categories.inputValue()
    await dialog.getByRole('button', { name: '保存卡片' }).click()
    await expect(table).toContainText(category)
    await search.getByRole('button', { name: '重置' }).click()
    await table.getByRole('button', { name: '系统安装 团队日报插件' }).click()
    await dialog.getByRole('button', { name: '确认安装' }).click()
    await expect(table).toContainText('已安装 v1', { timeout: 20_000 })
    await table.getByLabel('全选当前页').check()
    await page.getByRole('button', { name: '下架', exact: true }).click()
    await dialog.getByRole('button', { name: '确认下架 1 张插件卡片' }).click()
    await expect(table).toContainText('已下架')
    await page.getByRole('button', { name: '删除', exact: true }).click()
    await expect(dialog).toContainText('仍有个人、项目或系统安装')
    await expect(dialog.getByRole('button', { name: '确认删除' })).toHaveCount(0)
    await page.keyboard.press('Escape')
    await page.goto(origin + '/admin/plugins/system')
    await page.getByRole('button', { name: 'daily-report' }).click()
    await expect(dialog).toContainText('plugin.json')
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: '卸载 团队日报插件' }).click()
    await dialog.getByRole('button', { name: '确认卸载' }).click()
    await expect(page.getByRole('table')).toContainText('暂无符合条件的系统安装插件')
  }, true))

async function chat(page: Page, api: string, headers: Record<string, string>) {
  const created = await page.request.post(api + '/conversations', {
    headers: { ...headers, 'Idempotency-Key': randomUUID() }, data: { text: '准备今天的日报', providerId: 'codex' },
  })
  await expect(created).toBeOK()
  const { conversationId } = (await created.json()).data
  await expect.poll(async () => {
    const result = await page.request.get(api + '/conversations/' + conversationId, { headers })
    await expect(result).toBeOK()
    return (await result.json()).data.turns.at(-1)?.status
  }, { timeout: 20_000 }).toBe('completed')
}

async function receipt(directory: string) {
  try {
    const token = await readFile(join(directory, '.change-token'), 'utf8')
    const installed = JSON.parse(await readFile(join(directory, 'installed.json'), 'utf8'))
    return { token, installed }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

test('聊天按已安装插件版本确认本地清单，市场同步不自动升级，卸载后保留个人安装', async ({ page }) =>
  withManagedAdmin(page, async ({ origin, pluginRoot, dropPluginTree }) => {
    test.setTimeout(120_000)
    if (!pluginRoot || !dropPluginTree) throw new Error('Missing test plugin checkout')
    const sync = await syncTeamSkill(page, origin, 'plugin')
    const api = origin + '/api/v1'
    const endpoint = api + '/admin/plugins/system'
    const { user, context } = (await (await page.request.get(api + '/auth/session')).json()).data
    const headers = { Origin: origin, 'X-Agent-Session-Context': context }
    const home = await page.request.get(api + '/home/options', { headers })
    await expect(home).toBeOK()
    const project = (await home.json()).data.personalProject
    const progress = join(pluginRoot, '.git', 'agent-server-plugins')
    const system = join(progress, 'system')
    const personal = join(progress, 'users', pathPart(user.id), pathPart(project.id))
    const marker = expect.stringMatching(/^[a-f0-9-]{36}$/)
    const pin = (version: number) => ({ scope: 'system', pluginCode: 'daily-report', sourceCode: 'team',
      version, packageVersion: '2.0.' + version, path: '_system/team/daily-report/v' + version })
    const team = async () => {
      const response = await page.request.get(endpoint + '?view=market&sourceCode=team', { headers })
      await expect(response).toBeOK()
      return adminSystemSkillPageSchema.parse((await response.json()).data).items[0]!
    }
    const apply = async ({ skillCode, candidate, installed }: Awaited<ReturnType<typeof team>>) => {
      await expect(await page.request.put(endpoint, { headers,
        data: { skillCode, candidate, expectedRevision: installed?.revision ?? null } })).toBeOK()
    }
    await apply(await team())
    expect(await receipt(system)).toBeUndefined()
    await chat(page, api, headers)
    await expect.poll(() => receipt(system), { timeout: 20_000 }).toMatchObject({ token: marker, installed: [pin(1)] })
    const first = await receipt(system)

    await sync()
    const upgrade = await team()
    expect(upgrade).toMatchObject({ installed: { version: 1 }, candidate: { version: 2 } })
    const manifest = join(pluginRoot, pin(1).path, '.codex-plugin', 'plugin.json')
    await dropPluginTree(pin(1).path)
    await expect(readFile(manifest)).rejects.toMatchObject({ code: 'ENOENT' })
    await chat(page, api, headers)
    await expect.poll(() => readFile(manifest, 'utf8').catch(() => ''), { timeout: 20_000 }).toContain('2.0.1')
    expect(await receipt(system)).toEqual(first)
    await publishOfficialSkill(page, origin, 'plugin')
    await chat(page, api, headers)
    await expect.poll(() => receipt(personal), { timeout: 20_000 }).toMatchObject({ token: marker, installed: [
      { scope: 'user', pluginCode: 'daily-report', source: 'mine', version: 1, packageVersion: '1.0.0' },
    ] })
    const mine = await receipt(personal)
    expect(await receipt(system)).toEqual(first)

    await apply(upgrade)
    expect(await receipt(system)).toEqual(first)
    await chat(page, api, headers)
    await expect.poll(() => receipt(system), { timeout: 20_000 }).toMatchObject({ token: marker, installed: [pin(2)] })
    const second = await receipt(system)
    expect(second?.token).not.toBe(first?.token)

    const { skillCode, installed } = await team()
    await expect(await page.request.delete(endpoint, { headers, data: { skillCode, expectedRevision: installed!.revision } })).toBeOK()
    expect(await receipt(system)).toEqual(second)
    await chat(page, api, headers)
    await expect.poll(() => receipt(system), { timeout: 20_000 }).toEqual({ token: marker, installed: [] })
    expect((await receipt(system))?.token).not.toBe(second?.token)
    expect(await receipt(personal)).toEqual(mine)
  }, true))
