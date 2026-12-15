import { randomUUID } from 'node:crypto'
import { expect, test } from './fixture'

test('市场和项目详情显示实际安装的插件快照', async ({ page, request }) => {
  test.slow()
  const id = `review-${randomUUID().slice(0, 8)}`
  const name = `评审插件 ${id}`
  const endpoint = `/api/v1/plugins/${id}`
  const created = await request.post('/api/v1/plugins', { data: { id, name, summary: '整理评审记录。' } })
  await expect(created).toBeOK()

  const headers = { 'X-Plugin-Id': (await created.json()).data.workId }
  const categories = await request.get('/api/v1/plugins/market/categories')
  await expect(categories).toBeOK()
  const categoryId = (await categories.json()).data.items[0].id

  async function release(packageVersion: string, baseCommit: string | null, projectId?: string) {
    const manifest = JSON.stringify({ name: id, version: packageVersion, description: '整理评审记录。', skills: './skills/' })
    const guidance = `---\nname: review-record\ndescription: 整理评审记录。\n---\n\n整理 ${packageVersion} 的评审记录。`
    const saved = await request.put(`${endpoint}/sources`, { headers, data: {
      baseCommit, directories: ['.codex-plugin', 'skills', 'skills/review-record'],
      files: [
        { path: '.codex-plugin/plugin.json', content: Buffer.from(manifest).toString('base64') },
        { path: 'skills/review-record/SKILL.md', content: Buffer.from(guidance).toString('base64') },
      ],
    } })
    await expect(saved).toBeOK()
    const { data: { commit } } = await saved.json()
    const installation = endpoint + '/installation' + (projectId ? '?projectId=' + projectId : '')
    const approved = await request.put(installation, { headers, data: {
      source: 'mine', approval: { commit, scenario: '使用样例评审记录', result: '提取了结论和行动项' },
    } })
    await expect(approved).toBeOK()
    const { data: { version } } = await approved.json()
    const published = await request.put(`${endpoint}/publication`, { headers, data: {
      version, categoryId, requestId: randomUUID(),
    } })
    await expect(published).toBeOK()
    await expect(await request.delete(installation, { data: { expectedSource: 'mine', expectedCommit: commit } })).toBeOK()
    return commit as string
  }

  const firstCommit = await release('1.0.0', null)
  await page.goto('/plugins')
  const main = page.getByRole('main')
  const sidebar = page.getByRole('complementary', { name: '插件菜单' })
  await main.getByRole('combobox', { name: '来源', exact: true }).selectOption({ label: '官方插件' })
  await main.getByRole('searchbox', { name: '搜索插件', exact: true }).fill(id)
  const card = main.getByRole('article', { name, exact: true })
  await card.getByRole('button', { name: '查看详情', exact: true }).click()
  const detail = page.getByRole('dialog', { name, exact: true })
  await expect(detail.getByRole('region', { name: '文件源码' })).toContainText('"version":"1.0.0"')
  await expect(detail.getByRole('button', { name: '保存文件' })).toHaveCount(0)
  const target = detail.getByLabel('安装位置')
  const other = await target.getByRole('option', { name: 'agent-server' }).getAttribute('value')
  async function installSelected() {
    const installing = page.waitForResponse(response => response.request().method() === 'PUT'
      && new URL(response.url()).pathname === endpoint + '/installation', { timeout: 20_000 })
    await detail.getByRole('button', { name: '安装', exact: true }).click()
    expect((await installing).status()).toBe(200)
    await expect(detail.getByRole('button', { name: '已安装 v1', exact: true })).toBeDisabled()
  }
  await installSelected()
  await target.selectOption({ label: '研发协作' })
  await installSelected()
  await detail.getByRole('button', { name: '关闭弹窗' }).click()

  await release('1.1.0', firstCommit, other!)
  await sidebar.getByRole('button', { name: '已安装插件', exact: true }).click()
  await main.getByRole('tab', { name: '个人' }).click()
  await expect(card).toContainText('已安装 v1')
  await card.getByRole('button', { name: '查看详情' }).click()
  await expect(detail.getByRole('region', { name: '文件源码' })).toContainText('"version":"1.0.0"')
  await detail.getByRole('button', { name: '关闭弹窗' }).click()

  await sidebar.getByRole('button', { name: '已安装技能', exact: true }).click()
  await main.getByRole('tab', { name: '项目' }).click()
  const embedded = main.getByRole('article', { name: 'review-record', exact: true }).filter({ hasText: name })
  await expect(embedded).toContainText('插件内置')
  await embedded.getByRole('button', { name: '查看详情' }).click()
  const skill = page.getByRole('dialog', { name: 'review-record', exact: true })
  await expect(skill.getByRole('button', { name: '移除技能' })).toHaveCount(0)
  await expect(skill).toContainText('整理 1.0.0 的评审记录。')
  await skill.getByRole('button', { name: '查看所属插件' }).click()
  await expect(main.getByRole('searchbox', { name: '搜索已安装插件' })).toHaveValue(name)

  await sidebar.getByRole('button', { name: '插件市场', exact: true }).click()
  await main.getByRole('searchbox', { name: '搜索插件', exact: true }).fill(id)
  await card.getByRole('button', { name: '更新到 v2', exact: true }).click()
  await expect(card.getByRole('button', { name: '已安装 v2', exact: true })).toBeDisabled()
  const unlisted = await request.delete(`${endpoint}/publication`, { headers })
  await expect(unlisted).toBeOK()

  await page.goto('/projects')
  await main.getByRole('link', { name: '研发协作', exact: true }).click()
  await main.getByRole('navigation', { name: '项目详情' }).getByRole('link', { name: '已装插件', exact: true }).click()
  const projectEntry = main.getByRole('button', { name: new RegExp('^' + name) })
  await expect(projectEntry).toContainText('项目')
  await expect(projectEntry).toContainText('v1')
  await projectEntry.click()
  await expect(detail.getByRole('region', { name: '文件源码' })).toContainText('"version":"1.0.0"')
  await detail.getByRole('button', { name: '移除插件', exact: true }).click()
  await expect(projectEntry).toContainText('个人')
  await expect(projectEntry).toContainText('v2')
  await projectEntry.click()
  await expect(detail.getByRole('region', { name: '文件源码' })).toContainText('"version":"1.1.0"')
  await detail.getByRole('button', { name: '移除插件', exact: true }).click()
  await expect(projectEntry).toHaveCount(0)
})
