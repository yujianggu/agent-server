import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { ChevronDown, FileUp, Plus, Server } from 'lucide-react'
import { Modal } from '../../app/Modal'
import { localPlugin, mcpPlugin, parseManifest, type PluginEntry } from './plugin-manifest'
import './plugin-add.css'

const choices = [
  { label: '创建插件', icon: Plus },
  { label: '上传插件清单', icon: FileUp },
  { label: '添加自定义 MCP 服务器', icon: Server },
] as const
type Choice = typeof choices[number]['label']

export function PluginAdd({ onAdd }: { onAdd: (entry: PluginEntry) => void }) {
  const [open, setOpen] = useState(false)
  const [choice, setChoice] = useState<Choice>()
  const container = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const menuId = useId()

  useEffect(() => {
    if (!open) return
    container.current?.querySelector<HTMLButtonElement>('[role=menuitem]')?.focus()
    function dismiss(event: PointerEvent) {
      if (!container.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', dismiss)
    return () => document.removeEventListener('pointerdown', dismiss)
  }, [open])

  function move(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      setOpen(false)
      trigger.current?.focus()
      return
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=menuitem]'))
    const index = items.indexOf(document.activeElement as HTMLButtonElement)
    const next = event.key === 'ArrowUp' ? index - 1 : index + 1
    event.preventDefault()
    items[event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (next + items.length) % items.length]?.focus()
  }

  function close() {
    setChoice(undefined)
    requestAnimationFrame(() => trigger.current?.focus())
  }

  return <div className="plugin-add" ref={container} onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false)
  }}>
    <button className="plugin-add-trigger" ref={trigger} aria-haspopup="menu" aria-expanded={open}
      aria-controls={open ? menuId : undefined} type="button" onClick={() => setOpen(value => !value)}
      onKeyDown={event => { if (event.key === 'ArrowDown') { event.preventDefault(); setOpen(true) } }}>
      <Plus size={17} aria-hidden="true" />添加<ChevronDown size={14} aria-hidden="true" />
    </button>
    {open && <div className="plugin-add-menu" id={menuId} role="menu" aria-label="添加插件" onKeyDown={move}>
      {choices.map(({ label, icon: Icon }) => <button type="button" key={label} role="menuitem"
        onClick={() => { setOpen(false); setChoice(label) }}><Icon size={16} />{label}</button>)}
    </div>}
    {choice && <PluginEntryDialog title={choice} close={close} onSave={onAdd} />}
  </div>
}

export function PluginEntryDialog({ title, initial, close, onSave }: {
  title: Choice | '编辑插件'; initial?: PluginEntry; close: () => void; onSave: (entry: PluginEntry) => void
}) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const upload = title === '上传插件清单'
  const server = title === '添加自定义 MCP 服务器' || !!initial?.endpoint
  const active = useRef(true)
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const data = new FormData(event.currentTarget)
    setBusy(true)
    setError('')
    try {
      const name = String(data.get('name') ?? '')
      let entry: PluginEntry
      if (upload) {
        const file = data.get('file')
        if (!(file instanceof File) || !file.size || file.size > 64 * 1024) {
          throw new Error('请选择大小不超过 64 KB 的非空 JSON 清单。')
        }
        entry = parseManifest(await file.text())
      } else {
        entry = server ? mcpPlugin(name, String(data.get('endpoint'))) : localPlugin(name, data.get('summary'))
      }
      if (active.current) { onSave(entry); close() }
    } catch (failure) {
      if (active.current) setError(failure instanceof Error ? failure.message : '保存失败，请重试。')
    } finally {
      if (active.current) setBusy(false)
    }
  }

  return <Modal title={title} close={close}>
    <form className="plugin-add-form" onSubmit={submit}>
      {upload ? <>
        <p>选择包含 name 和 description 文本字段的 JSON 清单，大小上限为 64 KB。</p>
        <label>清单文件<input name="file" type="file" accept=".json,application/json" required /></label>
      </> : <>
        <label>{server ? '服务器名称' : '插件名称'}<input name="name" defaultValue={initial?.name} maxLength={80} required /></label>
        {server ? <>
          <label>服务器地址<input name="endpoint" type="url" placeholder="https://example.com/mcp" defaultValue={initial?.endpoint} maxLength={2048} required /></label>
          <p>名称和地址仅保存在此浏览器。连接服务器需要单独配置。</p>
        </> : <label>插件说明<textarea name="summary" rows={3} defaultValue={initial?.summary} maxLength={500} required /></label>}
      </>}
      {error && <p role="alert">{error}</p>}
      <footer className="modal-footer"><button type="button" onClick={close}>取消</button>
        <button type="submit" className="solid-button" disabled={busy}>{busy ? '正在保存…' : '保存插件'}</button></footer>
    </form>
  </Modal>
}
