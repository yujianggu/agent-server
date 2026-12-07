import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import {
  clearSkillDraft, currentSkillDraftTabId, readSkillDrafts, removeSkillDrafts, writeSkillDraft,
  type SkillDraftScope, type SkillFileDraft, type StoredSkillFileDraft,
} from './skill-source-drafts'

export type { SkillFileDraft } from './skill-source-drafts'

interface DraftSnapshot {
  drafts: ReadonlyMap<string, SkillFileDraft>
  ready: boolean
  pending: boolean
  error?: string
}

const pendingScopes = new Map<string, Promise<unknown>>()
const unpersistedSessions = new Map<string, ReturnType<typeof createDraftSession>>()
const initialSnapshot: DraftSnapshot = { drafts: new Map(), ready: false, pending: false }
const getInitialSnapshot = () => initialSnapshot
const emptySubscribe = () => () => {}
const ignoreDraft = async () => {}

function draftScopeKey({ workspaceKey, skillId, tabId }: SkillDraftScope) {
  return JSON.stringify([workspaceKey, skillId, tabId])
}

function enqueue<Result>(key: string, work: () => Promise<Result>): Promise<Result> {
  const next = (pendingScopes.get(key) ?? Promise.resolve()).then(work)
  const settled = next.then(() => undefined, () => undefined)
  pendingScopes.set(key, settled)
  void settled.then(() => { if (pendingScopes.get(key) === settled) pendingScopes.delete(key) })
  return next
}

function createDraftSession(scope: SkillDraftScope) {
  const key = draftScopeKey(scope)
  const listeners = new Set<() => void>()
  const records = new Map<string, StoredSkillFileDraft>()
  const failedFiles = new Set<string>()
  const changedBeforeLoad = new Set<string>()
  let snapshot = initialSnapshot
  let started = false
  let readFailed = false
  let pending = 0
  let protecting = false

  function protectDrafts(event: BeforeUnloadEvent) {
    event.preventDefault()
    event.returnValue = true
  }

  function updateUnloadProtection() {
    const needed = pending > 0 || failedFiles.size > 0
    if (needed === protecting) return
    protecting = needed
    if (needed) {
      unpersistedSessions.set(key, session)
      window.addEventListener('beforeunload', protectDrafts)
    } else {
      unpersistedSessions.delete(key)
      window.removeEventListener('beforeunload', protectDrafts)
    }
  }

  function publish(drafts: ReadonlyMap<string, SkillFileDraft> = snapshot.drafts) {
    const error = failedFiles.size ? '无法暂存草稿，请检查浏览器存储。' :
      readFailed ? '无法恢复本地草稿，请检查浏览器存储。' : undefined
    snapshot = { ...snapshot, drafts, pending: pending > 0, error }
    updateUnloadProtection()
    listeners.forEach(listener => listener())
  }

  function publishDrafts() {
    publish(new Map(Array.from(records, ([path, { draft }]) => [path, draft])))
  }

  function load() {
    if (started) return
    started = true
    void enqueue(key, async () => {
      try {
        for (const record of await readSkillDrafts(scope)) {
          if (!changedBeforeLoad.has(record.draft.path)) records.set(record.draft.path, record)
        }
      } catch {
        readFailed = true
      } finally {
        changedBeforeLoad.clear()
        snapshot = { ...snapshot, ready: true }
        publishDrafts()
      }
    })
  }

  function track(work: () => Promise<void>) {
    pending++
    publish()
    return enqueue(key, work).finally(() => {
      pending--
      publish()
    })
  }

  function setDraft(draft: SkillFileDraft) {
    const record = { revision: crypto.randomUUID(), draft: { ...draft } }
    if (!snapshot.ready) changedBeforeLoad.add(draft.path)
    records.set(draft.path, record)
    publishDrafts()
    void track(async () => {
      // Skip superseded writes that are still queued while the user types.
      if (records.get(draft.path) !== record) return
      try {
        await writeSkillDraft(scope, record)
        failedFiles.delete(draft.path)
      } catch {
        failedFiles.add(draft.path)
      }
    })
  }

  async function clearDraft(draft: SkillFileDraft) {
    const record = records.get(draft.path)
    if (record?.draft !== draft) return
    await track(async () => {
      try {
        await clearSkillDraft(scope, draft.path, record.revision)
        if (records.get(draft.path) === record) {
          records.delete(draft.path)
          failedFiles.delete(draft.path)
          publishDrafts()
        }
      } catch (error) {
        failedFiles.add(draft.path)
        throw error
      }
    })
  }

  function subscribe(listener: () => void) {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }

  function forget() {
    return enqueue(key, async () => {
      records.clear()
      failedFiles.clear()
      publishDrafts()
    })
  }

  const session = { load, subscribe, getSnapshot: () => snapshot, setDraft, clearDraft, forget }
  return session
}

export async function removeSkillSourceDrafts(workspaceKey: string, skillId: string) {
  await removeSkillDrafts(workspaceKey, skillId)
  const tabId = await currentSkillDraftTabId()
  await unpersistedSessions.get(draftScopeKey({ workspaceKey, skillId, tabId }))?.forget()
}

export function useSkillSourceDrafts(workspaceKey: string, skillId: string) {
  const [tabId, setTabId] = useState<string>()
  useEffect(() => { void currentSkillDraftTabId().then(setTabId) }, [])
  const session = useMemo(() => {
    if (!tabId) return undefined
    const scope = { workspaceKey, skillId, tabId }
    return unpersistedSessions.get(draftScopeKey(scope)) ?? createDraftSession(scope)
  }, [workspaceKey, skillId, tabId])
  useEffect(() => { session?.load() }, [session])
  const snapshot = useSyncExternalStore(session?.subscribe ?? emptySubscribe, session?.getSnapshot ?? getInitialSnapshot)
  return { ...snapshot, setDraft: session?.setDraft ?? ignoreDraft, clearDraft: session?.clearDraft ?? ignoreDraft }
}
