import { useCallback, useEffect, useRef, useState } from 'react'
import type { MarketKind } from '@agent-server/protocol'
import { Download } from 'lucide-react'
import { ApiError, currentSessionRevision, errorText } from '../../api/client'
import { useProjectRequest } from '../projects/queries'
import { ManagedPackageSources } from './ManagedMarketSkill'
import { decodeManagedSkillSources } from './managed-skill-sources'
import { inspectPluginSources } from './plugin-sources'
import { marketApi } from './market-api'

type Version = { itemId: string; version: number; kind?: MarketKind }

export function RepositoryDownload({ itemId, version, installed, kind = 'skill' }: Version & { installed?: { projectId?: string; commit: string } }) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => pending.current?.abort(), [itemId, version, installed?.projectId, installed?.commit])

  async function download() {
    if (pending.current) return
    const session = currentSessionRevision()
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    setError('')
    try {
      const archive = await marketApi.download(itemId, version, controller.signal, installed)
      if (controller.signal.aborted || session !== currentSessionRevision()) return
      const url = URL.createObjectURL(archive)
      const link = document.createElement('a')
      link.href = url
      link.download = kind + '-' + itemId + '-v' + version + '.zip'
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (failure) {
      if (!controller.signal.aborted) setError(errorText(failure, '下载失败，请重新打开详情。'))
    } finally {
      pending.current = null
      setBusy(false)
    }
  }

  return <div>
    <button className="market-card-link" type="button" disabled={busy} onClick={() => void download()}>
      <Download size={15} aria-hidden="true" />{busy ? '正在下载…' : '下载 v' + version + ' ZIP'}
    </button>
    {error && <p className="skill-error" role="alert">{error}</p>}
  </div>
}

const compatibilityReasons: Record<string, string> = {
  SKILL_BODY_REQUIRED: '内置技能的 SKILL.md 缺少正文，请联系来源维护者补充说明或执行步骤。',
  SKILL_ENTRY_INVALID: '内置技能的 SKILL.md 格式不正确。',
  SKILL_REFERENCE_INVALID: '内置技能引用了无效的本地路径。',
  SKILL_ENTRY_NAME_INVALID: '内置技能的名称格式不正确。',
  SKILL_ENTRY_NAME_MISMATCH: '内置技能的名称与目录不匹配。',
  PLUGIN_MANIFEST_NAME_MISMATCH: '插件清单里的名称与插件代号不匹配。',
  PLUGIN_PACKAGE_INVALID: '插件包结构不符合要求。',
  PLUGIN_REFERENCE_UNAVAILABLE: '内置技能依赖无法在运行时读取的文件，请将所需内容写入正文。',
}

export function isMarketVersionChanged(failure: unknown) {
  return failure instanceof ApiError && failure.status === 409 && failure.code === 'MARKET_ITEM_CHANGED'
}
export const marketVersionChanged = '市场版本已变更，请刷新后重新确认。'

export function useRepositoryPreview(itemId: string, version: number | undefined, name: string, kind: MarketKind, checkRoot = true) {
  const load = useCallback(async (signal: AbortSignal) => {
    if (!version) throw new Error('请联系管理员先同步该来源。')
    const snapshot = await marketApi.marketSources(itemId, version, signal)
    const sources = decodeManagedSkillSources(name, snapshot)
    const report = kind === 'plugin' ? await inspectPluginSources(sources, checkRoot) : undefined
    const executable = snapshot.executable !== false && (report?.executable ?? true)
    const reason = !executable && (compatibilityReasons[snapshot.compatibilityReason ?? ''] ??
      report?.errors[0] ?? report?.reasons[0] ?? '当前版本仅供预览和下载。')
    return { sources, executable, reason }
  }, [itemId, version, name, kind, checkRoot])
  return useProjectRequest(load, '无法读取内部版本，请刷新市场。', 0, !!version)
}

export function RepositorySkillPreview({ itemId, version, kind = 'skill', preview }: Version & {
  preview: ReturnType<typeof useRepositoryPreview>
}) {
  const sources = { ...preview, data: preview.data?.sources }
  return <>
    {preview.data?.reason && <p className="skill-error" role="status">{preview.data.reason}</p>}
    <RepositoryDownload itemId={itemId} version={version} kind={kind} />
    <ManagedPackageSources sources={sources} kind={kind} label="正在读取市场版本…" />
  </>
}
