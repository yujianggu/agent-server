import { readFile } from 'node:fs/promises'
import { expect, test } from './fixture'

test('受管插件可初始化、编辑、试跑、安装和上架同一个版本', async ({ page, request }) => {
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
  await create.getByLabel('插件名称').fill(name)
  await create.getByLabel('插件代号').fill(id)
  await create.getByLabel('插件说明').fill('将工作记录整理成周报。')
  await create.getByRole('button', { name: '保存插件' }).click()
  await expect(main.getByRole('heading', { name, exact: true })).toBeVisible()
  await expect(main.getByRole('button', { name: '安装插件', exact: true })).toBeDisabled()
  // Finish the initialization reload during the next save, then hold its follow-up reload.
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
  const initialized = waitForSourceSave()
  await main.getByRole('button', { name: '初始化插件' }).click()
  expect((await initialized).status()).toBe(200)
  const source = main.getByRole('region', { name: '文档阅读区' })
  const editor = source.getByRole('textbox', { name: '文件内容' })
  await expect(editor).toContainText('"version": "1.0.0"')
  const manifest = { name: id, description: '将工作记录整理成周报。', version: '1.2.0', skills: './skills/' }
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

  await main.getByRole('button', { name: '生成可用版本' }).click()
  releaseEdited()
  const version = page.getByRole('dialog', { name: '生成可用版本' })
  const downloading = page.waitForEvent('download')
  await version.getByRole('button', { name: '下载试跑包' }).click()
  const download = await downloading
  const zip = { name: download.suggestedFilename(), mimeType: 'application/zip', buffer: await readFile(await download.path()) }
  expect(zip.name).toContain('-' + saved.commit.slice(0, 12) + '.zip')
  await version.getByLabel('代表性试跑场景').fill('根据三条工作记录生成周报。')
  await version.getByLabel('试跑结果').fill('周报中的事项都能追溯到记录。')
  await version.getByLabel('我确认该版本试跑通过').check()
  await version.getByRole('button', { name: '生成版本', exact: true }).click()
  await expect(version).toBeHidden()
  const sourceVersion = main.getByLabel('源文件版本')
  await sourceVersion.selectOption({ label: '1.2.0' })
  await expect(main.getByRole('button', { name: '保存文件', exact: true })).toHaveCount(0)

  await main.getByRole('button', { name: '安装插件', exact: true }).click()
  const install = page.getByRole('dialog', { name: '安装插件' })
  await expect(install.getByLabel('可用版本').locator('option:checked')).toHaveText('1.2.0')
  await install.getByRole('button', { name: '确认安装' }).click()
  await expect(main.getByText('已安装 1.2.0', { exact: true })).toBeVisible()

  await main.locator('summary[aria-label="更多操作"]').click()
  await main.getByRole('button', { name: '上架到市场' }).click()
  const publish = page.getByRole('dialog', { name: '上架到市场' })
  await publish.getByLabel('分类').fill('业务协作')
  await publish.getByRole('button', { name: '发布到市场' }).click()
  await expect(main.getByText('市场 1.2.0', { exact: true })).toBeVisible()
  await page.reload()
  await expect(main.getByText('市场 1.2.0', { exact: true })).toBeVisible()
  await expect(main.getByText('已安装 1.2.0', { exact: true })).toBeVisible()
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
  const upload = main.getByLabel('选择插件 ZIP 压缩包')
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

  await expect(await request.delete(`${endpoint}/publication`, { maxRetries: 1 })).toBeOK()
  await expect(await request.delete(`${endpoint}/installation`, { maxRetries: 1 })).toBeOK()
})
