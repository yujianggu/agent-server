import { expect, test, type Page } from './fixture'

const picker = (page: Page) => page.getByRole('combobox', { name: '选择模型' })
const send = (page: Page) => page.getByRole('button', { name: '发送', exact: true })

test('从后端读取模型，在新聊天和续聊时使用所选模型', async ({ page }) => {
  const options = page.waitForResponse(response => response.url().includes('/api/v1/home/options') && response.ok())
  await page.goto('/chat')
  const { data: catalog } = await (await options).json()
  expect(catalog.defaultModelId).toBe('mock-standard')
  await expect(page.getByText('模拟执行', { exact: true })).toBeVisible()
  const fast = catalog.models.find((model: { id: string }) => model.id === 'mock-fast')
  expect(fast).toBeDefined()
  await expect(picker(page)).toHaveValue('mock-standard')
  await expect(picker(page).getByRole('option', { name: fast.name })).toHaveCount(1)
  await picker(page).selectOption('mock-fast')

  await page.getByRole('textbox', { name: '输入工作任务' }).fill('使用模拟模型发起聊天')
  const first = page.waitForRequest(request => request.method() === 'POST' && request.url().endsWith('/api/v1/conversations'))
  await send(page).click()
  expect((await first).postDataJSON()).toMatchObject({ modelId: 'mock-fast' })
  await expect(page).toHaveURL(/\/c\/[\w-]+$/)
  await expect(picker(page)).toHaveValue('mock-fast')
  await expect(page.getByText('模拟执行', { exact: true })).toBeVisible()
  await expect(send(page)).toBeVisible()

  await page.reload()
  await expect(picker(page)).toHaveValue('mock-fast')
  await picker(page).selectOption('mock-standard')
  await page.getByRole('textbox', { name: '输入消息' }).fill('改用另一个模拟模型继续')
  const continuation = page.waitForRequest(request => request.method() === 'POST' && /\/api\/v1\/conversations\/[^/]+\/turns$/.test(request.url()))
  await send(page).click()
  expect((await continuation).postDataJSON()).toMatchObject({ modelId: 'mock-standard' })
  await expect(picker(page)).toHaveValue('mock-standard')
  await expect(page.getByRole('article', { name: '你的消息' }).last()).toHaveText('改用另一个模拟模型继续')
  await page.reload()
  await expect(picker(page)).toHaveValue('mock-standard')
})

test('聊天原模型失效后可以切换到后端提供的新模型', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 720 })
  await page.goto('/chat')
  await picker(page).selectOption('mock-fast')
  await page.getByRole('textbox', { name: '输入工作任务' }).fill('发起需要切换模型的聊天')
  await send(page).click()
  await expect(page).toHaveURL(/\/c\/[\w-]+$/)
  await expect(send(page)).toBeVisible()

  let hasModels = false
  await page.route('**/api/v1/home/options?*', async route => {
    const response = await route.fetch()
    const payload = await response.json()
    payload.data.models = hasModels ? [{ id: 'mock-standard', name: '由后端返回的较长模拟模型名称以检查窄屏显示' }] : []
    payload.data.defaultModelId = hasModels ? 'mock-standard' : undefined
    await route.fulfill({ response, json: payload })
  })
  await page.reload()
  await expect(page.getByRole('alert').filter({ hasText: '列表暂无可选模型' })).toBeVisible()
  hasModels = true
  await page.getByRole('button', { name: '刷新模型列表' }).click()
  await expect(picker(page)).toHaveValue('mock-fast')
  await expect(page.getByRole('alert').filter({ hasText: '模型已不可用' })).toBeVisible()
  await page.getByRole('textbox', { name: '输入消息' }).fill('改用仍可用的模型')
  await expect(send(page)).toBeDisabled()
  await picker(page).selectOption('mock-standard')
  await expect(picker(page)).toHaveValue('mock-standard')
  await expect(send(page)).toBeEnabled()
  const composer = await picker(page).boundingBox()
  expect(composer?.x).toBeGreaterThan(0)
  expect((composer?.x ?? 0) + (composer?.width ?? 0)).toBeLessThan(390)
})

test('本轮模型失效时刷新模型列表并提示更换模型', async ({ page }) => {
  await page.goto('/chat')
  await picker(page).selectOption('mock-fast')
  await page.getByRole('textbox', { name: '输入工作任务' }).fill('检查已选模型失效后的提示')
  await send(page).click()
  await expect(page).toHaveURL(/\/c\/[\w-]+$/)
  await expect(send(page)).toBeVisible()

  const conversationId = new URL(page.url()).pathname.split('/').at(-1)
  let catalogRequests = 0
  await page.route('**/api/v1/home/options?*', async route => {
    const refresh = ++catalogRequests > 1
    const response = await route.fetch()
    const payload = await response.json()
    if (refresh) payload.data.models = [{ id: 'mock-standard', name: '当前可用模型' }]
    await route.fulfill({ response, json: payload })
  })
  await page.route(`**/api/v1/conversations/${conversationId}`, async route => {
    const response = await route.fetch()
    const payload = await response.json()
    const latest = payload.data.turns.at(-1)
    payload.data.turns = [...payload.data.turns.slice(0, -1), {
      ...latest, status: 'failed', errorCode: 'MODEL_UNAVAILABLE', outcome: 'known',
    }]
    payload.data.activeTurn = null
    await route.fulfill({ response, json: payload })
  })
  await page.reload()
  await expect(page.getByRole('status').filter({ hasText: '请更换模型后重新发送消息' })).toBeVisible()
  await expect(page.getByRole('button', { name: '重试本轮' })).toHaveCount(0)
  await expect(picker(page).getByRole('option', { name: '当前可用模型' })).toHaveCount(1)
})
