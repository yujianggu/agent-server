import { useEffect } from 'react'

export type ManagedSkillUpdate = { kind: 'directory' } | { kind: 'sources'; skillId: string }

type ManagedPackageKind = 'skill' | 'plugin'
// A recreated skill can have the same code. Never use a prior work's local drafts for it.
export function managedDraftKey(kind: ManagedPackageKind, skill: { id: string; workId?: string }) {
  return kind === 'plugin' ? 'plugin:' + skill.id : 'work:' + (skill.workId ?? 'unidentified:' + skill.id)
}
const eventKey = (workspaceKey: string, kind: ManagedPackageKind) => `managed-${kind}-change.${workspaceKey}`

function readUpdate(value: string | null): ManagedSkillUpdate | undefined {
  if (!value) return undefined
  try {
    const update = JSON.parse(value)
    if (update.kind === 'directory') return { kind: 'directory' }
    if (update.kind === 'sources' && typeof update.skillId === 'string') return { kind: 'sources', skillId: update.skillId }
  } catch { /* A browser event from another origin or format can be ignored. */ }
}

export function notifyManagedSkillsChanged(workspaceKey: string, update: ManagedSkillUpdate = { kind: 'directory' }, kind: ManagedPackageKind = 'skill') {
  const key = eventKey(workspaceKey, kind)
  window.dispatchEvent(new CustomEvent(key, { detail: update }))
  try { localStorage.setItem(key, JSON.stringify({ ...update, nonce: crypto.randomUUID() })) }
  catch { /* The current view can still reload when cross-tab signaling is unavailable. */ }
}

export function useManagedSkillUpdates(workspaceKey: string, onChange: (update: ManagedSkillUpdate) => void, kind: ManagedPackageKind = 'skill') {
  useEffect(() => {
    const key = eventKey(workspaceKey, kind)
    function local(event: Event) { onChange((event as CustomEvent<ManagedSkillUpdate>).detail) }
    function remote(event: StorageEvent) {
      if (event.key !== key) return
      const update = readUpdate(event.newValue)
      if (update) onChange(update)
    }
    window.addEventListener(key, local)
    window.addEventListener('storage', remote)
    return () => {
      window.removeEventListener(key, local)
      window.removeEventListener('storage', remote)
    }
  }, [workspaceKey, onChange, kind])
}
