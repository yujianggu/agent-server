import { resolve } from 'node:path'
import { expect, test } from './fixture'

test('技能异常随事件送达、刷新保留，恢复后继续聊天，明确点名失败时可以重试', async ({ page }) => {
  const { openStore } = await import('../../apps/agent-server/dist/adapters/persistence/index.js')
  const { MockProvider } = await import('../../apps/agent-server/dist/adapters/providers/mock.js')
  const { ProviderFailure } = await import('../../apps/agent-server/dist/modules/turns/ports/turn-provider.js')
  const { createAgentServer } = await import('../../apps/agent-server/dist/server.js')
  const actor = { userId: 'notice-reader' }
  const store = await openStore({})
  const mock = new MockProvider({ delayMs: 10 })
  let resume!: () => void
  const subscribed = new Promise<void>(resolve => { resume = resolve })
  const app = createAgentServer({
    store, identity: () => actor, pollMs: 25,
    webRoot: process.env.AGENT_E2E_DIR ? resolve(process.env.AGENT_E2E_DIR, 'web') : resolve('apps/web/dist'),
    provider: {
      async run(input) {
        // The initial detail response has already arrived. The first warning must travel over SSE.
        await subscribed
        const explicit = input.text === '$report'
        const recovered = input.text === '继续'
        await input.skillNotice?.({ state: recovered ? 'recovered' : 'unavailable', version: 2, skillCode: 'report',
          retryCount: 1, errorCode: 'SKILL_SOURCE_INVALID', notify: true })
        if (explicit) throw new ProviderFailure('SKILL_EXPLICIT_UNAVAILABLE')
        await mock.run(input)
      },
    },
  })
  try {
    await store.ensureLocalActor(actor)
    const origin = await app.start(0)
    await page.goto(origin + '/chat')
    const request = page.waitForRequest(/\/events\?after=/)
    const send = async (name: string, text: string) => {
      await page.getByRole('textbox', { name }).fill(text)
      await page.getByRole('button', { name: '发送', exact: true }).click()
    }
    await send('输入工作任务', '生成报表')
    await request
    const warning = page.getByText('技能 $report（v2）暂时不可用，本轮已跳过。')
    await expect(warning).toHaveCount(0)
    resume()
    await expect(warning).toBeVisible()
    await expect(page.getByRole('article', { name: 'Codex 回复' })).toContainText('这是本地模拟回复')
    await expect(page.getByRole('button', { name: '重试本轮' })).toHaveCount(0)
    await page.reload()
    await expect(warning).toBeVisible()
    await send('输入消息', '继续')
    await expect(page.getByText('技能 $report（v2）已恢复。')).toBeVisible()
    await expect(page.getByRole('article', { name: 'Codex 回复' }).last()).toContainText('这是本地模拟回复')
    await send('输入消息', '$report')
    await expect(page.getByText(/你点名的技能暂时不可用/)).toBeVisible()
    await expect(page.getByRole('button', { name: '重试本轮' })).toBeEnabled()
    await expect(page.getByRole('article', { name: 'Codex 回复' })).toHaveCount(2)
  } finally {
    resume()
    await app.close()
  }
})
