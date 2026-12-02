import { conversationEventSchema } from '@agent-server/protocol'
import { apiRoot, ApiError, readError, sessionHeaders, watchAuthentication } from './client'

const streamIdleLimit = 45_000

function readChunk(reader: ReadableStreamDefaultReader<Uint8Array>) {
  return new Promise<ReadableStreamReadResult<Uint8Array>>((resolve, reject) => {
    const timer = setTimeout(() => reject(new ApiError(504, 'STREAM_TIMEOUT', '会话更新连接超时')), streamIdleLimit)
    void reader.read().then(resolve, reject).finally(() => clearTimeout(timer))
  })
}

interface StreamFrame {
  id: string
  event: string
  data: string
}

export async function* parseEventStream(stream: ReadableStream<Uint8Array>): AsyncGenerator<StreamFrame> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  const data: string[] = []
  let buffer = ''
  let id = ''
  let event = 'message'
  let ended = false

  try {
    while (!ended) {
      const chunk = await readChunk(reader)
      ended = chunk.done
      buffer += decoder.decode(chunk.value, { stream: !ended })
      let lineStart = 0
      for (let index = 0; index < buffer.length; index++) {
        const character = buffer[index]
        if (character !== '\n' && character !== '\r') continue
        if (character === '\r' && index === buffer.length - 1 && !ended) break
        const line = buffer.slice(lineStart, index)
        if (character === '\r' && buffer[index + 1] === '\n') index++
        lineStart = index + 1
        if (!line) {
          if (data.length) yield { id, event, data: data.join('\n') }
          data.length = 0
          event = 'message'
          continue
        }
        if (line.startsWith(':')) continue
        const delimiter = line.indexOf(':')
        const field = delimiter === -1 ? line : line.slice(0, delimiter)
        const value = delimiter === -1 ? '' : line.slice(delimiter + 1).replace(/^ /, '')
        if (field === 'data') data.push(value)
        if (field === 'event') event = value || 'message'
        if (field === 'id' && !value.includes('\0')) id = value
      }
      buffer = buffer.slice(lineStart)
    }
  } finally {
    if (!ended) await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

export async function openEventStream(
  conversationId: string,
  after: number,
  signal: AbortSignal,
  fetchEventStream = fetch,
) {
  const path = '/conversations/' + encodeURIComponent(conversationId) + '/events?after=' + after
  const checkAuthentication = watchAuthentication(signal)
  const response = await fetchEventStream(apiRoot + path, {
    signal,
    credentials: 'same-origin',
    headers: sessionHeaders({ Accept: 'text/event-stream' }),
  })
  if (!response.ok) {
    const error = await readError(response)
    checkAuthentication(error)
    throw error
  }
  if (!response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) {
    throw new ApiError(502, 'INVALID_STREAM', '未能连接会话更新')
  }
  return validatedEvents(response.body)
}

async function* validatedEvents(body: ReadableStream<Uint8Array>) {
  for await (const frame of parseEventStream(body)) {
    const value = conversationEventSchema.parse(JSON.parse(frame.data))
    if (frame.event !== 'message' && frame.event !== value.type) {
      throw new ApiError(502, 'INVALID_STREAM', '会话更新格式无法读取')
    }
    yield value
  }
}
