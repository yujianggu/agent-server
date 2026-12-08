import type { BusinessSystemDirectory } from '@agent-server/protocol'
import { businessSystemsUrl } from '../business-systems/model'
import type { QualityApplication, QualityProcess } from './catalog'

export function applicationDirectoryUrl(application: QualityApplication, directory?: BusinessSystemDirectory) {
  const systems = (directory?.categories ?? []).flatMap(({ id: categoryId, systems }) =>
    systems.map(({ id, name }) => ({ categoryId, systemId: id, name })))
  const exact = systems.find(({ systemId }) => systemId === application.code)
    ?? systems.find(({ systemId }) => systemId.toUpperCase() === application.code)
  if (exact) return businessSystemsUrl(exact)
  const aliases = systems.filter(({ name }) => name === application.title || name === application.title + '系统')
  return businessSystemsUrl(aliases.length === 1 ? aliases[0] : undefined)
}

export function appendQualityPrompt(draft: string, prompt: string) {
  const task = prompt.trim()
  if (!task || draft.trim() === task || draft.endsWith('\n\n' + task)) return draft
  const next = draft.trim() ? draft + '\n\n' + task : task
  return next.length <= 40_000 ? next : undefined
}

export function processTask(process: QualityProcess) {
  return [
    process.prompt,
    '参考流程：' + process.code + ' ' + process.title,
    '子流程：' + process.topics.join('、'),
    '流程卡片：' + process.source,
    '请区分流程卡片、制度原文与分析建议。无法访问或缺少资料时请指出缺口。',
  ].join('\n')
}
