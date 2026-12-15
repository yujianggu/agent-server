import { useCallback, useEffect, useRef, useState } from 'react'
import { Download } from 'lucide-react'
import { currentSessionRevision, errorText } from '../../api/client'
import { useProjectRequest } from '../projects/queries'
import { ManagedPackageSources } from './ManagedMarketSkill'
import { decodeManagedSkillSources } from './managed-skill-sources'
import { marketApi } from './market-api'

type Version = { itemId: string; version: number }

export function RepositoryDownload({ itemId, version, installed }: Version & { installed?: { projectId?: string; commit: string } }) {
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
      link.download = 'skill-' + itemId + '-v' + version + '.zip'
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

export function RepositorySkillPreview({ itemId, version, name }: Version & { name: string }) {
  const load = useCallback(async (signal: AbortSignal) =>
    decodeManagedSkillSources(name, await marketApi.marketSources(itemId, version, signal)), [itemId, version, name])
  const sources = useProjectRequest(load, '无法读取内部版本，请刷新技能市场。')
  return <>
    <RepositoryDownload itemId={itemId} version={version} />
    <ManagedPackageSources sources={sources} kind="skill" label="正在读取市场版本…" />
  </>
}
