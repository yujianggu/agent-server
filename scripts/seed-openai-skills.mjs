import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { databaseTarget, openDatabase } from '../apps/agent-server/src/adapters/persistence/database.ts'
import { seedOpenAiSkills } from '../apps/agent-server/src/adapters/persistence/seed-openai-skills.ts'
import { runtimeStorage } from '../apps/agent-server/src/auth-config.ts'

async function main() {
  if (process.argv.length > 2) throw new Error('用法：npm run market:seed-openai')
  const root = fileURLToPath(new URL('../', import.meta.url))
  const options = runtimeStorage(root, process.env)
  const { dataDir } = options
  const target = databaseTarget(options)
  if (target.engine === 'pglite') {
    if (!existsSync(join(dataDir, 'PG_VERSION'))) throw new Error('找不到已初始化的 PGlite 开发库，请核对 AGENT_DATA_DIR。')
    if (existsSync(join(dataDir, 'postmaster.pid'))) throw new Error('请先关闭使用此 PGlite 数据目录的服务，再执行导入。')
  }
  const database = await openDatabase(options)
  try {
    const result = await seedOpenAiSkills(database)
    console.log(JSON.stringify(result))
  } finally {
    await database.close()
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : 'OpenAI Skills 导入失败。')
  process.exitCode = 1
})
