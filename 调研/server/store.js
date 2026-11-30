import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const chatId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export function publicChat({ sessionId, ...chat }) {
  return chat
}

export function chatSummary({ id, title, provider, updatedAt }) {
  return { id, title, provider, updatedAt }
}

export function createStore(directory) {
  const chats = join(directory, 'chats')
  const workspaces = join(directory, 'workspaces')
  mkdirSync(chats, { recursive: true, mode: 0o700 })
  mkdirSync(workspaces, { recursive: true, mode: 0o700 })

  function get(id) {
    if (!chatId.test(id)) return null
    try {
      return JSON.parse(readFileSync(join(chats, id + '.json'), 'utf8'))
    } catch (error) {
      if (error.code === 'ENOENT') return null
      throw error
    }
  }

  function save(chat) {
    const path = join(chats, chat.id + '.json')
    writeFileSync(path + '.tmp', JSON.stringify(chat), { mode: 0o600 })
    renameSync(path + '.tmp', path)
    return chat
  }

  return {
    get,
    save,
    list(query = '') {
      return readdirSync(chats).filter(name => name.endsWith('.json'))
        .map(name => get(name.slice(0, -5))).filter(Boolean)
        .filter(chat => !query || chat.title.toLowerCase().includes(query)
          || chat.messages.some(message => message.content.toLowerCase().includes(query)))
        .map(chatSummary).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    },
    create(provider) {
      return save({
        id: randomUUID(), title: '新对话', provider, updatedAt: new Date().toISOString(), messages: [],
      })
    },
    remove(id) {
      unlinkSync(join(chats, id + '.json'))
    },
    workspace(id) {
      const cwd = join(workspaces, id)
      mkdirSync(cwd, { recursive: true, mode: 0o700 })
      return cwd
    },
  }
}
