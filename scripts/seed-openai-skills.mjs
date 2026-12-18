import { seedOpenAiSkills } from '../apps/agent-server/src/adapters/persistence/seed-openai-skills.ts'
import { runMarketSeed } from './seed-market.mjs'

async function main() {
  if (process.argv.length > 2) throw new Error('用法：npm run market:seed-openai')
  await runMarketSeed(seedOpenAiSkills)
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : 'OpenAI Skills 导入失败。')
  process.exitCode = 1
})
