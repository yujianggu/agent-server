import { useEffect, useRef, useState } from 'react'
import type { SkillReplacement } from '@agent-server/protocol'
import { ApiError, currentSessionRevision } from '../../api/client'
import { Modal } from '../../app/Modal'

type Target = { name: string; projectId?: string }
type Prompt = { name: string } & Omit<SkillReplacement, 'replacementToken'>

export function SkillReplacementSummary({ kind, prompt }: { kind: 'skill' | 'plugin'; prompt: Prompt }) {
  const noun = kind === 'plugin' ? '插件' : '技能'
  const sourceNames = { mine: '我的' + noun, market: '官方' + noun + '市场', repository: '外部仓库' }
  function source(source: Prompt['currentSource'], info: Prompt['currentSourceInfo'], version: number | null) {
    const label = sourceNames[source]
    return <>{label}{info && <>
      {info.sourceName !== label && ' · ' + info.sourceName}（<code>{info.sourceCode}</code>）
    </>} · {version === null ? '旧版' : 'v' + version}</>
  }
  return <div style={{ display: 'grid', gap: 8, overflowWrap: 'anywhere' }}>
    <p>安装位置 · {prompt.project ? '项目「' + prompt.project.name + '」' : '当前账号（用户维度）'}</p>
    <p>{noun}代号 · <code>{prompt.skillCode}</code></p>
    <p><strong>当前安装</strong> · {source(prompt.currentSource, prompt.currentSourceInfo, prompt.currentVersion)}</p>
    <p><strong>将要安装</strong> · {source(prompt.targetSource, prompt.targetSourceInfo, prompt.targetVersion)}</p>
    <p>确认后，「{prompt.name}」将替换此位置的原安装。</p>
  </div>
}

export function useSkillReplacement(kind: 'skill' | 'plugin' = 'skill') {
  const noun = kind === 'plugin' ? '插件' : '技能'
  const [prompt, setPrompt] = useState<Prompt>()
  const cancel = useRef<HTMLButtonElement>(null)
  const pending = useRef<((confirmed: boolean) => void) | undefined>(undefined)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; pending.current?.(false) }
  }, [])

  function finish(confirmed: boolean) {
    const resolve = pending.current
    pending.current = undefined
    setPrompt(undefined)
    resolve?.(confirmed)
  }

  async function run<T>(target: Target, install: (replacementToken?: string) => Promise<T>): Promise<T | undefined> {
    const session = currentSessionRevision()
    let token: string | undefined
    while (mounted.current && session === currentSessionRevision()) {
      try {
        return await install(token)
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 409 || !['SKILL_INSTALL_REPLACEMENT_REQUIRED', 'PLUGIN_INSTALL_REPLACEMENT_REQUIRED'].includes(error.code)
          || !error.details?.skillReplacement || pending.current) throw error
        if (!mounted.current || session !== currentSessionRevision()) return
        const { replacementToken, ...details } = error.details.skillReplacement
        if (details.project?.id !== target.projectId) throw error
        // Each conflict needs a new decision, including a changed installation during confirmation.
        const confirmed = await new Promise<boolean>(resolve => {
          pending.current = resolve
          setPrompt({ name: target.name, ...details })
        })
        if (!confirmed) return
        token = replacementToken
      }
    }
  }

  const dialog = prompt && <Modal title={'覆盖安装' + noun} close={() => finish(false)} initialFocus={cancel}>
    <SkillReplacementSummary kind={kind} prompt={prompt} />
    <footer className="modal-footer">
      <button type="button" className="line-button" ref={cancel} onClick={() => finish(false)}>取消</button>
      <button type="button" className="solid-button" onClick={() => finish(true)}>确认覆盖安装</button>
    </footer>
  </Modal>
  return { run, dialog }
}
