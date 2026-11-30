import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { codexAdapter } from './adapters/codex.js'
import { claudeAdapter } from './adapters/claude.js'
import { deepseekAdapter } from './adapters/deepseek.js'
import { createServer } from './http.js'

if (existsSync('.env')) process.loadEnvFile('.env')
const { env } = process
const directory = resolve(env.AGENT_DATA_DIR || '.agent-data')
const codexHome = resolve(env.CODEX_HOME || directory + '/codex')
if (!env.CODEX_HOME) mkdirSync(codexHome, { recursive: true, mode: 0o700 })
const command = env.CODEX_BINARY || 'codex'
const commonEnv = Object.fromEntries(
  ['PATH', 'HOME', 'USER', 'LOGNAME', 'TMPDIR', 'TEMP', 'TMP', 'SystemRoot', 'APPDATA', 'LOCALAPPDATA', 'USERPROFILE', 'LANG']
    .filter(key => env[key] !== undefined).map(key => [key, env[key]]),
)
const codexEnv = { ...commonEnv, CODEX_HOME: codexHome, OPENAI_API_KEY: env.OPENAI_API_KEY }

function codexAvailable() {
  try {
    execFileSync(command, ['login', 'status'], { timeout: 3_000, stdio: 'ignore', env: codexEnv })
    return true
  } catch {
    return false
  }
}

const providers = {
  codex: codexAdapter({ command, available: codexAvailable(), model: env.CODEX_MODEL, env: codexEnv }),
  claude: claudeAdapter({ apiKey: env.ANTHROPIC_API_KEY, model: env.CLAUDE_MODEL, env: commonEnv }),
  deepseek: deepseekAdapter({ apiKey: env.DEEPSEEK_API_KEY, model: env.DEEPSEEK_MODEL }),
}
const port = Number(env.PORT || 3000)
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT 必须在 1 至 65535 之间。')

const server = createServer({ directory, providers })
server.listen(port, '127.0.0.1', () => console.log('Agent Server  http://127.0.0.1:' + port))
