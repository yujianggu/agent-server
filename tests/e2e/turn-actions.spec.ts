import { expect, test } from './fixture'

test('回合结束后可以复制回复和提交、修改或撤销反馈', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto('/chat')
  const prompt = '保留 **Markdown** 格式'
  await page.getByRole('textbox', { name: '输入工作任务' }).fill(prompt)
  await page.getByRole('button', { name: '发送', exact: true }).click()
  await expect(page).toHaveURL(/\/c\/[\w-]+$/)

  const answer = page.getByRole('article', { name: 'Codex 回复' }).last()
  const copy = answer.getByRole('button', { name: '复制回复' })
  const feedback = answer.getByRole('button', { name: '回复反馈' })
  await expect(answer).toBeVisible()
  if (await page.getByRole('button', { name: '停止生成', exact: true }).isVisible()) {
    await expect(copy).toHaveCount(0)
    await expect(feedback).toHaveCount(0)
  }

  await expect(page.getByRole('button', { name: '停止生成', exact: true })).toBeHidden()
  await copy.click()
  await expect(answer.getByRole('button', { name: '已复制回复' })).toBeVisible()
  const response = await page.request.get(page.url().replace('/c/', '/api/v1/conversations/'))
  const { data: { messages } } = await response.json()
  const reply = messages.find((message: { role: string; text: string }) => message.role === 'assistant')
  expect(reply.text).toContain(prompt)
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(reply.text)

  await feedback.click()
  await answer.getByRole('button', { name: '有帮助', exact: true }).click()
  await expect(feedback).toHaveAttribute('data-feedback', 'helpful')

  await page.reload()
  await expect(feedback).toHaveAttribute('data-feedback', 'helpful')
  await feedback.click()
  await expect(answer.getByRole('button', { name: '有帮助', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await answer.getByRole('button', { name: '没帮助', exact: true }).click()
  await expect(feedback).toHaveAttribute('data-feedback', 'unhelpful')
  await feedback.click()
  await answer.getByRole('button', { name: '没帮助', exact: true }).click()
  await expect(feedback).not.toHaveAttribute('data-feedback', 'unhelpful')
  await page.reload()
  await expect(feedback).not.toHaveAttribute('data-feedback', /.+/)
})

test('加载较早回复时保留服务端刚更新的反馈', async ({ page }) => {
  await page.goto('/chat')
  await page.getByRole('textbox', { name: '输入工作任务' }).fill('第一回合')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  await expect(page).toHaveURL(/\/c\/[\w-]+$/)

  const feedback = page.getByRole('button', { name: '回复反馈' })
  await expect(feedback).toHaveCount(1)
  await page.getByRole('textbox', { name: '输入消息' }).fill('继续下一回合')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  await expect(feedback).toHaveCount(2)

  const apiUrl = page.url().replace('/c/', '/api/v1/conversations/')
  const { data: { turns: [first, latest] } } = await (await page.request.get(apiUrl)).json()
  await page.route(apiUrl, (route) => route.continue({ url: apiUrl + '?limit=2' }))
  await page.reload()
  const older = page.getByRole('button', { name: '加载更早消息' })
  await expect(older).toBeVisible()
  await expect(feedback).toHaveCount(1)

  let release!: () => void
  const paused = new Promise<void>((resolve) => { release = resolve })
  let captured!: () => void
  const olderPageReady = new Promise<void>((resolve) => { captured = resolve })
  await page.route(apiUrl + '/messages?**', async (route) => {
    const snapshot = await route.fetch()
    captured()
    await paused
    await route.fulfill({ response: snapshot })
  })
  try {
    await older.click()
    await olderPageReady
    expect((await page.request.patch(apiUrl + `/turns/${first.id}/feedback`, { data: { feedback: 'helpful' } })).ok()).toBe(true)
    expect((await page.request.patch(apiUrl + `/turns/${latest.id}/feedback`, { data: { feedback: 'unhelpful' } })).ok()).toBe(true)
    // This event confirms that the stream has already delivered the older turn’s feedback.
    await expect(feedback.last()).toHaveAttribute('data-feedback', 'unhelpful')
  } finally {
    release()
  }

  await expect(feedback).toHaveCount(2)
  await expect(feedback.first()).toHaveAttribute('data-feedback', 'helpful')
  await expect(feedback.last()).toHaveAttribute('data-feedback', 'unhelpful')
})
