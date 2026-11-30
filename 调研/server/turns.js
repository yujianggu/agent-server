import { randomUUID } from 'node:crypto'
import { ProviderError } from './adapters/errors.js'
import { publicChat } from './store.js'

const incompleteMessage = '连接已中断，请重新发送消息。'

export function recoverChat(chat) {
  if (chat.messages.at(-1)?.status !== 'generating') return chat
  return {
    ...chat,
    messages: [
      ...chat.messages.slice(0, -1),
      { ...chat.messages.at(-1), status: 'failed', error: incompleteMessage },
    ],
  }
}

function getContext(messages) {
  return messages.flatMap((message, index) => {
    if (message.role === 'user' && messages[index + 1]?.status !== 'completed') return []
    if (message.role === 'assistant' && message.status !== 'completed') return []
    return [{ role: message.role, content: message.content }]
  })
}

export async function runTurn({ chat, content, adapter, store, active, response, timeoutMs }) {
  const controller = new AbortController()
  const user = { id: randomUUID(), role: 'user', content }
  const assistant = { id: randomUUID(), role: 'assistant', content: '', status: 'generating' }
  const messages = [...chat.messages, user, assistant]
  const current = store.save({
    ...chat, messages, updatedAt: new Date().toISOString(),
    title: chat.messages.length ? chat.title : Array.from(content.replace(/\s+/g, ' ')).slice(0, 44).join(''),
  })
  active.set(chat.id, { controller, id: assistant.id })
  const timeout = setTimeout(() => controller.abort('timeout'), timeoutMs)
  function disconnect() {
    if (!response.writableEnded) controller.abort('disconnect')
  }
  response.once('close', disconnect)

  function send(event) {
    if (!response.destroyed) response.write('data: ' + JSON.stringify(event) + '\n\n')
  }
  response.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'X-Accel-Buffering': 'no',
  })
  send({ type: 'start', chat: publicChat(current) })

  let reply = ''
  let result
  let failure
  try {
    result = await adapter.run({
      prompt: content,
      messages: [...getContext(chat.messages), { role: 'user', content }],
      cwd: store.workspace(chat.id),
      sessionId: chat.sessionId,
      signal: controller.signal,
      onDelta(text) {
        if (!text || controller.signal.aborted) return
        if (reply.length + text.length > 1_000_000) {
          controller.abort('size')
          return
        }
        reply += text
        send({ type: 'delta', text })
      },
    })
    if (!reply.trim() && !controller.signal.aborted && result?.status !== 'stopped') {
      failure = '后端没有返回可显示的回复。'
    }
  } catch (error) {
    failure = error instanceof ProviderError ? error.message : '后端调用失败。请检查服务配置后重试。'
  } finally {
    clearTimeout(timeout)
    response.off('close', disconnect)
  }

  if (controller.signal.reason === 'timeout') failure = '生成超时，请重试。'
  if (controller.signal.reason === 'size') failure = '回复超出长度上限。'
  const stopped = ['user', 'disconnect'].includes(controller.signal.reason) || result?.status === 'stopped'
  const status = failure && !['user', 'disconnect'].includes(controller.signal.reason) ? 'failed' : stopped ? 'stopped' : 'completed'
  try {
    const finished = {
      ...assistant, content: reply, status,
      ...(status === 'failed' ? { error: failure } : {}),
    }
    const updated = store.save({
      ...current,
      sessionId: result?.sessionId ?? chat.sessionId,
      updatedAt: new Date().toISOString(),
      messages: [...messages.slice(0, -1), finished],
    })
    send({ type: 'end', chat: publicChat(updated) })
    response.end()
  } finally {
    active.delete(chat.id)
  }
}
