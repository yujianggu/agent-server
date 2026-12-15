import { randomBytes } from 'node:crypto'
import { chmod, mkdtemp, readFile, rm, stat, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, test, vi } from 'vitest'
import { initializeMarketTokenKey, openMarketCredential, sealMarketCredential } from '../src/adapters/persistence/market-credentials.js'

const key = () => randomBytes(32).toString('base64url')
const source = { sourceCode: 'official', kind: 'skill', gitProvider: 'gitlab', repoUrl: 'https://git.example.org/org/skills' } as const
const credential = { username: 'repo-bot', token: key() }
afterEach(() => { vi.unstubAllEnvs() })

test('market credentials are randomized, authenticated and bound to a single source and repository', () => {
  vi.stubEnv('AGENT_MARKET_TOKEN_KEY', key())
  const sealed = sealMarketCredential(source, credential)
  expect(sealed).not.toContain(credential.token)
  expect(sealed).not.toContain(credential.username)
  expect(sealed).not.toBe(sealMarketCredential(source, credential))
  expect(openMarketCredential({ ...source, repoUrl: source.repoUrl + '.git' }, sealed)).toEqual(credential)
  for (const patch of [{ kind: 'plugin' as const }, { gitProvider: 'github' as const }, { sourceCode: 'other' }, { repoUrl: source.repoUrl + '2' }]) {
    expect(() => openMarketCredential({ ...source, ...patch }, sealed)).toThrow('MARKET_GIT_CREDENTIAL_INVALID')
  }
  for (const bad of ['invalid', sealed.slice(0, -8), sealed + '_']) {
    expect(() => openMarketCredential(source, bad)).toThrow('MARKET_GIT_CREDENTIAL_INVALID')
  }
  vi.stubEnv('AGENT_MARKET_TOKEN_KEY', key())
  expect(() => openMarketCredential(source, sealed)).toThrow('MARKET_GIT_CREDENTIAL_INVALID')
  expect(() => openMarketCredential(source, null)).toThrow('MARKET_GIT_CREDENTIAL_REQUIRED')
})

test('nonlocal servers never generate a fallback key and reject invalid configuration', async () => {
  vi.stubEnv('AGENT_MARKET_TOKEN_KEY', undefined)
  await initializeMarketTokenKey('unused', false)
  expect(() => sealMarketCredential(source, credential)).toThrow('MARKET_GIT_KEY_UNAVAILABLE')
  vi.stubEnv('AGENT_MARKET_TOKEN_KEY', 'wrong')
  await expect(initializeMarketTokenKey('unused', true)).rejects.toThrow('AGENT_MARKET_TOKEN_KEY')
})

test('local key survives restarts and is never read through symlinks or insecure permissions', async t => {
  vi.stubEnv('AGENT_MARKET_TOKEN_KEY', undefined)
  const root = await mkdtemp(join(tmpdir(), 'market-token-'))
  t.onTestFinished(() => rm(root, { recursive: true, force: true }))
  const dir = join(root, 'data')
  const path = dir + '.market-token-key'
  await initializeMarketTokenKey(dir, true)
  expect((await stat(path)).mode & 0o777).toBe(0o600)
  const sealed = sealMarketCredential(source, credential)
  expect(await readFile(path, 'utf8')).not.toContain(credential.token)
  await initializeMarketTokenKey(dir, true)
  expect(openMarketCredential(source, sealed)).toEqual(credential)
  await symlink(path, dir + '-link.market-token-key')
  await expect(initializeMarketTokenKey(dir + '-link', true)).rejects.toThrow()
  await chmod(path, 0o644)
  await expect(initializeMarketTokenKey(dir, true)).rejects.toThrow()
})
