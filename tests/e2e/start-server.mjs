import { join } from 'node:path'
import { configureProjectRoot } from '../../apps/agent-server/dist/configure-project-root.js'

await configureProjectRoot(join(process.env.AGENT_E2E_DIR, 'workspace'), process.env)
await import('../../apps/agent-server/dist/main.js')
