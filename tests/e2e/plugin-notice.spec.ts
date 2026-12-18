import { resolve } from 'node:path'
import { expect, test } from './fixture'

test('插件仓库核验结果可在回复结束后送达，刷新保留，续聊显示恢复', async ({ page }, testInfo) => {
  const { openDatabase } = await import('../../apps/agent-server/dist/adapters/persistence/database.js')
  const { createMarketRuntime } = await import('../../apps/agent-server/dist/market-runtime.js')
  const { markResourceChange } = await import('../../apps/agent-server/dist/modules/managed-skills/resource-changes.js')
  const { MockProvider } = await import('../../apps/agent-server/dist/adapters/providers/mock.js')
  const { createAgentServer } = await import('../../apps/agent-server/dist/server.js')
  const actor = { userId: 'plugin-notice-reader' }
  const database = await openDatabase({})
  const runtime = createMarketRuntime(database, testInfo.outputPath('mirror'), {
    skill_repo_dir: testInfo.outputPath('skills'), plugin_repo_dir: testInfo.outputPath('plugins'),
  })
  const { store } = runtime
  let release!: () => void
  const delayed = new Promise<void>(resolve => { release = resolve })
  let first = true
  const pluginChanges = {
    async inspect() {
      if (!first) return
      first = false
      await delayed
      throw new Error('private checkout information')
    },
  }
  const app = createAgentServer({
    store, identity: () => actor, pollMs: 25, provider: new MockProvider({ delayMs: 10 }),
    managedPlugins: { ...runtime.managedPlugins, pluginChanges },
    webRoot: process.env.AGENT_E2E_DIR ? resolve(process.env.AGENT_E2E_DIR, 'web') : resolve('apps/web/dist'),
  })
  try {
    await store.ensureLocalActor(actor)
    await database.transaction(tx => markResourceChange(tx, actor.userId, 'plugin'))
    const origin = await app.start(0)
    await page.goto(origin + '/chat')
    const send = async (name: string, text: string) => {
      await page.getByRole('textbox', { name }).fill(text)
      await page.getByRole('button', { name: '发送', exact: true }).click()
    }
    await send('输入工作任务', '你好')
    await expect(page.getByRole('group', { name: '回复操作' })).toBeVisible()
    const warning = page.getByText('插件仓库核验失败，可继续聊天。')
    await expect(warning).toHaveCount(0)
    release()
    await expect(warning).toBeVisible()
    await expect(page.getByText('private checkout information')).toHaveCount(0)
    await page.reload()
    await expect(warning).toBeVisible()
    await send('输入消息', '继续')
    await expect(page.getByText('插件仓库核验已恢复。')).toBeVisible()
    await expect(page.getByRole('article', { name: 'Codex 回复' })).toHaveCount(2)
    await expect(warning).toHaveCount(1)
  } finally {
    release()
    await runtime.stopInstalledCheckouts()
    await app.close()
  }
})
