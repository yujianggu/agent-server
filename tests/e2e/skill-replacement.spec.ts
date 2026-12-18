import { expect, test } from './fixture'

test('同代号外部技能覆盖需要逐次确认，成功后原来源卡片恢复可安装', async ({ page }) => {
  const source = { kind: 'skill', name: '外部仓库', sourceType: 'repository', sourceCode: 'external', gitProvider: 'gitlab',
    enabled: true, sortOrder: 1, repoUrl: 'https://git.example.org/group/repo', defaultBranch: 'main' }
  const sources = [source, { ...source, name: '新团队仓库', sourceCode: 'team', repoUrl: 'https://git.example.org/team/repo' }]
  const common = { summary: '预览', authorName: null }
  const time = '2026-01-01T00:00:00Z'
  const cards = ['旧仓库技能', '新仓库技能'].map((title, index) => ({ sourceType: 'repository', item: {
    ...common, id: String(index + 1), title, version: 2, syncManaged: true, kind: 'skill', category: null, tags: [], status: 'published', publishedAt: time,
    skillCode: 'shared', sourceCode: sources[index]!.sourceCode, sourceName: sources[index]!.name,
    authorAvatarUrl: null, iconUrl: null, browseUrl: sources[index]!.repoUrl,
    repoPath: 'skills/shared', repoPathType: 'directory', repoRefType: null, repoRef: null,
  } }))
  let active = 0
  const row = () => ({ ...common, itemId: cards[active]!.item.id, title: cards[active]!.item.title,
    sourceCode: sources[active]!.sourceCode, sourceName: sources[active]!.name,
    version: 2, latestVersion: 2, commit: 'a'.repeat(40), installedAt: time })
  const replies: unknown[] = []
  await page.route('**/api/v1/market/sources?kind=skill', route => route.fulfill({ json: {
    success: true, data: { sources, canManage: false },
  } }))
  await page.route('**/api/v1/market/skills?**', route => route.fulfill({ json: {
    success: true, data: { items: cards, categories: [], nextCursor: null },
  } }))
  await page.route('**/api/v1/market/skill-installations', route => route.fulfill({ json: {
    success: true, data: { items: [row()] },
  } }))
  await page.route('**/api/v1/market/items/2/sources?version=2', route => route.fulfill({ json: {
    success: true, data: { commit: 'a'.repeat(40), directories: [],
      files: [{ path: 'SKILL.md', content: Buffer.from('# 内部版本预览').toString('base64') }] },
  } }))
  await page.route('**/api/v1/market/items/2/download?version=2', route =>
    route.fulfill({ contentType: 'application/zip', body: Buffer.from('PK') }))
  await page.route('**/api/v1/market/items/2/installation', async route => {
    replies.push(route.request().postDataJSON())
    if (replies.length <= 2) {
      const skillReplacement = { skillCode: 'shared', project: null, currentSource: replies.length === 1 ? 'repository' : 'market',
        currentVersion: 1, currentSourceInfo: replies.length === 1 ? { sourceName: '外部仓库', sourceCode: 'external' } : null,
        targetSource: 'repository', targetVersion: 2, targetSourceInfo: { sourceName: '新团队仓库', sourceCode: 'team' },
        replacementToken: (replies.length === 1 ? 'a' : 'b').repeat(64) }
      await route.fulfill({ status: 409, json: { success: false, error: { code: 'SKILL_INSTALL_REPLACEMENT_REQUIRED',
        requestId: 'sample', message: '需要确认', details: { skillReplacement } } } })
      return
    }
    active = 1
    await route.fulfill({ json: { success: true, data: row() } })
  })

  await page.goto('/plugins')
  await page.getByRole('complementary', { name: '插件菜单' }).getByRole('button', { name: '技能市场', exact: true }).click()
  const oldCard = page.getByRole('article', { name: '旧仓库技能' })
  const newCard = page.getByRole('article', { name: '新仓库技能' })
  await expect(oldCard).toContainText('外部仓库')
  await expect(newCard).toContainText('新团队仓库')
  await expect(oldCard).toContainText('shared')
  await expect(newCard).toContainText('shared')
  await expect(oldCard.getByRole('button', { name: '已安装 · 选择位置' })).toBeVisible()
  await newCard.getByRole('button', { name: '安装', exact: true }).click()
  const preview = page.getByRole('dialog', { name: '安装技能' })
  await expect(preview).toContainText('shared')
  await expect(preview.getByText('内部版本预览', { exact: true })).toBeVisible()
  const download = page.waitForEvent('download')
  await preview.getByRole('button', { name: '下载 v2 ZIP' }).click()
  expect((await download).suggestedFilename()).toBe('skill-2-v2.zip')
  await page.getByRole('dialog', { name: '安装技能' }).getByRole('button', { name: '确认安装' }).click()
  const dialog = page.getByRole('dialog', { name: '覆盖安装技能' })
  await expect(dialog).toContainText('shared')
  await expect(dialog).toContainText('外部仓库')
  await expect(dialog).toContainText('新团队仓库')
  await expect(dialog).toContainText('v1')
  await expect(dialog).toContainText('v2')
  await dialog.getByRole('button', { name: '确认覆盖安装' }).click()
  await expect(dialog).toContainText('官方技能市场')
  expect(replies).toEqual([{ expectedVersion: 2 }, { expectedVersion: 2, replacementToken: 'a'.repeat(64) }])
  await dialog.getByRole('button', { name: '确认覆盖安装' }).click()
  await expect(oldCard.getByRole('button', { name: '安装', exact: true })).toBeVisible()
  await expect(newCard.getByRole('button', { name: '已安装 · 选择位置' })).toBeVisible()
  expect(replies[2]).toEqual({ expectedVersion: 2, replacementToken: 'b'.repeat(64) })
})

test('更新项目技能遇到外部代号变化时保留原安装并提示核对来源，不发起覆盖', async ({ page }) => {
  const projectId = '10001'
  const projectName = '技能验收'
  const row = { itemId: '902', sourceCode: 'team', sourceName: '团队仓库', title: '项目报告', summary: '汇总进展',
    version: 1, latestVersion: 2, authorName: null, installedAt: '2026-01-01T00:00:00Z', projectId, projectName }
  const commit = 'c'.repeat(40)
  const submissions: unknown[] = []
  await page.route('**/api/v1/projects', route => route.fulfill({ json: { success: true, data: [
    { id: projectId, name: projectName, description: '验收使用', role: 'owner', pinned: false },
  ] } }))
  await page.route('**/api/v1/market/skill-installations?scope=project', route => route.fulfill({ json: {
    success: true, data: { items: [{ ...row, commit }] },
  } }))
  await page.route('**/api/v1/market/items/902/installation/sources?projectId=' + projectId, route => route.fulfill({ json: {
    success: true, data: { commit, directories: [], files: [{ path: 'SKILL.md', content: Buffer.from('报告').toString('base64') }] },
  } }))
  await page.route('**/api/v1/market/items/902/installation/download?**', route => {
    const url = new URL(route.request().url())
    expect(Object.fromEntries(url.searchParams)).toEqual({ projectId, commit })
    return route.fulfill({ contentType: 'application/zip', body: Buffer.from('PK') })
  })
  await page.route('**/api/v1/market/items/902/installation/refresh?projectId=' + projectId, async route => {
    expect(route.request().method()).toBe('POST')
    submissions.push(route.request().postDataJSON())
    await route.fulfill({ status: 409, json: { success: false, error: { code: 'SKILL_INSTALL_CODE_CHANGED',
      message: '仓库中的技能代号与市场卡片不一致，请联系管理员核对来源和版本。', requestId: 'refresh' } } })
  })
  await page.goto('/plugins')
  await page.getByRole('complementary', { name: '插件菜单' }).getByRole('button', { name: '已安装技能', exact: true }).click()
  await page.getByRole('article', { name: row.title }).getByRole('button', { name: '查看详情' }).click()
  const detail = page.getByRole('dialog', { name: row.title })
  await expect(detail).toContainText('已安装 v1')
  await expect(detail).toContainText('可更新至 v2')
  const download = page.waitForEvent('download')
  await detail.getByRole('button', { name: '下载 v1 ZIP' }).click()
  expect((await download).suggestedFilename()).toBe('skill-902-v1.zip')
  await detail.getByRole('button', { name: '更新到 v2' }).click()
  await expect(detail.getByRole('alert')).toContainText('请联系管理员核对来源和版本')
  await expect(page.getByRole('dialog', { name: '覆盖安装技能' })).toHaveCount(0)
  await expect(detail).toContainText(commit.slice(0, 12))
  expect(submissions).toEqual([{ expectedVersion: 2 }])
})
