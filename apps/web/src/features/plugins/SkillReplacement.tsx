import { useEffect, useRef, useState } from 'react'
import type { SkillReplacement } from '@agent-server/protocol'
import { ApiError, currentSessionRevision } from '../../api/client'
import { Modal } from '../../app/Modal'

type Target = { name: string; projectId?: string }
type Prompt = Target & Pick<SkillReplacement, 'skillCode' | 'currentSource'>

export function useSkillReplacement(kind: 'skill' | 'plugin' = 'skill') {
  const noun = kind === 'plugin' ? '插件' : '技能'
  const sourceNames = { mine: '我的' + noun, market: '官方' + noun + '市场', repository: '外部仓库' }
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
        const { skillCode, currentSource, replacementToken } = error.details.skillReplacement
        // Each conflict needs a new decision, including a changed installation during confirmation.
        const confirmed = await new Promise<boolean>(resolve => {
          pending.current = resolve
          setPrompt({ ...target, skillCode, currentSource })
        })
        if (!confirmed) return
        token = replacementToken
      }
    }
  }

  const dialog = prompt && <Modal title={'覆盖安装' + noun} close={() => finish(false)} initialFocus={cancel}>
    <p style={{ overflowWrap: 'anywhere' }}>
      {prompt.projectId ? '所选项目' : '当前账号'}已从「{sourceNames[prompt.currentSource]}」安装代号为 <code>{prompt.skillCode}</code> 的{noun}。
      确认后，「{prompt.name}」将替换此位置的原安装。
    </p>
    <footer className="modal-footer">
      <button type="button" className="line-button" ref={cancel} onClick={() => finish(false)}>取消</button>
      <button type="button" className="solid-button" onClick={() => finish(true)}>确认覆盖安装</button>
    </footer>
  </Modal>
  return { run, dialog }
}
