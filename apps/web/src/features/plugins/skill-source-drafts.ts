export interface SkillFileDraft {
  path: string
  baseText: string
  text: string
}

export interface SkillDraftScope {
  workspaceKey: string
  skillId: string
  tabId: string
}

export interface StoredSkillFileDraft {
  draft: SkillFileDraft
  revision: string
}

const databaseName = 'personal-skill-drafts'
const storeName = 'drafts'
const tabSessionKey = 'personal-skill-draft-tab'
let draftTabId: Promise<string> | undefined

export function currentSkillDraftTabId(): Promise<string> {
  return draftTabId ??= claimDraftTab()
}

async function claimDraftTab() {
  let stored: string | null = null
  try {
    stored = sessionStorage.getItem(tabSessionKey)
  } catch {
    // Editing can still continue if browser session storage is unavailable.
  }
  if (stored && !wasCopiedFromOpener(stored) && await holdDraftTab(stored)) return stored

  const id = crypto.randomUUID()
  await holdDraftTab(id)
  try { sessionStorage.setItem(tabSessionKey, id) }
  catch { /* This tab keeps the ID in memory. */ }
  return id
}

function holdDraftTab(id: string): Promise<boolean> {
  const locks = navigator.locks
  if (!locks) return Promise.resolve(true)
  return new Promise(resolve => {
    void locks.request(`${tabSessionKey}:${id}`, { ifAvailable: true }, lock => {
      resolve(Boolean(lock))
      // The document owns this ID for its lifetime, including while the user browses elsewhere in the app.
      if (lock) return new Promise<void>(() => {})
    }).catch(() => resolve(true))
  })
}

function wasCopiedFromOpener(tabId: string): boolean {
  try { return window.opener?.sessionStorage.getItem(tabSessionKey) === tabId }
  catch { return false }
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1)
    let blocked = false
    request.onupgradeneeded = () => { request.result.createObjectStore(storeName) }
    request.onerror = () => reject(request.error)
    request.onblocked = () => {
      blocked = true
      reject(new Error('技能源文件草稿存储正在升级。'))
    }
    request.onsuccess = () => {
      if (blocked) request.result.close()
      else resolve(request.result)
    }
  })
}

async function runTransaction<Result>(mode: IDBTransactionMode, useStore: (store: IDBObjectStore) => () => Result) {
  const database = await openDatabase()
  try {
    return await new Promise<Result>((resolve, reject) => {
      const transaction = database.transaction(storeName, mode)
      const result = useStore(transaction.objectStore(storeName))
      transaction.onabort = () => reject(transaction.error ?? new Error('技能源文件草稿操作失败。'))
      transaction.oncomplete = () => resolve(result())
    })
  } finally {
    database.close()
  }
}

function descendantsOf(prefix: string[]): IDBKeyRange {
  // An array sorts above every string path segment in IndexedDB's key order.
  return IDBKeyRange.bound(prefix, [...prefix, []], true, true)
}

export function readSkillDrafts({ workspaceKey, skillId, tabId }: SkillDraftScope): Promise<StoredSkillFileDraft[]> {
  return runTransaction('readonly', store => {
    const request = store.getAll(descendantsOf([workspaceKey, skillId, tabId]))
    return () => request.result
  })
}

export function writeSkillDraft({ workspaceKey, skillId, tabId }: SkillDraftScope, record: StoredSkillFileDraft): Promise<void> {
  return runTransaction('readwrite', store => {
    const request = store.get([workspaceKey, skillId])
    request.onsuccess = () => {
      if (request.result) store.transaction.abort()
      else store.put(record, [workspaceKey, skillId, tabId, record.draft.path])
    }
    return () => undefined
  })
}

export function clearSkillDraft({ workspaceKey, skillId, tabId }: SkillDraftScope, path: string, revision: string): Promise<void> {
  return runTransaction('readwrite', store => {
    const key = [workspaceKey, skillId, tabId, path]
    const request = store.get(key)
    request.onsuccess = () => {
      if (request.result?.revision === revision) store.delete(key)
    }
    return () => undefined
  })
}

export function removeSkillDrafts(workspaceKey: string, skillId: string): Promise<void> {
  return runTransaction('readwrite', store => {
    const key = [workspaceKey, skillId]
    store.delete(descendantsOf(key))
    // A stale editor must not recreate drafts after its skill has been deleted.
    store.put(true, key)
    return () => undefined
  })
}
