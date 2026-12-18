import { useEffect, useRef, useState, type FormEvent } from 'react'
import { FileUp, Server } from 'lucide-react'
import { Modal } from '../../app/Modal'
import { localPlugin, mcpPlugin, parseManifest, type PluginEntry } from './plugin-manifest'
import { PluginAddMenu } from './PluginAddMenu'

const choices = [
  { label: '上传插件清单', icon: FileUp },
  { label: '添加自定义 MCP 服务器', icon: Server },
] as const
type Choice = typeof choices[number]['label']

export function PluginAdd({ onAdd }: { onAdd: (entry: PluginEntry) => void }) {
  const [dialog, setDialog] = useState<{ title: Choice; trigger: HTMLButtonElement }>()
  return <>
    <PluginAddMenu title="添加本地记录" label="添加插件" choices={choices}
      onChoose={({ label }, trigger) => setDialog({ title: label, trigger })} />
    {dialog && <PluginEntryDialog title={dialog.title} close={() => {
      setDialog(undefined)
      requestAnimationFrame(() => dialog.trigger.focus())
    }} onSave={onAdd} />}
  </>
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
