import { readFile, stat } from 'node:fs/promises'
import { parsePluginCatalog, seedPlugins } from '../apps/agent-server/src/adapters/persistence/seed-plugins.ts'
import { runMarketSeed } from './seed-market.mjs'

async function main() {
  const [, , file] = process.argv
  if (!file || process.argv.length !== 3) throw new Error('用法：npm run market:seed-plugins -- <插件快照.json>')
  const info = await stat(file)
  if (!info.isFile() || info.size > 4 * 1024 * 1024) throw new Error('请选择不超过 4 MiB 的插件快照文件。')
  const catalog = parsePluginCatalog(JSON.parse(await readFile(file, 'utf8')))
  await runMarketSeed(database => seedPlugins(database, catalog))
}

main().catch(error => {
  console.error(error instanceof SyntaxError ? '插件快照不是有效的 JSON 文件。'
    : error instanceof Error ? error.message : '插件快照导入失败。')
  process.exitCode = 1
})
