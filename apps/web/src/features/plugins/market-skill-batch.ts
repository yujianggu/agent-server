import { marketItemIdResponseSchema, marketItemSchema, type MarketItem } from '@agent-server/protocol'
import { currentSessionRevision, request, write } from '../../api/client'
import { runMarketBatch } from './market-batch'

export function skillDeletionReason(item: MarketItem) {
  if (item.status === 'published' || item.deletionBlocker === 'published') return '卡片已上架，请先下架。'
  if (item.deletionBlocker === 'sync') return '来源正在同步，请等待同步完成后重新检查。'
  if (item.deletionBlocker === 'installed' || item.installationCount) return '仍有个人、项目或系统安装，请先卸载。'
  if (item.deletionBlocker === 'pending') return '有待处理的 Git 任务，请等待任务完成后重新检查。'
  if (item.kind !== 'skill' || item.deletionBlocker !== null) return '无法核实删除条件，请刷新列表后再试。'
}

function reviewedSkill({ version, sourceCode, skillCode, title, status, repoPath, repoPathType, repoRefType, repoRef }: MarketItem) {
  return { expectedVersion: version ?? null, sourceCode, skillCode, title, status, repoPath, repoPathType, repoRefType, repoRef }
}

async function deleteSkillCard(item: MarketItem) {
  const result = await request('/admin/skills/items/' + encodeURIComponent(item.id), marketItemIdResponseSchema, write(reviewedSkill(item), 'DELETE'))
  if (result.id !== item.id) throw new Error('删除响应与所选卡片不匹配')
}

export function deleteSkillCards(items: MarketItem[], session = currentSessionRevision()) {
  return runMarketBatch('删除', items.filter(item => !skillDeletionReason(item)), item => item.id, deleteSkillCard, session)
}

export function canUnlistSkill(item: MarketItem) {
  return item.kind === 'skill' && item.status === 'published'
}

export function unlistSkillCards(items: MarketItem[], session = currentSessionRevision()) {
  return runMarketBatch('下架', items.filter(canUnlistSkill), item => item.id, async item => {
    const result = await request('/admin/skills/items/' + encodeURIComponent(item.id), marketItemSchema,
      write({ status: 'unlisted', expected: reviewedSkill(item) }, 'PATCH'))
    if (result.id !== item.id || result.status !== 'unlisted') throw new Error('下架响应与所选卡片不匹配')
  }, session)
}
