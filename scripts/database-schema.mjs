import { renderDatabaseSchema } from '../apps/agent-server/schema/index.mjs'

try {
  process.stdout.write(renderDatabaseSchema(process.argv[2]))
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
}
