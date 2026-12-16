import type { Locator } from '@playwright/test'
import { expect, test, type Page } from './fixture'

async function observeSave(page: Page, editor: Locator) {
  // Allow local draft cleanup to finish before the returned file has been decoded.
  await page.evaluate(() => {
    const read = Blob.prototype.arrayBuffer
    Blob.prototype.arrayBuffer = async function() {
      await new Promise(resolve => setTimeout(resolve, 100))
      return read.call(this)
    }
  })
  return editor.evaluateHandle(element => {
    const section = element.closest('.skill-source-section')!
    const tree = section.querySelector('nav')!
    const main = element.closest('main')!
    const position = () => [main.scrollTop, tree.getBoundingClientRect().top, element.getBoundingClientRect().top]
    const before = position()
    const offsets = new Set<number>()
    const content = element.textContent
    let changed = false
    const observer = new MutationObserver(() => {
      if (element.textContent !== content) changed = true
      position().forEach((top, i) => offsets.add(top - before[i]!))
    })
    observer.observe(section, { childList: true, subtree: true, characterData: true })
    return () => {
      observer.disconnect()
      return { offsets: [...offsets], changed }
    }
  })
}

test('保存文件时目录和编辑区保持原位，快捷键保存后可以继续输入', async ({ page, request }) => {
  const id = 'steady-save'
  const created = await request.post('/api/v1/skills', { data: { id, name: '保存体验', summary: '保存文件时保持编辑位置。' } })
  await expect(created).toBeOK()
  await page.goto('/plugins?view=my-skills&skill=' + id)
  const main = page.getByRole('main')
  await main.getByRole('button', { name: '初始化 Skill' }).click()
  const editor = main.getByRole('textbox', { name: '文件内容' })
  const reader = main.getByRole('region', { name: '文档阅读区' })
  const notice = reader.getByRole('status').filter({ hasText: '保存成功' })
  for (const shortcut of [true, false]) {
    if (!shortcut) await page.reload()
    await page.setViewportSize({ width: shortcut ? 390 : 1280, height: shortcut ? 540 : 800 })
    const collapse = page.getByRole('button', { name: '收起二级菜单' })
    if (shortcut && await collapse.isVisible()) await collapse.click()
    const text = shortcut ? '快捷键保存的内容' : '点击保存的内容'
    await expect(editor).toBeEditable()
    await editor.fill(text)
    await expect(reader.getByText('草稿已暂存')).toBeVisible()
    if (shortcut) {
      await main.evaluate(node => { node.scrollTop = node.scrollHeight })
      expect(await main.evaluate(node => node.scrollTop)).toBeGreaterThan(0)
    }
    const check = await observeSave(page, editor)
    if (shortcut) await editor.press('ControlOrMeta+s')
    else await reader.getByRole('button', { name: '保存文件', exact: true }).click()
    await expect(reader.getByText('已保存', { exact: true })).toBeVisible()
    await expect(notice).toBeInViewport()
    const box = (await notice.boundingBox())!
    const panel = (await reader.locator('.skill-source-reader-body').boundingBox())!
    const code = (await reader.locator('.skill-code-editor').boundingBox())!
    expect(box.y).toBeGreaterThanOrEqual(panel.y)
    expect(box.y + box.height).toBeLessThanOrEqual(code.y)
    expect(Math.abs(box.x + box.width / 2 - panel.x - panel.width / 2)).toBeLessThan(1)
    await expect(notice).toHaveCSS('background-color', 'rgb(204, 251, 241)')
    await expect(notice).toHaveCSS('color', 'rgb(15, 118, 110)')
    if (shortcut) await expect(editor).toBeFocused()
    else await notice.getByRole('button', { name: '关闭提示' }).click()
    await expect(notice).toBeHidden()
    await expect(editor).toBeEditable()
    expect.soft(await check.evaluate(finish => finish())).toEqual({ offsets: [0], changed: false })
    await expect(editor).toHaveText(text)
    if (shortcut) {
      await expect(editor).toBeFocused()
      await page.keyboard.insertText('补充')
      await expect(editor).toHaveText(text + '补充')
      await expect(reader.getByText('草稿已暂存')).toBeVisible()
    }
  }
  await page.route('**/skills/steady-save/sources', route => route.abort(), { times: 1 })
  await editor.fill('保留未保存的内容')
  await reader.getByRole('button', { name: '保存文件', exact: true }).click()
  await expect(main.getByRole('alert')).toBeVisible()
  await expect(notice).toBeHidden()
  await expect(editor).toHaveText('保留未保存的内容')
})
