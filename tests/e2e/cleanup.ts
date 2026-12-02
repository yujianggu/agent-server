import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, resolve } from 'node:path'

export default async function cleanup() {
  const cleanupDirectory = process.env.AGENT_E2E_DIR
  if (cleanupDirectory && dirname(resolve(cleanupDirectory)) === resolve(tmpdir()) && basename(cleanupDirectory).startsWith('agent-server-e2e-')) {
    await rm(cleanupDirectory, { recursive: true, force: true })
  }
}
