import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough, Readable } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
import { GitSkillCredentialRejected, GitSkillUnavailable, ManagedSkillGit, probeManagedRemote } from '../src/modules/managed-skills/git-repository.js'

const mocks = vi.hoisted(() => ({ spawn: vi.fn(), request: vi.fn() }))
vi.mock('node:child_process', () => ({ spawn: mocks.spawn }))
vi.mock('node:https', () => ({ request: mocks.request }))

const remote = 'https://git.example.org/team/private.git'
const credential = { username: 'service', token: randomUUID() }
const authorization = 'Basic ' + Buffer.from(credential.username + ':' + credential.token).toString('base64')

function fakeGit(status = 0, error = authorization, output = '') {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() })
  setImmediate(() => {
    if (output) child.stdout.write(output)
    if (status) child.stderr.write(error)
    child.emit('close', status)
  })
  return child
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

it('isolates anonymous read probes from inherited settings and repository configuration', async () => {
  for (const name of ['GIT_CONFIG_VALUE_0', 'GIT_CONFIG_COUNT', 'GIT_TRACE_CURL', 'GIT_ASKPASS', 'GIT_DIR', 'PRIVATE_TOKEN', 'HTTPS_PROXY']) {
    vi.stubEnv(name, 'unrelated')
  }
  mocks.spawn.mockImplementation(() => fakeGit())
  await probeManagedRemote(remote)
  const [, args, options] = mocks.spawn.mock.calls[0]!
  expect(args).toEqual(expect.arrayContaining(['ls-remote', 'credential.helper=', 'http.followRedirects=false', remote]))
  expect(options.cwd).toBe('/')
  expect(options.env).toMatchObject({ PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    HOME: '/dev/null', GIT_TERMINAL_PROMPT: '0' })
  expect(Object.values(options.env)).not.toContain('unrelated')
  expect(options.env.GIT_CONFIG_VALUE_0).toBeUndefined()
})

it('scopes authentication only to the configured remote for probes and fetches', async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), 'managed-auth-'))
  mocks.spawn.mockImplementation((_bin: string, args: string[]) => fakeGit(args.includes('fetch') ? 1 : 0))
  try {
    await probeManagedRemote(remote, credential)
    const git = new ManagedSkillGit({ remote, workspaceRoot, credential })
    await expect(git.read('draft/shared', 'skills/author/notes')).rejects.toThrow(new GitSkillUnavailable().message)
    expect(mocks.spawn).toHaveBeenCalledTimes(3)
    for (const [, args, { env }] of mocks.spawn.mock.calls) {
      expect(args.join(' ')).not.toContain(credential.token)
      expect(args.join(' ')).not.toContain(authorization)
      expect(Object.values(env)).not.toContain(credential.token)
      if (args.includes('init')) expect(env.GIT_CONFIG_COUNT).toBeUndefined()
      else expect(env).toMatchObject({ GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.' + remote + '.extraHeader',
        GIT_CONFIG_VALUE_0: 'Authorization: ' + authorization })
    }
  } finally { await rm(workspaceRoot, { recursive: true, force: true }) }
})

it.each([
  ['fatal: Authentication failed for', true],
  ['fatal: unable to access: The requested URL returned error: 401', true],
  ['fatal: unable to access: The requested URL returned error: 403', true],
  ["fatal: could not read Username for 'https://example.org': terminal prompts disabled", true],
  ['fatal: unable to access: The requested URL returned error: 503', false],
  ['fatal: unable to access: Could not resolve host', false],
  ['fatal: repository not found', false],
])('distinguishes credential rejection from transport failures without exposing diagnostics (%s)', async (detail, denied) => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), 'managed-auth-'))
  mocks.spawn.mockImplementation((_bin: string, args: string[]) =>
    fakeGit(args.includes('fetch') ? 128 : 0, detail + ' ' + authorization))
  try {
    const git = new ManagedSkillGit({ remote, workspaceRoot, credential })
    expect(git.remote).toBe(remote)
    const error = await git.publish('draft/shared', 'skills/author/notes', 'a'.repeat(40), 'skills/notes', null, 'Publish')
      .catch(error => error)
    expect(error).toBeInstanceOf(GitSkillUnavailable)
    expect(error instanceof GitSkillCredentialRejected).toBe(denied)
    expect(error.message).not.toContain(detail)
    expect(error.stack).not.toContain(authorization)
    expect(JSON.stringify(error)).not.toContain(authorization)
  } finally { await rm(workspaceRoot, { recursive: true, force: true }) }
})

it('distinguishes an expected anonymous denial from a rejected authenticated publication push', async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), 'managed-push-'))
  const oid = 'a'.repeat(40)
  const draftPath = 'skills/author/notes'
  const beforePush = vi.fn(async () => {})
  mocks.spawn.mockImplementation((_bin: string, args: string[]) => {
    if (args.includes('ls-remote')) return fakeGit(128, 'The requested URL returned error: 401')
    if (args.includes('push')) return fakeGit(128, 'The requested URL returned error: 403 ' + authorization)
    if (args.includes('fetch') && args.at(-1)?.includes('market/shared')) {
      return fakeGit(128, "fatal: couldn't find remote ref refs/heads/market/shared")
    }
    if (args.includes('ls-tree') && args.includes('--literal-pathspecs')) {
      return fakeGit(0, '', '040000 tree ' + oid + '\t' + draftPath + '\0')
    }
    if (['rev-parse', 'mktree', 'commit-tree'].some(command => args.includes(command))) return fakeGit(0, '', oid)
    return fakeGit()
  })
  try {
    const git = new ManagedSkillGit({ remote, workspaceRoot, credential })
    await expect(git.publish('draft/shared', draftPath, oid, 'skills/notes', null, 'Publish', beforePush))
      .rejects.toBeInstanceOf(GitSkillCredentialRejected)
    expect(beforePush).toHaveBeenCalledTimes(1)
  } finally { await rm(workspaceRoot, { recursive: true, force: true }) }
})

it('does not perform managed operations anonymously or send credentials to local paths', async () => {
  expect(() => new ManagedSkillGit({ remote, workspaceRoot: tmpdir() })).toThrow(GitSkillUnavailable)
  await expect(probeManagedRemote('/tmp/no-secret', credential)).rejects.toBeInstanceOf(GitSkillUnavailable)
  await expect(probeManagedRemote(remote, undefined, 'write')).rejects.toBeInstanceOf(GitSkillUnavailable)
  expect(mocks.spawn).not.toHaveBeenCalled()
  expect(mocks.request).not.toHaveBeenCalled()
})

const contentType = 'application/x-git-receive-pack-advertisement'
const advertisement = '001f# service=git-receive-pack\n0000'
const ref = '0'.repeat(40) + ' capabilities^{}\0report-status\n'
const body = advertisement + (4 + ref.length).toString(16).padStart(4, '0') + ref + '0000'

function receivePack(statusCode: number, type: string, responseBody: string) {
  mocks.spawn.mockImplementationOnce(() => fakeGit(128, "fatal: could not read Username for 'https://git.example.org': terminal prompts disabled"))
  mocks.request.mockImplementationOnce((_url, _options, callback) => {
    const response = Object.assign(Readable.from([Buffer.from(responseBody.slice(0, 8)), Buffer.from(responseBody.slice(8))]),
      { statusCode, headers: { 'content-type': type } })
    return Object.assign(new EventEmitter(), { end() { callback(response) } })
  })
}

it('checks the receive-pack service using only an authenticated GET without pushing refs', async () => {
  receivePack(200, contentType, body)
  await probeManagedRemote(remote, credential, 'write')
  expect(mocks.spawn).toHaveBeenCalledTimes(1)
  const [, args, { env }] = mocks.spawn.mock.calls[0]!
  expect(args).toContain('ls-remote')
  expect(env.GIT_CONFIG_VALUE_0).toBeUndefined()
  expect(mocks.request).toHaveBeenCalledTimes(1)
  const [url, options] = mocks.request.mock.calls[0]!
  expect(String(url)).toBe(remote + '/info/refs?service=git-receive-pack')
  expect(options).toMatchObject({ method: 'GET', headers: { Authorization: authorization }, signal: expect.any(AbortSignal) })
})

it.each([
  [302, contentType, body], [403, contentType, body], [200, 'text/html', body], [200, contentType, '<html>login</html>'],
  [200, contentType, advertisement + '000cERR nope'], [200, contentType, advertisement],
])('rejects redirects, denied, invalid and incomplete advertisements %#', async (statusCode, type, responseBody) => {
  receivePack(statusCode, type, responseBody)
  await expect(probeManagedRemote(remote, credential, 'write')).rejects.toThrow(new GitSkillUnavailable().message)
  expect(mocks.request).toHaveBeenCalledTimes(1)
})


it('refuses to verify writes on public repositories or indeterminate read failures', async () => {
  mocks.spawn.mockImplementationOnce(() => fakeGit())
  await expect(probeManagedRemote(remote, credential, 'write')).rejects.toMatchObject({ code: 'MARKET_GIT_PUBLIC_REPOSITORY' })
  mocks.spawn.mockImplementationOnce(() => fakeGit(128, 'fatal: connection refused'))
  await expect(probeManagedRemote(remote, credential, 'write')).rejects.toBeInstanceOf(GitSkillUnavailable)
  expect(mocks.request).not.toHaveBeenCalled()
})
