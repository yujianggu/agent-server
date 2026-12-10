import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { databaseTarget, openDatabase } from '../apps/agent-server/src/adapters/persistence/database.ts'
import { seedOpenAiSkills } from '../apps/agent-server/src/adapters/persistence/seed-openai-skills.ts'
import { defaultDataDirectory } from '../apps/agent-server/src/auth-config.ts'

async function main() {
  const [workspaceId, ...extra] = process.argv.slice(2)
  if (!workspaceId || extra.length) throw new Error('用法：npm run market:seed-openai -- <工作区 ID>')
  const root = fileURLToPath(new URL('../', import.meta.url))
  const dataDir = resolve(root, process.env.AGENT_DATA_DIR ?? defaultDataDirectory(process.env.AGENT_AUTH_MODE ?? 'development', process.env.AGENT_PROVIDER ?? 'codex'))
  const options = { databaseUrl: process.env.DATABASE_URL, dataDir }
  const target = databaseTarget(options)
  if (target.engine === 'pglite') {
    if (!existsSync(join(dataDir, 'PG_VERSION'))) throw new Error('找不到已初始化的 PGlite 开发库，请核对 AGENT_DATA_DIR。')
    if (existsSync(join(dataDir, 'postmaster.pid'))) throw new Error('请先关闭使用此 PGlite 数据目录的服务，再执行导入。')
  }
  const database = await openDatabase(options)
  try {
    const result = await seedOpenAiSkills(database, workspaceId)
    console.log(JSON.stringify({ workspaceId, ...result }))
  } finally {
    await database.close()
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : 'OpenAI Skills 导入失败。')
  process.exitCode = 1
})
