import { join } from 'node:path'
import { openDatabase } from '../../apps/agent-server/dist/adapters/persistence/database.js'
import { insertOfficialMarketSources } from '../../apps/agent-server/test/official-market-fixture.ts'
import { configureProjectRoot } from '../../apps/agent-server/dist/configure-project-root.js'

await configureProjectRoot(join(process.env.AGENT_E2E_DIR, 'workspace'), process.env)
const database = await openDatabase({ dataDir: process.env.AGENT_DATA_DIR })
try { await insertOfficialMarketSources(database) } finally { await database.close() }
await import('../../apps/agent-server/dist/main.js')
