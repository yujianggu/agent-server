import { marketItemIdResponseSchema, marketItemSchema, type CreateMarketItemInput, type MarketItem } from '@agent-server/protocol'
import { currentSessionRevision, request, write } from '../../api/client'
import { adminRoot } from '../admin/system-skills'
import { runMarketBatch } from './market-batch'

export function cardDeletionReason(item: MarketItem) {
  if (item.status === 'published' || item.deletionBlocker === 'published') return '卡片已上架，请先下架。'
  if (item.deletionBlocker === 'sync') return '来源正在同步，请等待同步完成后重新检查。'
  if (item.deletionBlocker === 'installed' || item.installationCount) return '仍有个人、项目或系统安装，请先卸载。'
  if (item.deletionBlocker === 'pending') return '有待处理的 Git 任务，请等待任务完成后重新检查。'
  if (item.deletionBlocker !== null || item.installationCount === undefined) return '无法核实删除条件，请刷新列表后再试。'
}

function cardPath(item: MarketItem) {
  return adminRoot(item.kind) + '/items/' + encodeURIComponent(item.id)
}

export function marketCardChanges(item: MarketItem, input: CreateMarketItemInput) {
  const { kind, status, ...fields } = input
  const { sourceCode, repoPath, repoPathType, repoRefType, repoRef, ...display } = fields
  const editable = item.syncManaged ? display : fields
  return Object.fromEntries(Object.entries(editable).filter(([key, value]) => {
    const current = item[key as keyof typeof fields]
    return JSON.stringify(value) !== JSON.stringify(current)
  }))
}

export function reviewedCard({ kind, version, sourceCode, skillCode, pluginCode, title, status, repoPath, repoPathType, repoRefType, repoRef }: MarketItem) {
  const code = kind === 'plugin' ? { pluginCode: pluginCode ?? null } : { skillCode }
  return { expectedVersion: version ?? null, sourceCode, ...code, title, status, repoPath, repoPathType, repoRefType, repoRef }
}

async function deleteMarketCard(item: MarketItem) {
  const result = await request(cardPath(item), marketItemIdResponseSchema, write(reviewedCard(item), 'DELETE'))
  if (result.id !== item.id) throw new Error('删除响应与所选卡片不匹配')
}

export function deleteMarketCards(items: MarketItem[], session = currentSessionRevision()) {
  return runMarketBatch('删除', items.filter(item => !cardDeletionReason(item)), item => item.id, deleteMarketCard, session)
}

export function canUnlistCard(item: MarketItem) {
  return item.status === 'published'
}

export function unlistMarketCards(items: MarketItem[], session = currentSessionRevision()) {
  return runMarketBatch('下架', items.filter(canUnlistCard), item => item.id, async item => {
    const result = await request(cardPath(item), marketItemSchema,
      write({ status: 'unlisted', expected: reviewedCard(item) }, 'PATCH'))
    if (result.id !== item.id || result.kind !== item.kind || result.status !== 'unlisted') throw new Error('下架响应与所选卡片不匹配')
  }, session)
}
