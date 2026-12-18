import { readFile } from 'node:fs/promises'
import { strToU8, zipSync } from 'fflate'
import { expect, test } from './fixture'

test('纯技能插件可导入、编辑、下载、安装和上架同一个版本', async ({ page }) => {
  test.slow()
  const id = `weekly-${crypto.randomUUID()}`
  const endpoint = `/api/v1/plugins/${id}`
  const name = '工作区周报助手'
  const main = page.getByRole('main')
  const waitForSourceSave = () => page.waitForResponse(
    response => response.request().method() === 'PUT' && new URL(response.url()).pathname === `${endpoint}/sources`,
    { timeout: 20_000 },
  )
  await page.goto('/plugins?view=my-plugins')
  await main.getByRole('button', { name: '创建插件', exact: true }).click()
  const create = page.getByRole('dialog', { name: '创建插件' })
  await create.getByRole('button', { name: '查看代号说明' }).click()
  await expect(create.getByRole('tooltip')).toContainText('同一作者的插件代号须唯一')
  await create.getByLabel('插件名称').fill(name)
  await create.getByLabel('插件代号').fill(id)
  await create.getByLabel('插件说明').fill('将工作记录整理成周报。')
  await create.getByRole('button', { name: '保存插件' }).click()
  await expect(main.getByRole('heading', { name, exact: true })).toBeVisible()
  await expect(main.getByRole('button', { name: '安装插件', exact: true })).toBeDisabled()
  // Finish the import reload during the next save, then hold its follow-up reload.
  const draftPath = `${endpoint}/sources?view=draft`
  let releaseInitial!: () => void
  const initialGate = new Promise<void>(resolve => { releaseInitial = resolve })
  let releaseEdited!: () => void
  const editedGate = new Promise<void>(resolve => { releaseEdited = resolve })
  const initialReload = page.waitForResponse(response => response.url().endsWith(draftPath))
  await page.route(`**${draftPath}`, async route => {
    const response = await route.fetch()
    await initialGate
    await route.fulfill({ response })
  }, { times: 1 })
  const manifest = { name: id, description: '将工作记录整理成周报。', version: '1.2.0', skills: './skills/' }
  const upload = main.getByLabel('选择插件 ZIP 压缩包')
  await upload.setInputFiles({ name: 'weekly.zip', mimeType: 'application/zip', buffer: Buffer.from(zipSync({
    '.codex-plugin/plugin.json': strToU8(JSON.stringify({ ...manifest, version: '1.0.0' }, null, 2)),
    [`skills/${id}/SKILL.md`]: strToU8(`---\nname: ${id}\ndescription: 整理周报\n---\n\n先确认用户要处理的内容。`),
  })) })
  const imported = waitForSourceSave()
  await page.getByRole('dialog', { name: '导入源文件' }).getByRole('button', { name: '确认导入' }).click()
  expect((await imported).status()).toBe(200)
  const actions = main.getByRole('group', { name: '插件源文件操作' })
  await expect(actions.getByRole('button')).toHaveText(['导入插件ZIP', '新建技能'])
  const source = main.getByRole('region', { name: '文档阅读区' })
  const editor = source.getByRole('textbox', { name: '文件内容' })
  await expect(editor).toContainText('"version": "1.0.0"')
  await editor.fill(JSON.stringify(manifest, null, 2))
  await page.route(`**${draftPath}`, async route => {
    await editedGate
    await route.continue()
  }, { times: 1 })
  await page.route(`**${endpoint}/sources`, async route => {
    releaseInitial()
    await (await initialReload).finished()
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    await route.continue()
  }, { times: 1 })
  const edited = waitForSourceSave()
  await editor.press('ControlOrMeta+s')
  const saved = (await (await edited).json()).data
  await expect(source.getByText('已保存', { exact: true })).toBeVisible()
  const directory = main.getByRole('navigation', { name: '源文件目录' })
  await directory.getByRole('button', { name: 'skills', exact: true }).click()
  const childFolder = directory.getByRole('button', { name: id, exact: true }).last()
  await childFolder.click()
  await directory.getByRole('button', { name: 'SKILL.md', exact: true }).click()
  await expect(editor).toContainText('先确认用户要处理的内容')

  await expect(main.getByRole('button', { name: '生成可用版本' })).toHaveCount(0)
  await main.getByRole('button', { name: '安装插件', exact: true }).click()
  releaseEdited()
  const version = page.getByRole('dialog', { name: '安装插件' })
  await expect(version.getByRole('button', { name: '确认安装' })).toBeEnabled()
  await expect(version).not.toContainText(saved.commit.slice(0, 12))
  await expect(version).not.toContainText(/仅当前账号可管理|尚未安装/)
  await expect(version.getByLabel(/试跑场景|试跑结果|我已在本地试跑/)).toHaveCount(0)
  const downloading = page.waitForEvent('download')
  await version.getByRole('button', { name: '下载试跑包' }).click()
  const download = await downloading
  const zip = { name: download.suggestedFilename(), mimeType: 'application/zip', buffer: await readFile(await download.path()) }
  expect(zip.name).toContain('-' + saved.commit.slice(0, 12) + '.zip')
  const installing = page.waitForResponse(response => response.request().method() === 'PUT'
    && new URL(response.url()).pathname === endpoint + '/installation', { timeout: 20_000 })
  await version.getByRole('button', { name: '确认安装', exact: true }).click()
  const installed = await installing
  expect(installed.request().postDataJSON()).toEqual({ source: 'mine', approval: { commit: saved.commit } })
  expect(installed.status()).toBe(200)
  await expect(version).toBeHidden()
  const sourceVersion = main.getByLabel('源文件版本')
  await sourceVersion.selectOption({ label: 'v1' })
  await expect(main.getByRole('button', { name: '保存文件', exact: true })).toHaveCount(0)
  await expect(actions).toHaveCount(0)
  await expect(main.getByRole('region', { name: 'v1 源文件' }).getByRole('button', { name: '查看插件内技能说明' })).toBeVisible()

  await expect(main.getByText('用户维度 · v1', { exact: true })).toBeVisible()

  await main.locator('summary[aria-label="更多操作"]').click()
  await main.getByRole('button', { name: '上架到市场' }).click()
  const publish = page.getByRole('dialog', { name: '上架到市场' })
  await publish.getByLabel('分类').selectOption({ index: 1 })
  const queued = page.waitForResponse(response => response.request().method() === 'PUT'
    && new URL(response.url()).pathname.endsWith('/publication-operation'))
  await publish.getByRole('button', { name: '发布到市场' }).click()
  const operation = await queued
  expect(operation.ok()).toBe(true)
  expect(operation.request().headers()['x-plugin-id']).toBeTruthy()
  await expect(main.getByRole('region', { name: '发布进度' })).toContainText('v1 已发布', { timeout: 20_000 })
  await expect(main.getByText('市场 v1', { exact: true })).toBeVisible()
  await page.reload()
  await expect(main.getByText('市场 v1', { exact: true })).toBeVisible()
  await expect(main.getByText('用户维度 · v1', { exact: true })).toBeVisible()
  await expect(editor).toContainText('"version": "1.2.0"')

  let releaseReload!: () => void
  const reloadGate = new Promise<void>(resolve => { releaseReload = resolve })
  await page.route(`**${draftPath}`, async route => {
    await reloadGate
    await route.continue()
  }, { times: 1 })

  await editor.fill(JSON.stringify({ ...manifest, version: '1.3.0' }, null, 2))
  await editor.press('ControlOrMeta+s')
  await expect(source.getByText('已保存', { exact: true })).toBeVisible()
  const replace = page.getByRole('dialog', { name: '替换源文件' })
  await upload.setInputFiles(zip)
  await replace.getByRole('button', { name: '取消', exact: true }).click()
  await expect(editor).toContainText('"version": "1.3.0"')
  await upload.setInputFiles(zip)
  await expect(replace).toBeVisible()
  const reloaded = page.waitForResponse(response => response.url().endsWith(draftPath))
  releaseReload()
  await (await reloaded).finished()
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  const replaced = waitForSourceSave()
  await replace.getByRole('button', { name: '确认替换' }).click()
  expect((await replaced).status()).toBe(200)
  await expect(replace).toBeHidden()
  await expect(editor).toContainText('"version": "1.2.0"')

  const more = main.locator('summary[aria-label="更多操作"]')
  await more.click()
  await main.getByRole('button', { name: '下架插件' }).click()
  await page.getByRole('dialog', { name: '下架插件' }).getByRole('button', { name: '确认下架' }).click()
  await expect(main.getByText('已下架', { exact: true })).toBeVisible()
  await more.click()
  await main.getByRole('button', { name: '归档插件' }).click()
  const archive = page.getByRole('dialog', { name: '归档插件' })
  await expect(archive).toContainText('1 位用户和 0 个项目')
  await archive.getByRole('button', { name: '确认归档' }).click()
  await main.getByRole('button', { name: '已归档' }).click()
  await main.getByRole('article', { name }).getByRole('button', { name: '恢复插件' }).click()
  await expect(main.getByText(name + ' 已恢复，仍为下架状态。')).toBeAttached()
  await main.getByRole('button', { name: '返回开发中' }).click()
  await main.getByRole('article', { name }).getByRole('button', { name: '查看详情' }).click()
  await expect(main.getByText('用户维度 · v1', { exact: true })).toBeVisible()
  await main.getByRole('button', { name: '卸载插件' }).click()
  const uninstall = page.getByRole('dialog', { name: '卸载插件' })
  await expect(uninstall).toContainText('用户维度 · v1')
  await uninstall.getByRole('button', { name: '确认卸载' }).click()
  await expect(main.getByText('未安装', { exact: true })).toBeVisible()
})
