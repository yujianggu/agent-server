import { defaultExpertIcon, type Expert } from '@agent-server/protocol'

type Builtin = Omit<Expert, 'pinned'> & { instruction: string }
const builtins: readonly Pick<Builtin, 'id' | 'code' | 'name' | 'description' | 'instruction'>[] = []

export function builtinExperts(): Builtin[] {
  return builtins.map((expert) => ({
    ...expert, icon: defaultExpertIcon, builtin: true, enabled: true, canManage: false, category: '研发协作', version: 1,
    folderId: null,
    skillIds: [], pluginIds: [],
  }))
}
