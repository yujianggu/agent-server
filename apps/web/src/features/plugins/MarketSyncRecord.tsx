import { useCallback, useState } from 'react'
import type { MarketSyncTask, MarketSyncDetail, MarketSyncRecord, RepositoryMarketSource } from '@agent-server/protocol'
import { Modal } from '../../app/Modal'
import { useProjectRequest } from '../projects/queries'
import { ManagedPackageSources } from './ManagedMarketSkill'
import { decodeManagedSkillSources } from './managed-skill-sources'
import { syncApi } from './market-sync-api'
import { marketStatusLabels } from './MarketAdminCards'

export const syncStatus = { pending: '排队中', running: '同步中', success: '成功', partial_success: '部分成功', failed: '失败' }
const phases = { preparing: '准备中', scanning: '扫描目录', validating: '校验', comparing: '比对版本',
  writing_git: '保存本地版本', publishing: '更新市场卡片', finished: '已结束' }
const triggers = { manual: '手动同步', scheduled: '定时同步', retry: '重试' }
const actions = { create: '新增', update: '更新', unchanged: '未变化', unlist: '下架', relist: '重新上架', skip: '跳过' }
const outcomes = { success: '成功', skipped: '已跳过', failed: '失败' }
const formatter = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'medium', hour12: false })
export const syncTime = (date?: string | null) => date ? formatter.format(new Date(date)) : '—'
export const activeSync = (status?: string | null) => status === 'running' || status === 'pending'
const publicationStatus = (value: string | null) => value && Object.hasOwn(marketStatusLabels, value)
  ? marketStatusLabels[value as keyof typeof marketStatusLabels] : value || '—'

export function SyncSummary({ task, noun }: { task: MarketSyncTask; noun: string }) {
  return <div className="sync-summary" role="status">
    <strong>{triggers[task.triggerType]} #{task.id} · {syncStatus[task.status]}</strong>
    <span>{task.operatorUsername} · {syncTime(task.createdAt)}</span>
    {activeSync(task.status) && <><progress aria-label="同步进度" /><span>{phases[task.phase]}{task.phase === 'validating' && noun}</span></>}
    <div className="sync-totals">
      <span>共 {task.totalCount} 个</span><span>新增 {task.createdCount}</span><span>更新 {task.updatedCount}</span>
      <span>未变化 {task.unchangedCount}</span><span>下架 {task.unlistedCount}</span><span>重新上架 {task.relistedCount}</span>
      <span>跳过 {task.skippedCount}</span><span className={task.failedCount ? 'market-admin-error' : ''}>失败 {task.failedCount}</span>
    </div>
    {task.errorMessage && <p className="market-admin-error">{task.errorMessage}</p>}
    {task.errorMessage?.includes('MARKET_GIT_CREDENTIAL_REQUIRED') &&
      <p className="market-admin-hint">公开仓库无需凭据，可直接重试同步。</p>}
  </div>
}

function FilePreview({ source: { sourceCode, kind }, itemId, name, version, close }: {
  source: RepositoryMarketSource; itemId: string; name: string; version: number; close: () => void
}) {
  const load = useCallback(async (signal: AbortSignal) =>
    decodeManagedSkillSources(name, await syncApi.preview(sourceCode, itemId, version, signal)), [sourceCode, itemId, version, name])
  const sources = useProjectRequest(load, '预览失败，请刷新同步记录后重试。')
  return <Modal title={'预览' + name + ' v' + version} className="market-admin-modal" close={close}>
    <ManagedPackageSources sources={sources} kind={kind} label="正在读取同步版本…" />
  </Modal>
}

function Change({ detail, source }: { detail: MarketSyncDetail; source: RepositoryMarketSource }) {
  const [preview, setPreview] = useState(false)
  const noun = source.kind === 'plugin' ? '插件' : '技能'
  const name = detail.skillName || detail.skillCode || detail.repoPath || '未知' + noun
  const version = (value: number | null) => value ? 'v' + value : '—'
  return <details className="sync-change">
    <summary>
      <strong>{name}</strong>
      <span className={detail.status === 'failed' ? 'market-admin-error' : ''}>{actions[detail.action]} · {outcomes[detail.status]}</span>
      {(detail.beforeVersion || detail.afterVersion) && <span>{version(detail.beforeVersion)} → {version(detail.afterVersion)}</span>}
    </summary>
    <dl className="market-admin-source-details">
      <div><dt>{noun}代号</dt><dd>{detail.skillCode || '—'}</dd></div>
      <div><dt>仓库内路径</dt><dd>{detail.repoPath ?? '—'}</dd></div>
      {detail.marketItemId && <div><dt>市场卡片 ID</dt><dd>{detail.marketItemId}</dd></div>}
      <div><dt>上架状态</dt><dd>{publicationStatus(detail.beforeStatus)} → {publicationStatus(detail.afterStatus)}</dd></div>
      <div><dt>内部提交</dt><dd>{detail.beforeCommit || '—'} → {detail.afterCommit || '—'}</dd></div>
      <div><dt>内容摘要</dt><dd>{detail.beforeContentHash || '—'} → {detail.afterContentHash || '—'}</dd></div>
      {detail.beforeMetadata && <div><dt>同步前信息</dt><dd><pre>{JSON.stringify(detail.beforeMetadata, null, 2)}</pre></dd></div>}
      {detail.afterMetadata && <div><dt>同步后信息</dt><dd><pre>{JSON.stringify(detail.afterMetadata, null, 2)}</pre></dd></div>}
    </dl>
    {detail.marketItemId && detail.afterVersion && <>
      <button type="button" className="market-admin-button" onClick={() => setPreview(true)}>预览文件 v{detail.afterVersion}</button>
      {preview && <FilePreview source={source} itemId={detail.marketItemId} name={name} version={detail.afterVersion} close={() => setPreview(false)} />}
    </>}
    {(detail.message || detail.errorCode) && <p>{[detail.errorCode, detail.message].filter(Boolean).join(' · ')}</p>}
  </details>
}

export function SyncRecord({ record, source }: { record: MarketSyncRecord; source: RepositoryMarketSource }) {
  const noun = source.kind === 'plugin' ? '插件' : '技能'
  const { task, details } = record
  const [query, setQuery] = useState('')
  const [action, setAction] = useState('')
  const [status, setStatus] = useState('')
  const term = query.trim().toLowerCase()
  const visible = details.filter(detail => (!status || status === detail.status) && (!action || detail.action === action)
    && (!term || [detail.skillCode, detail.skillName, detail.repoPath].some(value => value?.toLowerCase().includes(term))))
  return <>
    <SyncSummary noun={noun} task={task} />
    <details className="sync-change">
      <summary>任务信息与提交记录</summary>
      <dl className="market-admin-source-details">
        <div><dt>仓库地址</dt><dd>{task.repoUrl}</dd></div>
        <div><dt>Git 引用</dt><dd>{task.repoRef}</dd></div>
        <div><dt>{noun}根目录</dt><dd>{task.skillsRoot || '仓库根目录'}</dd></div>
        <div><dt>上游提交</dt><dd>{task.upstreamCommit || '—'}</dd></div>
        <div><dt>本地版本分支</dt><dd>{task.internalBranch}</dd></div>
        <div><dt>同步前提交</dt><dd>{task.beforeCommit || '—'}</dd></div>
        <div><dt>同步后提交</dt><dd>{task.afterCommit || '—'}</dd></div>
        <div><dt>开始时间</dt><dd>{syncTime(task.startedAt)}</dd></div>
        <div><dt>结束时间</dt><dd>{syncTime(task.finishedAt)}</dd></div>
        {task.parentTaskId && <div><dt>原任务</dt><dd>#{task.parentTaskId}</dd></div>}
      </dl>
    </details>
    <div className="market-admin-form sync-filters">
      <input type="search" aria-label="搜索同步明细" placeholder="名称、代号或路径" value={query} onChange={event => setQuery(event.target.value)} />
      <select aria-label="变更类型" value={action} onChange={event => setAction(event.target.value)}>
        <option value="">全部变更</option>
        {Object.entries(actions).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select>
      <select aria-label="处理结果" value={status} onChange={event => setStatus(event.target.value)}>
        <option value="">全部结果</option>
        {Object.entries(outcomes).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select>
    </div>
    <section aria-label="同步明细">
      {visible.map(detail => <Change source={source} key={detail.id} detail={detail} />)}
      {!visible.length && <p className="market-admin-hint">{activeSync(task.status) ? '等待处理结果…' : '暂无符合条件的同步明细'}</p>}
    </section>
  </>
}
