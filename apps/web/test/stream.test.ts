import { describe, expect, it, vi } from 'vitest'
import { openEventStream, parseEventStream } from '../src/api/stream'

function streamed(...parts: Uint8Array[]) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const part of parts) controller.enqueue(part)
      controller.close()
    },
  })
}

describe('conversation stream', () => {
  it('decodes split UTF-8, CRLF, heartbeat comments and multiline event data', async () => {
    const encoded = new TextEncoder().encode(': ping\r\n\r\nid: 1\r\nevent: message.delta\r\ndata: {"text":\r\ndata: "你好"}\r\n\r\n')
    const split = encoded.indexOf(0xe4) + 1
    const frames = []
    for await (const frame of parseEventStream(streamed(encoded.slice(0, split), encoded.slice(split)))) {
      frames.push(frame)
    }
    expect(frames).toEqual([{ id: '1', event: 'message.delta', data: '{"text":\n"你好"}' }])
  })

  it('discards incomplete final frames and supports bare carriage returns', async () => {
    const encoded = new TextEncoder().encode('data: first\r\rdata: second\n')
    const frames = []
    for await (const frame of parseEventStream(streamed(encoded))) frames.push(frame)
    expect(frames.map((frame) => frame.data)).toEqual(['first'])
  })

  it('releases a stream that stops sending both updates and heartbeats', async () => {
    vi.useFakeTimers()
    const cancel = vi.fn()
    try {
      const frames = parseEventStream(new ReadableStream<Uint8Array>({ cancel }))
      const reading = expect(frames.next()).rejects.toMatchObject({ code: 'STREAM_TIMEOUT' })
      await vi.advanceTimersByTimeAsync(45_000)
      await reading
      expect(cancel).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

  it('returns a cursor-expired error from the HTTP envelope', async () => {
    const fetcher = async () => new Response(JSON.stringify({
      success: false,
      error: { code: 'CURSOR_EXPIRED', message: '过期', requestId: 'id' },
    }), { status: 410 })
    await expect(openEventStream('conv', 10, new AbortController().signal, fetcher)).rejects.toMatchObject({
      code: 'CURSOR_EXPIRED',
      status: 410,
    })
  })
})
