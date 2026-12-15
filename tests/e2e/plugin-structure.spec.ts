import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { expect, test } from './fixture'

test('作者可以在插件草稿中新建、定位和移除内置技能', async ({ page, request }) => {
  const id = 'package-' + randomUUID().slice(0, 8)
  const created = await request.post('/api/v1/plugins', { data: { id, name: id, summary: '验证插件目录' } })
  await expect(created).toBeOK()
  await page.goto('/plugins?view=my-plugins&plugin=' + id)
  const main = page.getByRole('main')
  await main.getByRole('button', { name: '初始化插件', exact: true }).click()
  const panel = main.getByRole('region', { name: '插件内容' })
  await expect(panel).toContainText('包含 1 个技能')
  await main.getByRole('button', { name: '新建技能', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '新建技能' })
  await dialog.getByLabel('技能代号').fill('extra')
  await dialog.getByLabel('技能说明').fill('完整引用源文件')
  await dialog.getByRole('button', { name: '添加到插件' }).click()
  await expect(dialog).toBeHidden()
  await expect(panel).toContainText('包含 2 个技能')
  const reader = main.getByRole('region', { name: '文档阅读区' })
  await expect(reader).toContainText('skills/extra/SKILL.md')
  await panel.getByRole('button', { name: id, exact: true }).click()
  await expect(reader).toContainText('skills/' + id + '/SKILL.md')
  await panel.getByRole('button', { name: '移除 extra', exact: true }).click()
  await page.getByRole('dialog', { name: '移除内置技能' }).getByRole('button', { name: '确认移除' }).click()
  await expect(panel).toContainText('包含 1 个技能')
  await page.reload()
  await expect(panel).toContainText('包含 1 个技能')
  await expect(panel.getByRole('button', { name: 'extra' })).toHaveCount(0)

  await panel.getByRole('button', { name: '导入技能包' }).click()
  const upload = page.getByRole('dialog', { name: '导入技能包' })
  await upload.getByLabel('技能 ZIP').setInputFiles(fileURLToPath(new URL('./skill-fixtures/meeting-notes.zip', import.meta.url)))
  await upload.getByRole('button', { name: '添加到插件' }).click()
  await expect(panel).toContainText('meeting-notes')
  await expect(panel).toContainText('暂不可安装')
  await expect(main.getByRole('button', { name: '安装插件', exact: true })).toBeDisabled()
})

test('从我的技能添加时复制已选版本的入口和资源，不读后续草稿', async ({ request, page }) => {
  const id = 'copy-' + randomUUID().slice(0, 8)
  const data = { id, name: id, summary: '复用我的技能' }
  const skill = await request.post('/api/v1/skills', { data })
  await expect(skill).toBeOK()
  const headers = { 'X-Skill-Id': (await skill.json()).data.workId }
  async function save(baseCommit: string | null, message: string) {
    const entry = `---\nname: ${id}\ndescription: 生成报告\n---\n\n${message} [模板](references/guide.md)`
    const response = await request.put('/api/v1/skills/' + id + '/sources', { headers, data: {
      baseCommit, directories: ['references'], files: [
        { path: 'SKILL.md', content: Buffer.from(entry).toString('base64') },
        { path: 'references/guide.md', content: Buffer.from(message).toString('base64') },
      ],
    } })
    await expect(response).toBeOK()
    return (await response.json()).data.commit as string
  }
  const commit = await save(null, '固定版本')
  const approval = { commit, scenario: '生成一份报告', result: '内容符合模板' }
  await expect(await request.put('/api/v1/skills/' + id + '/installation', { headers, data: { source: 'mine', approval } })).toBeOK()
  await save(commit, '新草稿')
  const plugin = 'demo-' + randomUUID().slice(0, 8)
  await expect(await request.post('/api/v1/plugins', { data: { ...data, id: plugin } })).toBeOK()
  await page.goto('/plugins?view=my-plugins&plugin=' + plugin)
  const main = page.getByRole('main')
  await main.getByRole('button', { name: '初始化插件', exact: true }).click()
  await main.getByRole('button', { name: '从我的技能添加' }).click()
  const picker = page.getByRole('dialog', { name: '从我的技能添加' })
  await picker.getByLabel('我的技能', { exact: true }).selectOption(id)
  await picker.getByLabel('源文件版本').selectOption({ label: 'v1' })
  await picker.getByRole('button', { name: '添加到插件' }).click()
  await expect(picker).toBeHidden()
  const reader = main.getByRole('region', { name: '文档阅读区' })
  await expect(reader).toContainText('固定版本')
  await reader.getByRole('button', { name: '预览' }).click()
  await reader.getByRole('button', { name: '模板' }).click()
  await expect(reader).toContainText('references/guide.md')
  await expect(reader).toContainText('固定版本')
})
