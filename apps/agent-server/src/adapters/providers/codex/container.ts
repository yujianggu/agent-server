import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { delimiter, isAbsolute } from 'node:path'
import type { CodexContainerConfig } from '../../../auth-config.js'
import { ProviderFailure, type ProviderInput, type ProviderReconcileInput, type TurnProvider } from '../../../modules/turns/ports/turn-provider.js'
import { CodexProvider } from './adapter.js'
import type { SpawnCodex } from './connection.js'
import { prepareWorkingDirectory, prepareConversationState } from './working-directory.js'

interface ProcessIdentity {
  uid: number
  gid: number
}

function hostIdentity(): ProcessIdentity {
  if (!process.getuid || !process.getgid) throw new Error('Managed Codex containers require a POSIX host')
  return { uid: process.getuid(), gid: process.getgid() }
}

type Conversation = Pick<ProviderInput, 'scope' | 'conversationId'>

function mountSource(path: string) {
  if (!isAbsolute(path) || /["\x00-\x1f\x7f]/.test(path)) throw new Error('Invalid Codex mount path')
  // Docker parses --mount as CSV. Keep commas in a project name within the source field.
  const source = 'src=' + path
  return path.includes(',') ? '"' + source + '"' : source
}

export function dockerCommand(config: CodexContainerConfig, workspace: string, state: string, codexArgs: string[],
  identity: ProcessIdentity, chat: Conversation) {
  const gateway = {
    name: 'Agent Server', base_url: config.gatewayUrl, wire_api: 'responses', env_key: 'AGENT_CODEX_GATEWAY_TOKEN',
    requires_openai_auth: false, supports_websockets: false,
  }
  const settings = Object.entries(gateway).flatMap(([key, value]) => ['-c', 'model_providers.agent_gateway.' + key + '=' + JSON.stringify(value)])
  // Docker reserves the name atomically, even if the previous Agent Server lost its connection.
  const { workspaceId, userId, projectId } = chat.scope
  const key = JSON.stringify([workspaceId, userId, projectId, chat.conversationId]).toLowerCase()
  const name = 'agent-codex-' + createHash('sha256').update(key).digest('hex').slice(0, 48)
  const args = [
    '--host=unix:///var/run/docker.sock', 'run', '--name=' + name, '--rm', '--interactive', '--init', '--pull=never', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges',
    '--user=' + identity.uid + ':' + identity.gid, '--network=' + config.network, '--pids-limit=128', '--memory=1g', '--cpus=1',
    '--tmpfs=/tmp:rw,nosuid,nodev,size=128m,mode=1777', '--workdir=/workspace',
    '--mount', 'type=bind,' + mountSource(workspace) + ',dst=/workspace,readonly,bind-recursive=disabled',
    '--mount', 'type=bind,' + mountSource(state) + ',dst=/codex-state,bind-recursive=disabled',
    '--env', 'HOME=/tmp', '--env', 'CODEX_HOME=/codex-state', '--env', 'AGENT_CODEX_GATEWAY_TOKEN',
    // The deadline also runs when the Docker client or Agent Server disappears.
    '--entrypoint=/usr/bin/timeout', config.image, '--kill-after=10s', '10m', 'codex', ...codexArgs,
    '-c', 'model_provider="agent_gateway"', ...settings, '-c', 'model=' + JSON.stringify(config.model),
    '-c', 'projects."/workspace".trust_level="untrusted"', '-c', 'features.memories=false',
    '-c', 'shell_environment_policy.inherit="none"', '-c', 'features.shell_snapshot=false', '-c', 'features.unified_exec=false',
    '-c', 'features.skip_host_skill_discovery=true', '-c', 'features.skill_mcp_dependency_install=false',
  ]
  // The Docker client forwards only the named gateway token. The token never appears in argv.
  const path = (process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin').split(delimiter).filter(isAbsolute).join(delimiter)
  return { args, env: { PATH: path, AGENT_CODEX_GATEWAY_TOKEN: config.gatewayToken } }
}

export class ContainerCodexProvider implements TurnProvider {
  private readonly active = new Set<CodexProvider>()
  private closed = false
  private readonly identity: ProcessIdentity

  constructor(private readonly root: string, private readonly config: CodexContainerConfig,
    private readonly options: { start?: SpawnCodex; identity?: ProcessIdentity; namedWorkspaceRoot?: string } = {}) {
    this.identity = options.identity ?? hostIdentity()
    if (this.identity.uid === 0 || this.identity.gid === 0) throw new Error('Managed Codex requires a non-root service account')
  }

  async listModels() {
    const model = this.config.model
    return { models: [{ id: model, name: model }], defaultModelId: model }
  }

  async run(input: ProviderInput) {
    if (input.modelId && input.modelId !== this.config.model) throw new ProviderFailure('PROVIDER_UNAVAILABLE')
    return this.execute(await this.prepare(input), provider => provider.run(input))
  }

  async reconcile(input: ProviderReconcileInput) {
    const provider = await this.prepare(input).catch(() => {
      throw new ProviderFailure('PROVIDER_OUTCOME_UNKNOWN', 'unknown')
    })
    return this.execute(provider, worker => worker.reconcile(input))
  }

  private async prepare(input: Conversation) {
    if (this.closed) throw new ProviderFailure('PROVIDER_UNAVAILABLE')
    const stateRoot = this.root + '.codex-state'
    await mkdir(stateRoot, { recursive: true, mode: 0o700 })
    const [workspace, state] = await Promise.all([
      prepareWorkingDirectory(this.root, input.scope, this.options.namedWorkspaceRoot),
      prepareConversationState(stateRoot, input.scope, input.conversationId),
    ])
    if (this.closed) throw new ProviderFailure('PROVIDER_UNAVAILABLE')
    const start = this.options.start ?? spawn
    const provider = new CodexProvider({
      cwd: this.root, model: this.config.model, isolatedWorkspace: { scope: input.scope, cwd: '/workspace' },
      spawn: (_command, args, options) => {
        const docker = dockerCommand(this.config, workspace, state, args, this.identity, input)
        return start('docker', docker.args, { ...options, env: docker.env })
      },
    })
    this.active.add(provider)
    return provider
  }

  private async execute(provider: CodexProvider, action: (provider: CodexProvider) => Promise<void>) {
    try { await action(provider) } finally {
      try { await provider.close() } finally { this.active.delete(provider) }
    }
  }

  async close() {
    this.closed = true
    await Promise.all([...this.active].map(provider => provider.close()))
  }
}
