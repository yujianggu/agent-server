import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { databaseTarget, openDatabase } from '../apps/agent-server/src/adapters/persistence/database.ts'
import { runtimeStorage } from '../apps/agent-server/src/auth-config.ts'

export async function runMarketSeed(seed) {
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
    const result = await seed(database)
    console.log(JSON.stringify(result))
  } finally {
    await database.close()
  }
}
