import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { expect, it, vi } from 'vitest'
import { CodexConnection } from '../src/adapters/providers/codex/connection.js'

const mib = 1024 * 1024

function fixture() {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const kill = vi.fn()
  const child = Object.assign(new EventEmitter(), { stdin, stdout, kill })
  const connection = new CodexConnection(child as unknown as ConstructorParameters<typeof CodexConnection>[0], 2_000)
  const request = (method: string) => {
    const result = connection.request(method, {})
    const { id } = JSON.parse(stdin.read().toString())
    return { id, result }
  }
  return { connection, kill, stdout, request }
}

it.each(['skills/list', 'thread/turns/list'])('accepts a large %s reply split inside UTF-8 code points', async method => {
  const { stdout, request, connection } = fixture()
  const { id, result } = request(method)
  const text = '技'.repeat(mib)
  const line = Buffer.from(JSON.stringify({ id, result: { text } }) + '\r\n')
  for (let start = 0; start < line.length; start += 65_536) stdout.write(line.subarray(start, start + 65_536))
  expect((await result).text).toBe(text)
  expect(connection.closed).toBe(false)
})

it.each([['skills/list', 8], ['thread/turns/list', 8], ['config/read', 2]] as const)(
  'rejects only the oversized %s reply before its newline and resumes in the same chunk', async (method, limit) => {
    const { stdout, request, connection, kill } = fixture()
    const { inbox } = connection.listen('active')
    const large = request(method)
    const other = request('skills/list')
    const rejected = expect(large.result).rejects.toMatchObject({ reason: 'oversized' })
    const accepted = expect(other.result).resolves.toEqual({ ok: true })
    stdout.write('{"i')
    stdout.write('d":' + large.id + ',"result":{"nested":{"id":' + other.id + '},"body":"')
    const block = Buffer.alloc(64 * 1024, 'x')
    for (let i = 0; i < 16 * limit; i++) stdout.write(block)
    await rejected
    stdout.write(block)
    stdout.write('"}}\n' + JSON.stringify({ id: other.id, result: { ok: true } }) +
      '\n{"method":"turn/completed","params":{"threadId":"active"}}\n')
    await accepted
    expect((await inbox.next()).method).toBe('turn/completed')
    expect(kill).not.toHaveBeenCalled()
    expect(connection.closed).toBe(false)
  })

it('does not parse nested ids as RPC responses when skipping oversized tool events', async () => {
  const { stdout, request, connection } = fixture()
  const { id, result } = request('config/read')
  stdout.write(JSON.stringify({ method: 'item/completed', params: {
    item: { type: 'dynamicToolCall', id, result: { value: 'x'.repeat(3 * mib) } },
  } }) + '\n' + JSON.stringify({ id, result: { ok: true } }) + '\n')
  await expect(result).resolves.toEqual({ ok: true })
  expect(connection.closed).toBe(false)
})
