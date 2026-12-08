import {
  Aperture, BadgeCheck, ClipboardCheck, ClipboardList, Factory, GitPullRequest, Layers3,
  LifeBuoy, ScanLine, Settings2, ShieldCheck, Workflow,
} from 'lucide-react'

export const qualityProcesses = [
  {
    code: '2.15.1', short: 'PQA', title: '产品端到端质量', icon: Layers3, tone: 'mint',
    source: 'https://process.chehejia.com/process-query/1760/3?version=1.1&processCode=2.15.1&tab=detail',
    summary: '贯穿开发、验证与生命周期运营，推动质量策划落地。',
    topics: ['管理质量策略', '管理开发过程质量保证', '管理质量安全控制与验证', '管理生命周期质量安全运营', '管理质量专项'],
    applications: ['TPQM', 'COP', 'QSAS', 'AQMS'],
    prompt: '请按 PQA 产品端到端质量流程，梳理我提供的质量任务涉及的环节、需要准备的交付物与验证证据，并标出需要进一步确认的事项。',
  },
  {
    code: '2.15.2', short: 'QTR', title: '问题解决及回溯', icon: Workflow, tone: 'amber',
    source: 'https://process.chehejia.com/process-query/1761/3?version=1.0&processCode=2.15.2&tab=detail',
    summary: '从质量信号、根因与处置，到措施验证和防再发。',
    topics: ['管理质量反馈及预分析', '管理根因分析及处置方案', '管理质量回溯', '管理云端监控预警', '管理智能驾驶云端安全接管', '管理用户安全及案件'],
    applications: ['PQCP', 'QWO', 'AQMS'],
    prompt: '请按 QTR 问题解决及回溯流程，基于我提供的记录梳理反馈、预分析、根因、处置、验证及防再发证据，并标出缺项。',
  },
  {
    code: '2.15.3', short: '质量工程', title: '质量工程', icon: Settings2, tone: 'blue',
    source: 'https://process.chehejia.com/process-query/1762/3?version=1.0&processCode=2.15.3&tab=detail',
    summary: '以工具、系统、检测设备和人员能力支撑质量工作。',
    topics: ['管理质量工具', '管理质量成本', '管理质量系统', '管理质量设备', '管理质量人员能力', '管理质量度量与解析'],
    applications: ['TPQM', 'COP'],
    prompt: '请按质量工程流程，分析我提供的任务涉及的质量工具、系统、检测设备或人员能力，并列出待确认的输入与交付物。',
  },
  {
    code: '2.15.4', short: '质量体系', title: '质量体系', icon: ShieldCheck, tone: 'purple',
    source: 'https://process.chehejia.com/process-query/1763/3?version=1.0&processCode=2.15.4&tab=detail',
    summary: '查找法规、体系、审核及标准，明确质量治理依据。',
    topics: ['管理政策法规研究', '管理质量安全体系', '管理质量审核', '管理质量战略与解码', '管理质量标准', '管理问题等级定义'],
    applications: [],
    prompt: '请按质量体系流程，梳理我提供的事项应核对的法规、体系、审核、标准及问题等级依据。请标出资料版本与待确认项。',
  },
] as const

export const qualityApplications = [
  {
    code: 'PQCP', title: '质量问题管理', icon: GitPullRequest, tone: 'mint', domain: 'QTR 问题解决及回溯',
    summary: '问题分级、协同处置与闭环跟踪。',
    detail: '围绕质量问题组织分析、方案、措施验证与关闭，关联工单承接执行。',
  },
  {
    code: 'QWO', title: '质量工单', icon: ClipboardList, tone: 'amber', domain: 'QTR 执行基座',
    summary: '跨团队工单流转与处理记录。',
    detail: '承载通用工单流转，记录派发、处理、交接与完成情况，为问题闭环提供执行证据。',
  },
  {
    code: 'TPQM', title: '试制质量管理', icon: ScanLine, tone: 'blue', domain: 'PQA 研发与试制',
    summary: '试制质量策划、检查与验证。',
    detail: '支撑试制质量任务、检查标准和试制检查，并管理工程样件评估（ESA）等验证活动。',
  },
  {
    code: 'COP', title: '质量一致性管理', icon: Factory, tone: 'mint', domain: 'PQA 制造质量',
    summary: '生产一致性核查与整车审核。',
    detail: '支撑制造质量控制，涵盖产品一致性标准、过程核查和整车审核。',
  },
  {
    code: 'AQMS', title: '售后质量管理', icon: LifeBuoy, tone: 'purple', domain: 'PQA 售后与生命周期',
    summary: '售后质量信号、调查与运营。',
    detail: '汇集服务场景中的质量信号，为问题识别、调查分析和生命周期运营提供线索。',
  },
  {
    code: 'QSAS', title: '质量专项', icon: ClipboardCheck, tone: 'amber', domain: 'PQA 质量专项',
    summary: '专项活动、里程碑及交付跟踪。',
    detail: '组织质量专项与活动模板，跟踪专项关键节点和交付，支撑 NUDD 等专项工作。',
  },
] as const

export const qualitySuggestions = [
  { label: '查问题等级', icon: BadgeCheck, prompt: '请梳理质量问题分级需要核对的维度与依据，并标出需要查阅的制度版本及专业判级规则。' },
  { label: '分析问题闭环', icon: Aperture, prompt: qualityProcesses[1].prompt },
  { label: '梳理试制质量', icon: ScanLine, prompt: '请根据我提供的试制阶段和车型，梳理 TPQM 相关的试制检查、验证与质量交付物。' },
] as const

export type QualityProcess = typeof qualityProcesses[number]
export type QualityApplication = typeof qualityApplications[number]
