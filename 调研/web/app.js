import { marked } from '/marked.js'
import DOMPurify from '/purify.js'
import { readEventData } from '/sse.js'

const $ = id => document.getElementById(id)
const draft = $('draft')
const transcript = $('transcript')
const messageList = $('messages')
const providerSelect = $('provider')
const mobile = matchMedia('(max-width: 760px)')
const drafts = new Map()
const streams = new Map()
let providers = []
let chats = []
let activeId = null
let chat = null
let pendingCreate = false
let selectedProvider = localStorage.getItem('agent-provider')
let routeVersion = 0
let toastTimer
let pollTimer
let action
let searchVersion = 0

async function request(path, method = 'GET', data) {
  const response = await fetch('/api/' + path, {
    method,
    ...(data === undefined ? {} : {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    }),
  })
  if (!response.ok) {
    const failure = await response.json().catch(() => ({}))
    throw new Error(failure.error || '服务暂时无法处理请求。')
  }
  return response
}

async function json(path, method, data) {
  return (await request(path, method, data)).json()
}

function toast(text) {
  clearTimeout(toastTimer)
  $('toast').textContent = text
  $('toast').hidden = false
  toastTimer = setTimeout(() => { $('toast').hidden = true }, 3500)
}

function setSidebar(open) {
  document.body.classList.toggle('mobile-open', mobile.matches && open)
  document.body.classList.toggle('sidebar-hidden', !mobile.matches && !open)
  $('open-sidebar').setAttribute('aria-expanded', String(open))
  $('scrim').hidden = !mobile.matches || !open
}

function updateHistory() {
  const historyList = $('history')
  if (!chats.length) {
    const note = document.createElement('p')
    note.textContent = '还没有对话'
    historyList.replaceChildren(note)
    return
  }
  historyList.replaceChildren(...chats.map(item => chatLink(item)))
}

function chatLink(item) {
  const button = document.createElement('button')
  button.type = 'button'
  button.textContent = item.title
  button.title = item.title
  if (item.id === activeId) button.setAttribute('aria-current', 'page')
  button.addEventListener('click', () => {
    if ($('search-dialog').open) $('search-dialog').close()
    navigate(item.id)
  })
  return button
}

function saveSummary(item) {
  const { id, title, provider, updatedAt } = item
  chats = [{ id, title, provider, updatedAt }, ...chats.filter(entry => entry.id !== id)]
  updateHistory()
}

function render() {
  const hasMessages = Boolean(chat?.messages.length)
  $('welcome').hidden = hasMessages
  $('prompts').hidden = hasMessages
  transcript.hidden = !hasMessages
  $('current-title').hidden = !chat
  $('current-title').textContent = chat?.title || ''
  $('chat-menu').hidden = !chat
  messageList.replaceChildren(...(chat?.messages || []).map(messageNode))
  updateHistory()
  updateComposer()
  if (hasMessages) transcript.scrollTop = transcript.scrollHeight
}

function messageNode(message) {
  const node = document.createElement('article')
  node.className = 'message ' + message.role
  if (message.role === 'user') {
    node.setAttribute('aria-label', '你')
    node.textContent = message.content
    return node
  }
  const label = document.createElement('div')
  label.className = 'message-label'
  label.textContent = providers.find(item => item.id === chat.provider)?.label || '助手'
  const body = document.createElement('div')
  body.className = 'markdown'
  body.dataset.messageId = message.id
  renderMarkdown(body, message.content)
  node.append(label, body)
  const statusText = {
    generating: '正在生成…',
    stopped: '已停止生成',
    failed: message.error || '生成失败，请重试。',
  }[message.status]
  if (statusText) {
    const status = document.createElement('p')
    status.className = 'message-status ' + message.status
    status.setAttribute('role', 'status')
    status.textContent = statusText
    node.append(status)
  }
  if (message.content && message.status !== 'generating') {
    const copy = document.createElement('button')
    copy.type = 'button'
    copy.className = 'copy-message'
    copy.textContent = '复制回复'
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(message.content)
        toast('已复制回复')
      } catch {
        toast('无法访问剪贴板。')
      }
    })
    node.append(copy)
  }
  return node
}

function renderMarkdown(node, text) {
  const fragment = DOMPurify.sanitize(marked.parse(text), {
    ALLOWED_TAGS: ['p', 'br', 'hr', 'em', 'strong', 'del', 'blockquote', 'ul', 'ol', 'li', 'a', 'pre', 'code', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'table', 'thead', 'tbody', 'tr', 'th', 'td'],
    ALLOWED_ATTR: ['href', 'title', 'start'],
    RETURN_DOM_FRAGMENT: true,
  })
  for (const link of fragment.querySelectorAll('a[href]')) {
    if (!/^https?:\/\//i.test(link.getAttribute('href'))) {
      link.removeAttribute('href')
      continue
    }
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
  }
  node.replaceChildren(fragment)
}

function updateComposer() {
  const id = chat?.provider || selectedProvider
  const provider = providers.find(item => item.id === id)
  const running = streams.get(activeId)
  const generating = chat?.messages.at(-1)?.status === 'generating'
  providerSelect.value = id || ''
  providerSelect.disabled = Boolean(activeId || pendingCreate || !providers.length)
  $('provider-field').classList.toggle('ready', Boolean(provider?.available))
  $('notice').hidden = Boolean(provider?.available) || !provider
  $('notice').textContent = provider?.configuration || ''
  $('send-message').hidden = Boolean(running || generating)
  $('send-message').disabled = !provider?.available || !draft.value.trim() || pendingCreate || Boolean(activeId && !chat)
  $('stop-message').hidden = !(running || generating)
  $('stop-message').disabled = Boolean(running && !running.started)
  $('rename-chat').disabled = Boolean(running || generating)
  $('delete-chat').disabled = Boolean(running || generating)
}

function navigate(id, historyMode = 'push') {
  const url = new URL(location.href)
  if (id) url.searchParams.set('chat', id)
  else url.searchParams.delete('chat')
  if (historyMode === 'push' && url.href !== location.href) history.pushState(null, '', url)
  if (historyMode === 'replace') history.replaceState(null, '', url)
  if (mobile.matches) setSidebar(false)
  void loadChat(id)
}

async function loadChat(id) {
  const version = ++routeVersion
  clearTimeout(pollTimer)
  activeId = id
  chat = streams.get(id)?.chat || null
  draft.value = drafts.get(id) || ''
  $('chat-menu').open = false
  render()
  if (!id || chat) return
  try {
    const item = await json('chats/' + encodeURIComponent(id))
    if (version !== routeVersion) return
    chat = streams.get(id)?.chat || item
    render()
    pollChat(id, version)
  } catch (error) {
    if (version !== routeVersion) return
    toast(error.message)
    navigate(null, 'replace')
  }
}

function pollChat(id, version) {
  if (streams.has(id) || chat?.messages.at(-1)?.status !== 'generating') return
  pollTimer = setTimeout(async () => {
    try {
      const item = await json('chats/' + encodeURIComponent(id))
      if (routeVersion !== version || streams.has(id)) return
      chat = item
      saveSummary(item)
      render()
      pollChat(id, version)
    } catch (error) {
      if (routeVersion === version) pollChat(id, version)
    }
  }, 1000)
}

async function submit(event) {
  event.preventDefault()
  const originalDraft = draft.value
  const content = draft.value.trim()
  if (!content || $('send-message').disabled || $('send-message').hidden) return
  const version = routeVersion
  let item = chat
  let nextDraft = ''
  if (!item) {
    pendingCreate = true
    updateComposer()
    try {
      item = await json('chats', 'POST', { provider: selectedProvider })
      saveSummary(item)
      const newDraft = drafts.get(null)
      if (newDraft === originalDraft) drafts.delete(null)
      if (version === routeVersion) {
        const url = new URL(location.href)
        url.searchParams.set('chat', item.id)
        history.pushState(null, '', url)
        activeId = item.id
        chat = item
        nextDraft = newDraft === originalDraft ? '' : newDraft || ''
        drafts.delete(null)
      }
    } catch (error) {
      toast(error.message)
      return
    } finally {
      pendingCreate = false
      updateComposer()
    }
  }

  const id = item.id
  const stream = { chat: item, started: false, frame: null }
  streams.set(id, stream)
  if (nextDraft) drafts.set(id, nextDraft)
  else drafts.delete(id)
  if (activeId === id) {
    draft.value = nextDraft
    updateComposer()
    draft.focus()
  }
  try {
    const response = await request('chats/' + id + '/turns', 'POST', { content })
    for await (const data of readEventData(response.body)) {
      const event = JSON.parse(data)
      if (event.type === 'delta') {
        appendDelta(id, stream, event.text)
      } else {
        stream.chat = event.chat
        stream.started = true
        saveSummary(event.chat)
        if (activeId === id) {
          chat = event.chat
          render()
        }
        if (event.type === 'end') return
      }
    }
    throw new Error('连接已中断。')
  } catch (error) {
    if (!stream.started && !drafts.has(id)) {
      drafts.set(id, content)
      if (activeId === id) draft.value = content
    }
    toast(error.message)
    if (activeId === id) {
      const recovered = await json('chats/' + id).catch(() => stream.chat)
      if (activeId === id) {
        chat = recovered
        render()
      }
    }
  } finally {
    streams.delete(id)
    cancelAnimationFrame(stream.frame)
    if (activeId === id) {
      updateComposer()
      pollChat(id, routeVersion)
    }
  }
}

function appendDelta(id, stream, text) {
  const messages = stream.chat.messages
  const last = messages.at(-1)
  const updated = { ...last, content: last.content + text }
  stream.chat = { ...stream.chat, messages: [...messages.slice(0, -1), updated] }
  if (activeId !== id) return
  chat = stream.chat
  if (stream.frame !== null) return
  stream.frame = requestAnimationFrame(() => {
    stream.frame = null
    if (activeId !== id) return
    const key = updated.id
    const body = messageList.querySelector('[data-message-id="' + key + '"]')
    if (!body) return
    const atBottom = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 100
    renderMarkdown(body, stream.chat.messages.at(-1).content)
    if (atBottom) transcript.scrollTop = transcript.scrollHeight
  })
}

function openSearch() {
  $('search-input').value = ''
  if (!$('search-dialog').open) $('search-dialog').showModal()
  $('search-input').focus()
  void updateSearch()
}

async function updateSearch() {
  const version = ++searchVersion
  const term = $('search-input').value.trim()
  try {
    const results = term ? await json('chats?q=' + encodeURIComponent(term)) : chats
    if (version !== searchVersion) return
    const region = $('search-results')
    if (results.length) region.replaceChildren(...results.map(chatLink))
    else region.innerHTML = '<p>没有匹配的对话</p>'
  } catch (error) {
    toast(error.message)
  }
}

function showAction(kind) {
  if (!chat) return
  const deleting = kind === 'delete'
  action = { kind, id: chat.id }
  $('chat-menu').open = false
  $('action-title').textContent = deleting ? '删除对话？' : '重命名对话'
  $('action-description').hidden = !deleting
  $('action-description').textContent = deleting ? '删除后，这段对话会从网页历史中移除。' : ''
  $('title-input').hidden = deleting
  $('title-input').required = !deleting
  $('title-input').value = chat.title
  $('confirm-action').textContent = deleting ? '删除' : '保存'
  $('confirm-action').classList.toggle('danger', deleting)
  $('action-dialog').showModal()
  if (!deleting) $('title-input').select()
}

$('action-form').addEventListener('submit', async event => {
  event.preventDefault()
  const { kind, id } = action
  $('confirm-action').disabled = true
  try {
    if (kind === 'delete') {
      await request('chats/' + id, 'DELETE')
      chats = chats.filter(item => item.id !== id)
      drafts.delete(id)
      if (activeId === id) navigate(null, 'replace')
      else updateHistory()
    } else {
      const item = await json('chats/' + id, 'PATCH', { title: $('title-input').value })
      if (activeId === id) chat = item
      saveSummary(item)
      render()
    }
    $('action-dialog').close()
  } catch (error) {
    toast(error.message)
  } finally {
    $('confirm-action').disabled = false
  }
})

$('composer').addEventListener('submit', submit)
$('stop-message').addEventListener('click', async () => {
  const turnId = chat?.messages.at(-1)?.id
  if (!turnId) return
  try {
    await request('chats/' + activeId + '/stop', 'POST', { turnId })
  } catch (error) {
    toast(error.message)
  }
})
draft.addEventListener('input', () => {
  drafts.set(activeId, draft.value)
  updateComposer()
})
draft.addEventListener('keydown', event => {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return
  if (mobile.matches) return
  event.preventDefault()
  $('composer').requestSubmit()
})
providerSelect.addEventListener('change', () => {
  selectedProvider = providerSelect.value
  localStorage.setItem('agent-provider', selectedProvider)
  updateComposer()
})
$('new-chat').addEventListener('click', () => {
  navigate(null)
  draft.focus()
})
$('open-sidebar').addEventListener('click', () => {
  setSidebar(true)
  $('close-sidebar').focus()
})
for (const id of ['scrim', 'close-sidebar']) {
  $(id).addEventListener('click', () => {
    setSidebar(false)
    $('open-sidebar').focus()
  })
}
$('open-search').addEventListener('click', openSearch)
$('search-input').addEventListener('input', updateSearch)
$('rename-chat').addEventListener('click', () => showAction('rename'))
$('delete-chat').addEventListener('click', () => showAction('delete'))
for (const button of document.querySelectorAll('[data-close]')) {
  button.addEventListener('click', () => button.closest('dialog').close())
}
for (const button of $('prompts').querySelectorAll('button')) {
  button.addEventListener('click', () => {
    draft.value = button.dataset.prompt
    draft.dispatchEvent(new Event('input'))
    draft.focus()
  })
}
document.addEventListener('keydown', event => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' && !$('action-dialog').open) {
    event.preventDefault()
    openSearch()
  }
  if (event.key === 'Escape' && document.body.classList.contains('mobile-open') && !document.querySelector('dialog[open]')) {
    setSidebar(false)
    $('open-sidebar').focus()
  }
})
document.addEventListener('click', event => {
  if (!$('chat-menu').contains(event.target)) $('chat-menu').open = false
})
mobile.addEventListener('change', () => setSidebar(!mobile.matches))
window.addEventListener('popstate', () => navigate(new URLSearchParams(location.search).get('chat'), 'none'))

async function start() {
  setSidebar(!mobile.matches)
  if (/Mac/.test(navigator.platform)) $('search-shortcut').textContent = '⌘ K'
  try {
    ;[providers, chats] = await Promise.all([json('providers'), json('chats')])
    providerSelect.replaceChildren(...providers.map(provider => {
      const label = provider.label + (provider.available ? '' : ' · 待配置')
      return new Option(label, provider.id)
    }))
    if (!providers.some(provider => provider.id === selectedProvider && provider.available)) {
      selectedProvider = (providers.find(provider => provider.available) || providers[0])?.id
    }
    await loadChat(new URLSearchParams(location.search).get('chat'))
  } catch (error) {
    toast(error.message)
  }
}

void start()
