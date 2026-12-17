import { randomBytes, randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Database } from '../src/adapters/persistence/database.js'
import { sealMarketCredential } from '../src/adapters/persistence/market-credentials.js'

export function fixtureGitPath(root: string) {
  // Map only our synthetic test host. Production Git ignores inherited helpers and URL rewrites.
  const bin = join(root, 'fixture-bin')
  mkdirSync(bin, { mode: 0o700, recursive: true })
  writeFileSync(join(bin, 'git'), `#!/bin/bash
set -eu
PATH="\${PATH#*:}"
root="\${0%/*}/.."
args=()
for arg in "$@"; do
  case "$arg" in
    protocol.file.allow=never) arg=protocol.file.allow=always ;;
    https://git.example.org/fixtures/*)
      if [[ "$arg" != */public.git && -z "\${GIT_CONFIG_VALUE_0:-}" && ! -f "$root/public-access" ]]; then
        echo "fatal: could not read Username for 'https://git.example.org': terminal prompts disabled" >&2
        exit 128
      fi
      if [[ " $* " == *" clone "* ]]; then
        args=("-c" "url.$root/.insteadOf=https://git.example.org/fixtures/" "\${args[@]}")
      else
        arg="$root/\${arg##*/}"
      fi
      ;;
    https://*) exit 1 ;;
  esac
  args+=("$arg")
done
unset GIT_CONFIG_COUNT GIT_CONFIG_KEY_0 GIT_CONFIG_VALUE_0
exec git "\${args[@]}"
`, { mode: 0o700 })
  return bin + ':' + process.env.PATH
}

export async function insertOfficialMarketSources(database: Database) {
  process.env.AGENT_MARKET_TOKEN_KEY ??= randomBytes(32).toString('base64url')
  await database.transaction(async tx => {
    for (const kind of ['skill', 'plugin'] as const) {
      const sourceCode = 'official-' + kind
      const repoUrl = 'https://git.example.org/fixtures/' + kind + 's'
      const ciphertext = sealMarketCredential({ sourceCode, kind, gitProvider: 'gitlab', repoUrl },
        { username: 'test-bot', token: randomUUID() })
      await tx.run(`INSERT INTO market_sources
        (source_code, kind, source_type, name, git_provider, repo_url, git_credential_ciphertext) VALUES
        ($1, $2, 'official', $3, 'gitlab', $4, $5) ON CONFLICT (source_code) DO NOTHING`,
      [sourceCode, kind, kind === 'skill' ? '官方技能' : '官方插件', repoUrl, ciphertext])
    }
  })
}
