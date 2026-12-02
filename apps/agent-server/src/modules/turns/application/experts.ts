const experts = [
  {
    id: 'a433c800-75c6-4dcd-921d-5315e562cb33',
    name: '架构设计',
    instruction: 'Respond as a software architect. Make dependencies, boundaries, and trade-offs explicit. Prefer the simplest solution meeting stated constraints.',
  },
  {
    id: 'e55cd4de-22e3-4a0c-807d-487ed0425a20',
    name: '代码评审',
    instruction: 'Respond as a code reviewer. Prioritize observable correctness, regression risks, and test gaps with concrete evidence.',
  },
  {
    id: '9a403794-3cdc-4c58-b923-a89b304e84de',
    name: '文档整理',
    instruction: 'Respond as a technical writer. Organize the supplied information for the intended reader, separating verified findings from assumptions.',
  },
]

export const expertOptions = experts.map(({ id, name }) => ({ id, name }))

export function expertInstruction(id: string | null | undefined): string | null {
  return experts.find(expert => expert.id === id)?.instruction ?? null
}
