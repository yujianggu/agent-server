export interface Plugin {
  id: string
  name: string
  summary: string
  group: '热门' | '新品推荐' | '小型企业'
  color: string
  skills: string[]
  capabilities: string[]
}

export const catalog: Plugin[] = [
  {
    id: 'gmail', name: 'Gmail', group: '热门', color: '#c83c32',
    summary: 'Read and manage Gmail',
    skills: [], capabilities: ['搜索收件箱', '阅读邮件会话', '起草回复'],
  },
  {
    id: 'google-drive', name: 'Google Drive', group: '热门', color: '#188653',
    summary: 'Drive, Docs, Sheets or Slides',
    skills: [], capabilities: ['搜索文件', '阅读 Google Docs', '查找 Sheets 和 Slides'],
  },
  {
    id: 'google-calendar', name: 'Google Calendar', group: '热门', color: '#2869d5',
    summary: 'Manage Google Calendar events',
    skills: [], capabilities: ['查看日历', '查找空闲时段', '创建日程'],
  },
  {
    id: 'slack', name: 'Slack', group: '热门', color: '#7a317a',
    summary: 'Read and manage Slack',
    skills: [], capabilities: ['搜索消息', '阅读频道', '查看讨论串'],
  },
  {
    id: 'github', name: 'GitHub', group: '热门', color: '#151515',
    summary: 'Triage PRs, issues, CI, and publish flows',
    skills: [], capabilities: ['查看合并请求', '跟踪 Issues', '查看 CI 运行记录'],
  },
  {
    id: 'outlook-email', name: 'Outlook Email', group: '热门', color: '#0766b9',
    summary: 'Triage Outlook inboxes',
    skills: [], capabilities: ['搜索邮件', '阅读会话', '整理收件箱'],
  },
  {
    id: 'shop', name: 'Shop', group: '新品推荐', color: '#5a31f4',
    summary: 'Shop millions of stores',
    skills: [], capabilities: ['搜索商品', '浏览店铺'],
  },
  {
    id: 'best-buy', name: 'Best Buy', group: '新品推荐', color: '#154aba',
    summary: 'Discovery & suggestions',
    skills: [], capabilities: ['发现电子产品', '查看商品推荐'],
  },
  {
    id: 'booking-com', name: 'Booking.com', group: '新品推荐', color: '#003580',
    summary: 'Find all best stays and more.',
    skills: [], capabilities: ['搜索住宿', '比较住宿选择'],
  },
  {
    id: 'icloud-mail', name: 'iCloud Mail', group: '新品推荐', color: '#1676cf',
    summary: 'Read and manage iCloud email',
    skills: [], capabilities: ['查找邮件', '阅读会话', '整理邮件'],
  },
  {
    id: 'icloud-calendar', name: 'iCloud Calendar', group: '新品推荐', color: '#bd3543',
    summary: 'Read and manage iCloud events',
    skills: [], capabilities: ['浏览活动', '安排日程', '更新事件'],
  },
  {
    id: 'elevenlabs', name: 'ElevenLabs', group: '新品推荐', color: '#242424',
    summary: 'Voice agents and media',
    skills: [], capabilities: ['合成语音', '选择音色', '制作旁白'],
  },
  {
    id: 'shotproof', name: 'Shotproof', group: '小型企业', color: '#4164ba',
    summary: '把页面截图转成网页原型，并校验视觉差异。',
    skills: ['截图转网页'], capabilities: ['生成网页原型', '比较渲染结果'],
  },
]

export function searchPlugins(plugins: readonly Plugin[], query: string): Plugin[] {
  const term = query.trim().toLowerCase()
  return plugins.filter(plugin =>
    [plugin.name, plugin.summary, plugin.group, ...plugin.skills, ...plugin.capabilities]
      .some(field => field.toLowerCase().includes(term)),
  )
}

export function parseSavedPlugins(raw: string | null): string[] {
  if (raw === null) return ['github', 'gmail']
  try {
    const saved: unknown = JSON.parse(raw)
    if (!Array.isArray(saved)) return []
    const known = new Set(catalog.map(plugin => plugin.id))
    return [...new Set(saved.filter((id): id is string => typeof id === 'string' && known.has(id)))]
  } catch {
    return []
  }
}
