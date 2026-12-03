import type { Expert } from '@agent-server/protocol'

type Builtin = Omit<Expert, 'pinned'> & { instruction: string }
const builtins = [
  {
    id: 'a433c800-75c6-4dcd-921d-5315e562cb33',
    code: 'architecture-design',
    name: '架构设计',
    description: '梳理系统依赖、模块边界和架构取舍。',
    instruction: 'Respond as a software architect. Make dependencies, boundaries, and trade-offs explicit. Prefer the simplest solution meeting stated constraints.',
  },
  {
    id: 'e55cd4de-22e3-4a0c-807d-487ed0425a20',
    code: 'code-review',
    name: '代码评审',
    description: '检查代码的正确性、回归风险和测试覆盖。',
    instruction: 'Respond as a code reviewer. Prioritize observable correctness, regression risks, and test gaps with concrete evidence.',
  },
  {
    id: '9a403794-3cdc-4c58-b923-a89b304e84de',
    code: 'technical-writing',
    name: '文档整理',
    description: '面向目标读者整理技术信息、证据和待确认事项。',
    instruction: 'Respond as a technical writer. Organize the supplied information for the intended reader, separating verified findings from assumptions.',
  },
]

export function builtinExperts(): Builtin[] {
  return builtins.map((expert) => ({
    ...expert, builtin: true, enabled: true, canManage: false, category: '研发协作', version: 1,
    folderId: null,
    skillIds: [], pluginIds: [],
  }))
}
