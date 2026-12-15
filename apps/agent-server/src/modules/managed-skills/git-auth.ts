import { request } from 'node:https'
import type { IncomingMessage } from 'node:http'
import type { MarketGitCredential } from '@agent-server/protocol'

export type GitAuthentication = { remote: string; credential: MarketGitCredential }

function authorization({ username, token }: MarketGitCredential) {
  return 'Basic ' + Buffer.from(username + ':' + token).toString('base64')
}

// Do not inherit Git configuration, helpers, traces, proxies or the service's other secrets.
export function gitEnvironment(auth?: GitAuthentication): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH, HOME: '/dev/null', XDG_CONFIG_HOME: '/dev/null', LC_ALL: 'C',
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_NO_REPLACE_OBJECTS: '1',
    GIT_AUTHOR_NAME: 'AI Coding Skills', GIT_AUTHOR_EMAIL: 'skills@agent-server.invalid',
    GIT_COMMITTER_NAME: 'AI Coding Skills', GIT_COMMITTER_EMAIL: 'skills@agent-server.invalid',
    ...(auth && {
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'http.' + auth.remote + '.extraHeader',
      GIT_CONFIG_VALUE_0: 'Authorization: ' + authorization(auth.credential),
    }),
  }
}

const service = 'git-receive-pack'
const mediaType = 'application/x-git-receive-pack-advertisement'
const prefix = '001f# service=git-receive-pack\n0000'

// Validate the service announcement and first advertised ref. Empty repositories
// advertise a zero object id with capabilities^{} instead of a real ref.
async function advertised(response: IncomingMessage) {
  const type = response.headers['content-type']?.split(';')[0]?.trim().toLowerCase()
  if (response.statusCode !== 200 || type !== mediaType) return false
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of response) {
    size += chunk.length
    if (size > 2 * 1024 * 1024) return false
    chunks.push(chunk)
  }
  const body = Buffer.concat(chunks)
  if (body.toString('latin1', 0, prefix.length) !== prefix || body.subarray(-4).toString('latin1') !== '0000') return false
  const length = body.toString('latin1', prefix.length, prefix.length + 4)
  if (!/^[0-9a-f]{4}$/i.test(length)) return false
  const end = prefix.length + Number.parseInt(length, 16)
  if (end > body.length - 4) return false
  const ref = body.toString('latin1', prefix.length + 4, end)
  return /^[0-9a-f]{40} (?:refs\/[^\0\n ]+|capabilities\^\{\}|HEAD)\0/.test(ref)
}

// Service discovery only. No updates or push requests are sent, even to an empty remote.
export function receivePackAvailable({ remote, credential }: GitAuthentication): Promise<boolean> {
  const endpoint = new URL(remote + '/info/refs?service=' + service)
  return new Promise((resolve, reject) => {
    const req = request(endpoint, {
      method: 'GET', agent: false, rejectUnauthorized: true, signal: AbortSignal.timeout(10_000),
      headers: { Authorization: authorization(credential), Accept: mediaType, 'User-Agent': 'git/agent-server' },
    }, response => {
      advertised(response).then(resolve, reject).finally(() => response.destroy())
    })
    req.once('error', reject)
    req.end()
  })
}
