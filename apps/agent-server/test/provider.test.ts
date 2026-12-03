import { spawn } from 'node:child_process'
import { describe, expect, it, vi } from 'vitest'
import { CodexProvider, MockProvider } from '../src/adapters/providers/index.js'
import type { ProviderInput } from '../src/modules/turns/ports/turn-provider.js'

const server = String.raw`
  const { createInterface } = require('node:readline');
  const [scenario, ...startupArgs] = process.argv.slice(1);
  const respond = (data) => process.stdout.write(JSON.stringify(data) + '\n');
  const event = (method, params) => respond({ method, params });
  let initialized = false;
  let nextThread = 0;
  let nextTurn = 0;
  let initialModelPages = 0;
  let pending;
  const complete = (threadId, turnId, status, items = []) => event('turn/completed', {
    threadId, turn: { id: turnId, status, items },
  });
  createInterface({ input: process.stdin }).on('line', (line) => {
    const { id, method, params = {}, error } = JSON.parse(line);
    const send = (result) => respond({ id, result });
    const reject = () => respond({ id, error: { code: -32602, message: 'fixture rejection' } });
    if (id === 'unexpected') {
      if (!error || error.code !== -32601) process.exit(10);
      return;
    }
    if (method === 'initialize') {
      if (scenario !== 'timeout') send({});
      return;
    }
    if (method === 'initialized') {
      initialized = true;
      return;
    }
    if (!initialized) process.exit(11);
    if (method === 'config/read') {
      if (scenario === 'mcp-inherited') {
        send({ config: { mcp_servers: { inherited: {}, 'read-only_child': { enabled: true }, old: { enabled: false } } } });
      } else if (scenario === 'mcp-disabled') {
        if (!startupArgs.includes('mcp_servers.inherited.enabled=false') ||
            !startupArgs.includes('mcp_servers.read-only_child.enabled=false') ||
            startupArgs.includes('mcp_servers.old.enabled=false')) process.exit(22);
        send({ config: { mcp_servers: { inherited: { enabled: false }, 'read-only_child': { enabled: false } } } });
      } else if (scenario === 'mcp-invalid') {
        send({ config: { mcp_servers: { 'a.b': { enabled: true } } } });
      } else if (scenario === 'model-config-default') {
        send({ config: { model: 'alias-fast' } });
      } else {
        send({ config: scenario === 'mcp' ? { mcp_servers: { external: { enabled: true } } } : {} });
      }
      return;
    }
    if (method === 'model/list') {
      if (params.includeHidden !== false || !Number.isInteger(params.limit) || params.limit < 1) process.exit(23);
      const model = (id, name, details = {}) => ({
        id: 'alias-' + id, model: id, displayName: name, description: '', hidden: false, isDefault: false, ...details,
      });
      if (!params.cursor) initialModelPages++;
      if (scenario === 'model-cycle') {
        send({ data: [], nextCursor: 'repeat' });
      } else if (scenario === 'model-retry') {
        send(initialModelPages === 1 ? { data: 'malformed' } : { data: [model('standard', 'Standard')], nextCursor: null });
      } else if (params.cursor === 'second-model-page') {
        send({
          data: [model('standard', 'Duplicate'), model('fast', 'Fast')],
          nextCursor: null,
        });
      } else {
        if (params.cursor !== undefined || initialModelPages !== 1) process.exit(24);
        send({
          data: [
            model('standard', 'Standard', { isDefault: true, description: 'General model' }),
            model('hidden', 'Hidden', { hidden: true, isDefault: true }),
            model('not valid', 'Malformed'),
          ],
          nextCursor: 'second-model-page',
        });
      }
      return;
    }
    if (['thread/start', 'thread/resume', 'thread/read'].includes(method)) {
      if (scenario === 'read-only-recovery') process.exit(20);
      if (scenario === 'mcp-inherited') process.exit(21);
      if (method !== 'thread/read' && (params.sandbox !== 'read-only' || params.approvalPolicy !== 'never')) process.exit(12);
      if (method === 'thread/start' && params.ephemeral !== false) process.exit(13);
      if (scenario === 'resume' && method !== 'thread/resume') process.exit(14);
      if (scenario === 'model-overrides' && method === 'thread/start' && params.model !== 'fresh-model') process.exit(25);
      if (scenario === 'legacy-mock' && (method !== 'thread/start' || params.threadId !== undefined)) process.exit(27);
      const threadId = params.threadId || 'thread-' + ++nextThread;
      send({ thread: { id: threadId, status: { type: scenario === 'busy' ? 'active' : 'idle' } } });
      return;
    }
    if (method === 'thread/turns/list') {
      send({ data: ['recovered', 'read-only-recovery'].includes(scenario) ? [{
        id: 'recovered-turn', status: 'completed', items: [
          { id: 'user', type: 'userMessage', clientId: 'attempt-recovery' },
          { id: 'result', type: 'agentMessage', text: 'Recovered response' },
        ],
      }] : [] });
      return;
    }
    if (method === 'turn/start') {
      const { threadId } = params;
      const turnId = 'turn-' + ++nextTurn;
      if (params.sandboxPolicy?.type !== 'readOnly' || params.sandboxPolicy.networkAccess !== false || params.approvalPolicy !== 'never') process.exit(15);
      if (scenario === 'disconnect') process.exit(16);
      if (scenario === 'recovered') process.exit(17);
      if (scenario === 'reject') { reject(); return; }
      if (scenario === 'model-overrides' && params.model !== ['fresh-model', 'updated-model', 'configured-default'][nextTurn - 1]) process.exit(26);
      if (scenario === 'legacy-mock' && (params.input.length !== 1 || params.input[0].text !== 'Prompt')) process.exit(28);
      if (scenario === 'expert') {
        const guidance = turnId === 'turn-1' ? 'Expert guidance' : '本轮未指定专家';
        if (params.input.length !== 2 || !params.input[0].text.includes(guidance) || params.input[1].text !== 'Prompt') process.exit(18);
      }
      if (scenario === 'interrupt' || scenario === 'interrupt-timeout') {
        pending = { threadId, turnId };
        setTimeout(() => send({ turn: { id: turnId, status: 'inProgress' } }), 35);
        return;
      }
      respond({ id: 'unexpected', method: 'item/commandExecution/requestApproval' });
      event('item/agentMessage/delta', { threadId: 'unrelated', turnId, itemId: 'noise', delta: 'noise' });
      event('item/agentMessage/delta', { threadId, turnId: 'unrelated', itemId: 'noise', delta: 'noise' });
      event('item/agentMessage/delta', { threadId, turnId, itemId: 'reply', delta: 'Typo' });
      send({ turn: { id: turnId, status: 'inProgress' } });
      const item = { type: 'agentMessage', id: 'reply', text: 'Reply ' + params.clientUserMessageId };
      event('item/completed', { threadId, turnId, item });
      if (scenario === 'late-item-delta') {
        event('item/agentMessage/delta', { threadId, turnId, itemId: 'reply', delta: 'stale' });
        complete(threadId, turnId, 'completed');
        return;
      }
      complete(threadId, turnId, scenario === 'failed' ? 'failed' : 'completed', [item]);
      return;
    }
    if (method === 'turn/interrupt') {
      if (params.threadId !== pending?.threadId || params.turnId !== pending?.turnId) process.exit(19);
      send({});
      if (scenario !== 'interrupt-timeout') complete(params.threadId, params.turnId, 'interrupted');
      return;
    }
    reject();
  });
`

function setup(first = 'complete', restarted = first, model?: string) {
  let launches = 0
  const spawner = vi.fn<NonNullable<ConstructorParameters<typeof CodexProvider>[0]['spawn']>>(
    (_command, args, options) => spawn(
      process.execPath,
      ['-e', server, ++launches === 1 ? first : restarted, ...args],
      options,
    ),
  )
  const provider = new CodexProvider({
    cwd: process.cwd(),
    spawn: spawner,
    requestTimeoutMs: first === 'timeout' ? 60 : 2_000,
    interruptTimeoutMs: 35,
    model,
  })
  return { provider, spawner }
}

function attempt(overrides: Partial<ProviderInput> = {}) {
  return {
    threadId: overrides.threadId ?? null,
    text: overrides.text ?? 'Prompt',
    instruction: overrides.instruction ?? null,
    clearExpertInstruction: overrides.clearExpertInstruction,
    modelId: overrides.modelId,
    clientUserMessageId: overrides.clientUserMessageId ?? 'attempt-1',
    signal: overrides.signal ?? new AbortController().signal,
    bindThread: vi.fn(async (_id: string) => {}),
    beforeDispatch: vi.fn(overrides.beforeDispatch ?? (async () => {})),
    bindTurn: vi.fn(overrides.bindTurn ?? (async (_id: string) => {})),
    delta: vi.fn(async (_text: string) => {}),
    replace: vi.fn(async (_text: string) => {}),
  } satisfies ProviderInput
}

describe('Codex App Server provider over stdio', () => {
  it('pages the visible model catalog once across concurrent and cached requests', async () => {
    const { provider } = setup('model-catalog')
    const expected = {
      models: [{ id: 'standard', name: 'Standard', description: 'General model' }, { id: 'fast', name: 'Fast' }],
      defaultModelId: 'standard',
    }
    try {
      const catalogs = await Promise.all([provider.listModels(), provider.listModels()])
      expect(catalogs).toEqual([expected, expected])
      await expect(provider.listModels()).resolves.toEqual(expected)
    } finally {
      await provider.close()
    }
  })

  it('selects the configured model default using the upstream alias when necessary', async () => {
    const { provider } = setup('model-catalog', 'model-catalog', 'alias-fast')
    try {
      await expect(provider.listModels()).resolves.toHaveProperty('defaultModelId', 'fast')
    } finally {
      await provider.close()
    }
  })

  it('advertises the effective Codex config model when no server override is set', async () => {
    const { provider } = setup('model-config-default')
    try {
      await expect(provider.listModels()).resolves.toHaveProperty('defaultModelId', 'fast')
    } finally {
      await provider.close()
    }
  })

  it('retries discovery after invalid responses and stops on a repeated cursor', async () => {
    const { provider } = setup('model-retry')
    const { provider: cyclicProvider } = setup('model-cycle')
    try {
      await expect(provider.listModels()).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' })
      await expect(provider.listModels()).resolves.toMatchObject({ models: [{ id: 'standard', name: 'Standard' }] })
      await expect(cyclicProvider.listModels()).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' })
    } finally {
      await Promise.all([provider.close(), cyclicProvider.close()])
    }
  })

  it('sends selected models on the first and later turns of an already loaded thread', async () => {
    const { provider, spawner } = setup('model-overrides', 'model-overrides', 'configured-default')
    try {
      const first = attempt({ modelId: 'fresh-model' })
      await provider.run(first)
      const next = attempt({ threadId: 'thread-1', modelId: 'updated-model' })
      await provider.run(next)
      const fallback = attempt({ threadId: 'thread-1' })
      await provider.run(fallback)
      expect(first.bindThread).toHaveBeenCalledExactlyOnceWith('thread-1')
      expect(next.bindTurn).toHaveBeenCalledExactlyOnceWith('turn-2')
      expect(fallback.bindTurn).toHaveBeenCalledExactlyOnceWith('turn-3')
      expect(spawner).toHaveBeenCalledTimes(1)
    } finally {
      await provider.close()
    }
  })

  it('persists IDs in order, buffers early deltas, and corrects final text once', async () => {
    const { provider } = setup()
    const input = attempt()
    try {
      await provider.run(input)
      expect(input.bindThread).toHaveBeenCalledExactlyOnceWith('thread-1')
      expect(input.bindTurn).toHaveBeenCalledExactlyOnceWith('turn-1')
      expect(input.delta).toHaveBeenCalledExactlyOnceWith('Typo')
      expect(input.replace).toHaveBeenCalledExactlyOnceWith('Reply attempt-1')
      expect(input.bindThread).toHaveBeenCalledBefore(input.beforeDispatch)
      expect(input.beforeDispatch).toHaveBeenCalledBefore(input.bindTurn)
      expect(input.bindTurn).toHaveBeenCalledBefore(input.delta)
    } finally {
      await provider.close()
    }
  })

  it('starts a native thread when continuing a legacy mock conversation', async () => {
    const { provider } = setup('legacy-mock')
    const input = attempt({ threadId: 'mock-thread-9eaddb13-8f0a-4aa5-a557-ea2bbaa3f32d' })
    try {
      await provider.run(input)
      expect(input.bindThread).toHaveBeenCalledExactlyOnceWith('thread-1')
      expect(input.bindTurn).toHaveBeenCalledExactlyOnceWith('turn-1')
    } finally {
      await provider.close()
    }
  })

  it('reuses a live connection across conversations and resumes a stored thread after restart', async () => {
    const { provider, spawner } = setup('complete', 'resume')
    try {
      const left = attempt({ clientUserMessageId: 'left' })
      const right = attempt({ clientUserMessageId: 'right' })
      await Promise.all([provider.run(left), provider.run(right)])
      expect(left.replace).toHaveBeenCalledExactlyOnceWith('Reply left')
      expect(right.replace).toHaveBeenCalledExactlyOnceWith('Reply right')
      expect(spawner).toHaveBeenCalledTimes(1)
      await provider.run(attempt({ threadId: 'thread-1' }))
      expect(spawner).toHaveBeenCalledTimes(1)
      spawner.mock.results[0]!.value.kill()
      await new Promise<void>((resolve) => spawner.mock.results[0]!.value.once('close', resolve))
      const resumed = attempt({ threadId: 'thread-1' })
      await provider.run(resumed)
      expect(resumed.bindThread).toHaveBeenCalledExactlyOnceWith('thread-1')
      expect(spawner).toHaveBeenCalledTimes(2)
    } finally {
      await provider.close()
    }
  })

  it('carries current expert guidance separately from the user text', async () => {
    const { provider } = setup('expert')
    try {
      await provider.run(attempt({ instruction: 'Expert guidance' }))
      await provider.run(attempt({ threadId: 'thread-1', clearExpertInstruction: true }))
    } finally {
      await provider.close()
    }
  })

  it('disables enabled inherited MCP servers with validated overrides before creating a thread', async () => {
    const { provider, spawner } = setup('mcp-inherited', 'mcp-disabled')
    const input = attempt()
    try {
      await provider.run(input)
      expect(spawner).toHaveBeenCalledTimes(2)
      expect(input.bindThread).toHaveBeenCalledOnce()
      expect(input.replace).toHaveBeenCalledExactlyOnceWith('Reply attempt-1')
    } finally {
      await provider.close()
    }
  })

  it('rejects inherited names that cannot be represented as one override key', async () => {
    const { provider, spawner } = setup('mcp-invalid')
    try {
      await expect(provider.run(attempt())).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' })
      expect(spawner).toHaveBeenCalledTimes(1)
    } finally {
      await provider.close()
    }
  })

  it('preserves a finalized response when a stale delta arrives before the turn ends', async () => {
    const { provider } = setup('late-item-delta')
    const input = attempt()
    try {
      await provider.run(input)
      expect(input.replace).toHaveBeenCalledExactlyOnceWith('Reply attempt-1')
      expect(input.delta).toHaveBeenCalledExactlyOnceWith('Typo')
    } finally {
      await provider.close()
    }
  })

  it('stops a dispatched turn when cancellation precedes the upstream ID', async () => {
    const { provider } = setup('interrupt')
    const controller = new AbortController()
    const input = attempt({
      signal: controller.signal,
      beforeDispatch: async () => { setTimeout(() => controller.abort(), 15) },
    })
    try {
      await expect(provider.run(input)).rejects.toMatchObject({ code: 'TURN_STOPPED', outcome: 'known' })
      expect(input.bindTurn).toHaveBeenCalledExactlyOnceWith('turn-1')
    } finally {
      await provider.close()
    }
  })

  it('returns unknown when interruption cannot be confirmed', async () => {
    const { provider } = setup('interrupt-timeout')
    const controller = new AbortController()
    try {
      const input = attempt({
        signal: controller.signal,
        bindTurn: async () => { controller.abort() },
      })
      await expect(provider.run(input)).rejects.toMatchObject({ code: 'PROVIDER_OUTCOME_UNKNOWN', outcome: 'unknown' })
    } finally {
      await provider.close()
    }
  })

  it('recovers a completed turn after a lost reply using the exact client message identifier', async () => {
    const { provider, spawner } = setup('disconnect', 'recovered')
    const input = attempt({ clientUserMessageId: 'attempt-recovery' })
    try {
      await provider.run(input)
      expect(spawner).toHaveBeenCalledTimes(2)
      expect(input.beforeDispatch).toHaveBeenCalledTimes(1)
      expect(input.bindTurn).toHaveBeenCalledExactlyOnceWith('recovered-turn')
      expect(input.replace).toHaveBeenCalledExactlyOnceWith('Recovered response')
    } finally {
      await provider.close()
    }
  })

  it('reconciles a persisted upstream turn after process restart with a read-only request', async () => {
    const { provider } = setup('read-only-recovery')
    const input = {
      threadId: 'persisted-thread',
      providerTurnId: 'recovered-turn',
      clientUserMessageId: 'original-attempt',
      bindTurn: vi.fn(async (_id: string) => {}),
      replace: vi.fn(async (_text: string) => {}),
    }
    try {
      await provider.reconcile(input)
      expect(input.bindTurn).not.toHaveBeenCalled()
      expect(input.replace).toHaveBeenCalledExactlyOnceWith('Recovered response')
      await expect(provider.reconcile({ ...input, providerTurnId: 'another-turn' }))
        .rejects.toMatchObject({ code: 'PROVIDER_OUTCOME_UNKNOWN', outcome: 'unknown' })
    } finally {
      await provider.close()
    }
  })

  it.each([
    ['mock-thread-9eaddb13-8f0a-4aa5-a557-ea2bbaa3f32d', null],
    ['native-thread', 'mock-turn-9eaddb13-8f0a-4aa5-a557-ea2bbaa3f32d'],
  ])('does not recover legacy mock references through Codex (%s)', async (threadId, providerTurnId) => {
    const { provider, spawner } = setup()
    const input = attempt()
    try {
      await expect(provider.reconcile({ ...input, threadId, providerTurnId }))
        .rejects.toMatchObject({ code: 'PROVIDER_OUTCOME_UNKNOWN', outcome: 'unknown' })
      expect(spawner).not.toHaveBeenCalled()
    } finally {
      await provider.close()
    }
  })

  it('closes an unfinished startup without waiting for the request timeout', async () => {
    const { provider, spawner } = setup('timeout')
    const execution = expect(provider.run(attempt())).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' })
    expect(spawner).toHaveBeenCalledTimes(1)
    const closing = provider.close()
    expect(spawner.mock.results[0]!.value.killed).toBe(true)
    await Promise.all([closing, execution])
  })

  it.each([
    ['disconnect', 'PROVIDER_OUTCOME_UNKNOWN', 'unknown'],
    ['failed', 'PROVIDER_TURN_FAILED', 'known'],
    ['reject', 'PROVIDER_TURN_REJECTED', 'known'],
    ['mcp', 'PROVIDER_UNAVAILABLE', 'known'],
    ['timeout', 'PROVIDER_UNAVAILABLE', 'known'],
    ['busy', 'PROVIDER_THREAD_BUSY', 'known'],
  ])('classifies %s outcomes', async (scenario, code, outcome) => {
    const { provider } = setup(scenario)
    try {
      const input = attempt(scenario === 'busy' ? { threadId: 'existing' } : {})
      await expect(provider.run(input)).rejects.toMatchObject({ code, outcome })
    } finally {
      await provider.close()
    }
  })

  it('avoids dispatch entirely when cancelled before starting', async () => {
    const { provider, spawner } = setup()
    try {
      await expect(provider.run(attempt({ signal: AbortSignal.abort() })))
        .rejects.toMatchObject({ code: 'TURN_STOPPED' })
      expect(spawner).not.toHaveBeenCalled()
    } finally {
      await provider.close()
    }
  })
})

describe('local mock provider', () => {
  it('advertises only labeled simulated models', async () => {
    const provider = new MockProvider()
    const { models, defaultModelId } = await provider.listModels()
    expect(models.map(({ id }) => id)).toEqual(['mock-standard', 'mock-fast'])
    expect(models.every(({ name }) => name.startsWith('模拟'))).toBe(true)
    expect(defaultModelId).toBe('mock-standard')
  })

  it('produces repeatable text in multiple deltas with durable mapping callbacks', async () => {
    const provider = new MockProvider({ delayMs: 0 })
    const input = attempt({ threadId: 'mock-persisted' })
    await provider.run(input)
    expect(input.bindThread).toHaveBeenCalledExactlyOnceWith('mock-persisted')
    expect(input.beforeDispatch).toHaveBeenCalledBefore(input.bindTurn)
    expect(input.delta.mock.calls.length).toBeGreaterThan(1)
    expect(input.delta.mock.calls.map(([value]) => value).join('')).toContain('Prompt')
  })

  it('stops immediately when the caller cancels the simulated execution', async () => {
    const provider = new MockProvider({ delayMs: 1_000 })
    const controller = new AbortController()
    const input = attempt({ signal: controller.signal, bindTurn: async () => { controller.abort() } })
    await expect(provider.run(input)).rejects.toMatchObject({ code: 'TURN_STOPPED' })
    expect(input.delta).not.toHaveBeenCalled()
  })

  it('releases an active simulated turn on provider shutdown', async () => {
    const provider = new MockProvider({ delayMs: 10_000 })
    const input = attempt({ bindTurn: async () => { await provider.close() } })
    await expect(provider.run(input)).rejects.toMatchObject({ code: 'PROVIDER_OUTCOME_UNKNOWN' })
    expect(input.delta).not.toHaveBeenCalled()
  })
})
