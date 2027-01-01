import { beforeEach, describe, expect, test, vi } from 'vitest'

/*
 * A message to a chat the agent already has, in a sandbox that's up: the run
 * is got ready while the message is being saved, the agent gets it only once
 * it is, and one sent while the agent works goes straight to it.
 */

type Row = Record<string, unknown>
const state = vi.hoisted(() => ({
  chat: {} as Row,
  task: {} as Row,
  /** Database calls, as they're made: "taskMessage.create" and what with. */
  calls: [] as { op: string; args: Record<string, any> }[],
  /** Holds the message's saves until let go. */
  saving: null as Promise<void> | null,
  daemon: [] as { method: string; params: Record<string, any>; held: boolean }[],
  follow: null as null | { onEvent: (name: string, data: unknown) => void; onDisconnect: () => void },
  /** Whether the sandbox's daemon is connected, and what waking it waits for. */
  connected: true,
  waking: null as Promise<void> | null,
  wakes: 0,
  /** What starting the agent answers, in turn; then it just starts. */
  starts: [] as Error[],
  starting: null as Promise<void> | null,
}))

vi.mock('../src/lib/prisma.js', () => {
  const answers: Record<string, (args: any) => unknown> = {
    'task.findFirst': () => state.task,
    'task.update': () => state.task,
    'taskChat.findFirst': () => ({ ...state.chat }),
    'taskChat.updateMany': ({ where, data }) => {
      if (where.status?.not === 'RUNNING' && state.chat.status === 'RUNNING') return { count: 0 }
      Object.assign(state.chat, data)
      return { count: 1 }
    },
    'taskChat.update': ({ data }) => Object.assign(state.chat, data),
    'taskMessage.create': async ({ data }) => {
      await state.saving
      return { id: data.id }
    },
    'taskMessage.findMany': () => [],
    'taskMessage.update': () => ({ id: 'm' }),
    'taskMessage.updateMany': () => ({ count: 1 }),
    'taskMessage.findUniqueOrThrow': () => ({ id: 'm' }),
    'providerCredential.findUnique': () => ({ limits: null }),
    'taskAttachment.findMany': () => [],
  }
  const model = (name: string) =>
    new Proxy(
      {},
      {
        get: (_target, method: string) => async (args: Record<string, any>) => {
          const op = `${name}.${method}`
          state.calls.push({ op, args })
          return (await answers[op]?.(args)) ?? null
        },
      },
    )
  const transaction = (work: Promise<unknown>[] | ((db: unknown) => unknown)) =>
    typeof work === 'function' ? work(new Proxy({}, { get: (_target, name: string) => model(name) })) : Promise.all(work)
  return {
    prisma: new Proxy(
      {},
      {
        get: (_target, name: string) => (name === '$transaction' ? transaction : name === '$executeRaw' ? async () => 0 : model(name)),
      },
    ),
  }
})
vi.mock('../src/services/daemon-gateway.js', () => ({
  daemonStatus: () => ({ connected: state.connected }),
  followDaemon: (_id: string, follow: typeof state.follow) => {
    state.follow = follow
    return () => {}
  },
  notifyDaemon: vi.fn(),
  waitForDaemon: async () => true,
  callDaemon: vi.fn(async () => ({ events: [] })),
}))
vi.mock('../src/services/daemon-service.js', () => ({
  ensureDaemon: async () => {
    state.wakes++
    await state.waking
    state.connected = true
    Object.assign(state.task.sandbox as Row, { status: 'RUNNING' })
  },
  callSandbox: async (_user: string, _id: string, method: string, params: Record<string, any>, options?: { held?: unknown }) => {
    state.daemon.push({ method, params, held: !!options?.held })
    if (method === 'exec') return { exitCode: 0, stdout: '', stderr: '' }
    const refused = method === 'agent.start' && state.starts.shift()
    if (refused) throw refused
    if (method === 'agent.start') await state.starting
    return method === 'agent.steer' ? { taken: true } : { started: true }
  },
}))
vi.mock('../src/services/sandbox-service.js', () => ({
  refreshSandbox: async () => state.task.sandbox,
  holdSandbox: async () => ({ touch: () => {}, awake: (_ms: number, fn: () => unknown) => fn() }),
}))
vi.mock('../src/services/credential-service.js', () => ({
  agentSetup: () => ({ env: {} }),
  getCredential: async () => {
    state.calls.push({ op: 'credential', args: {} })
    return { id: 'key', provider: 'claude-code' }
  },
  keepRefreshedLogin: vi.fn(),
  requireAgent: () => ({ info: { id: 'claude-code', name: 'Claude Code' }, runtime: { kind: 'claude-code' } }),
  revealCredentials: () => ({}),
}))
vi.mock('../src/agents/install.js', () => ({
  OUTDATED: 9,
  checkCommand: () => '',
  presentCommand: () => '',
  installCommand: () => '',
  updateCommand: () => '',
  updateEnv: () => ({}),
  weekOf: () => 'week',
}))
vi.mock('../src/services/sandbox-vars.js', () => ({
  envFilesCurrent: () => true,
  liveSharedVars: async () => ({}),
  updateEnvFiles: async () => {},
}))
const setUp = vi.hoisted(() => ({ gitLogin: vi.fn(async () => {}) }))
vi.mock('../src/services/git-login.js', () => ({ ensureGitLogin: async () => {}, freshenGitLogin: setUp.gitLogin }))
const startSandbox = vi.hoisted(() => vi.fn())
vi.mock('../src/services/start-sandbox.js', () => ({ startSandbox, cloneWork: vi.fn(), writeEnvFiles: vi.fn() }))
vi.mock('../src/services/push-service.js', () => ({ notifyRunEnded: async () => {} }))

const { callDaemon } = await import('../src/services/daemon-gateway.ts')
const { HttpError } = await import('../src/lib/http-error.ts')
const { prepareMessage, sendMessage } = await import('../src/services/task-service.ts')
const licensed = { selfHostLicensedAt: new Date(), studentUntil: null } as never

const ops = (name: string) => state.calls.filter(({ op }) => op === name)
const started = () => state.daemon.filter(({ method }) => method === 'agent.start')
const settle = () => new Promise((resolve) => setTimeout(resolve, 20))
let chats = 0

beforeEach(() => {
  const id = `chat${++chats}`
  state.chat = {
    id,
    taskId: 't',
    status: 'IDLE',
    agentSessionId: 'session',
    agentCredentialId: null,
    model: 'opus',
    effort: null,
    title: 'T',
  }
  const repos = [{ fullName: 'a/b', path: '/w/b', baseBranch: 'main', branch: 'main', pullRequestUrl: null }]
  state.task = {
    id: 't',
    userId: 'u',
    title: 'T',
    agentCredentialId: 'key',
    model: 'opus',
    effort: null,
    environment: null,
    os: 'linux',
    sandboxId: 'box',
    sandbox: { id: 'box', userId: 'u', status: 'RUNNING', repos, repoPath: '/w/b', setup: { 'agent:x': true } },
  }
  state.calls = []
  state.daemon = []
  state.saving = null
  state.connected = true
  state.waking = null
  state.wakes = 0
  state.starts = []
  state.starting = null
  startSandbox.mockReset()
})

describe('a follow-up in a sandbox that’s up', () => {
  test('is got ready while it’s being saved, and only sent once it is', async () => {
    let save = () => {}
    state.saving = new Promise((resolve) => (save = resolve))
    const sending = sendMessage('u', 't', { prompt: 'and now?', chatId: state.chat.id as string }, licensed)
    await settle()
    // Not saved yet, and everything the agent needs is already looked up.
    expect(ops('credential')).toHaveLength(1)
    expect(setUp.gitLogin).toHaveBeenCalled()
    expect(started()).toHaveLength(0)
    save()
    await sending
    await settle()
    expect(started()).toHaveLength(1)
    expect(started()[0]).toMatchObject({
      held: true,
      params: { sessionId: 'session', prompt: { parts: [{ kind: 'text', text: 'and now?' }], model: 'opus', access: 'full' } },
    })
    const [prompt, reply] = ops('taskMessage.create').map(({ args }) => args.data)
    expect(prompt).toMatchObject({ role: 'USER', content: 'and now?' })
    expect(reply).toMatchObject({ role: 'AGENT', status: 'RUNNING', phase: 'Thinking' })
    expect(reply.createdAt.getTime()).toBe(prompt.createdAt.getTime() + 1)
    expect(started()[0]!.params.runId).toBe(reply.id)
  })

  test('writes the model and effort only when they changed, before the run reads them', async () => {
    await sendMessage('u', 't', { prompt: 'a', chatId: state.chat.id as string, model: 'opus', effort: '' }, licensed)
    await settle()
    expect([...ops('taskChat.update'), ...ops('task.update')].filter(({ args }) => 'model' in args.data || 'effort' in args.data)).toEqual(
      [],
    )

    state.chat = { ...state.chat, id: `chat${++chats}`, status: 'IDLE' }
    state.daemon = []
    await sendMessage('u', 't', { prompt: 'b', chatId: state.chat.id as string, model: 'haiku' }, licensed)
    await settle()
    expect(ops('taskChat.update').map(({ args }) => args.data)).toContainEqual({ model: 'haiku' })
    expect(started()[0]!.params.prompt.model).toBe('haiku')
  })

  test('that got through before a pause cut off its answer is running, not failed', async () => {
    state.starts = [new HttpError(502, 'daemon_exists', 'That run already started.')]
    await sendMessage('u', 't', { prompt: 'a', chatId: state.chat.id as string }, licensed)
    await settle()
    expect(started()).toHaveLength(1)
    expect(ops('taskMessage.updateMany').filter(({ args }) => args.data.status === 'FAILED')).toEqual([])
  })

  test('whose sandbox turns out to be paused isn’t given up when its daemon is back before the agent has it', async () => {
    const waking = Promise.withResolvers<void>()
    state.starting = waking.promise
    vi.mocked(callDaemon).mockClear()
    await sendMessage('u', 't', { prompt: 'a', chatId: state.chat.id as string }, licensed)
    await settle()
    // The dead connection was dropped. Asked for the run now, the daemon would say there's none.
    state.follow!.onDisconnect()
    await settle()
    expect(callDaemon).not.toHaveBeenCalled()
    waking.resolve()
    await settle()
    expect(vi.mocked(callDaemon).mock.calls.map(([, method]) => method)).toEqual(['agent.replay'])
  })

  test('that can’t be saved starts nothing, and lets the chat go', async () => {
    state.saving = Promise.reject(new Error('database gone'))
    state.saving.catch(() => {})
    await expect(sendMessage('u', 't', { prompt: 'a', chatId: state.chat.id as string }, licensed)).rejects.toThrow('database gone')
    await settle()
    expect(started()).toHaveLength(0)
    expect(startSandbox).not.toHaveBeenCalled()
    expect(state.chat.status).toBe('FAILED')
  })
})

test('the account’s limits are kept when they come after the reply has ended', async () => {
  await sendMessage('u', 't', { prompt: 'go', chatId: state.chat.id as string }, licensed)
  await settle()
  const { runId, chatId } = started()[0]!.params
  const event = (seq: number, body: Row) => state.follow!.onEvent('agent.event', { chatId, seq, event: { runId, at: 1, ...body } })
  event(1, { type: 'run.start', agent: 'claude-code' })
  event(2, { type: 'run.end', result: 'done' })
  await settle()
  expect(state.chat.status).toBe('IDLE')
  state.calls = []
  event(3, { type: 'limits', limits: { windows: [{ id: 'weekly', label: 'Weekly', usedPercent: 4 }], at: 1 } })
  await settle()
  expect(ops('providerCredential.update').map(({ args }) => args.where)).toEqual([{ id: 'key' }])
  // Only that: the reply is over.
  expect(ops('taskMessage.update')).toEqual([])
})

describe('while a follow-up is typed', () => {
  const typing = { selfHostLicensedAt: new Date(), studentUntil: null, prepareAhead: true } as never
  const prepare = (more: Row = {}, user = typing) => prepareMessage('u', 't', { chatId: state.chat.id as string, ...more }, user)
  const warmed = () => state.daemon.filter(({ method }) => method === 'agent.warm')

  test('the chat’s agent is started, as the message then starts it', async () => {
    expect(await prepare({ model: 'haiku', effort: 'high', access: 'confirm' })).toBe(true)
    await settle()
    expect(warmed()).toHaveLength(1)
    // Nothing of the task is changed by typing.
    expect(ops('taskChat.update').concat(ops('task.update'), ops('taskMessage.create'))).toEqual([])

    const picks = { model: 'haiku', effort: 'high', access: 'confirm' as const }
    await sendMessage('u', 't', { prompt: 'go', chatId: state.chat.id as string, ...picks }, licensed)
    await settle()
    // Anything different, and the daemon would start the agent over.
    const { runId: _run, prompt, ...start } = started()[0]!.params
    const { parts: _parts, ...sent } = prompt
    expect(warmed()[0]!.params).toEqual({ ...start, prompt: sent })
  })

  test('nothing is, when it’s turned off, at work, archived or going to another key', async () => {
    expect(await prepare({}, { ...(typing as Row), prepareAhead: false } as never)).toBe(false)
    state.chat.status = 'RUNNING'
    expect(await prepare()).toBe(false)
    state.chat.status = 'IDLE'
    state.task.archivedAt = new Date()
    expect(await prepare()).toBe(false)
    state.task.archivedAt = null
    await prepare({ agentCredentialId: 'other' })
    await settle()
    expect(state.daemon).toEqual([])
  })

  test('a sandbox that’s asleep is woken once, and a message sent meanwhile waits for that, and says so', async () => {
    let up = () => {}
    state.waking = new Promise((resolve) => (up = resolve))
    state.connected = false
    Object.assign(state.task.sandbox as Row, { status: 'STOPPED' })
    await prepare()
    await prepare()
    await settle()
    expect(state.wakes).toBe(1)

    await sendMessage('u', 't', { prompt: 'go', chatId: state.chat.id as string }, licensed)
    await settle()
    const phases = () => ops('taskMessage.update').map(({ args }) => args.data.phase)
    expect(started()).toHaveLength(0)
    expect(phases()).toEqual(['Connecting to the sandbox'])
    up()
    await settle()
    expect(started()).toHaveLength(1)
    expect(startSandbox).not.toHaveBeenCalled()
  })

  test('a Mac that’s asleep is left alone', async () => {
    state.connected = false
    state.task.os = 'macos'
    Object.assign(state.task.sandbox as Row, { status: 'STOPPED' })
    expect(await prepare()).toBe(false)
    await settle()
    expect(state.wakes).toBe(0)
  })
})

describe('a message sent while the agent works', () => {
  test('goes straight to it, with nothing written or looked up on the way', async () => {
    const chatId = state.chat.id as string
    await sendMessage('u', 't', { prompt: 'start', chatId }, licensed)
    await settle()
    state.calls = []
    const { steered } = await sendMessage('u', 't', { prompt: 'also this', chatId, steerId: 'steer-0001' }, licensed)
    expect(steered).toBe(true)
    expect(state.daemon.at(-1)).toMatchObject({
      method: 'agent.steer',
      held: true,
      params: { chatId, input: { steerId: 'steer-0001', parts: [{ kind: 'text', text: 'also this' }] } },
    })
    // Whose it is, then the page's answer: no claim, no reply searched for.
    expect(state.calls.map(({ op }) => op).sort()).toEqual(['task.findFirst', 'task.update', 'taskChat.findFirst'])
    expect(Object.keys(ops('task.update')[0]!.args.data)).toEqual(['updatedAt'])
    expect(state.daemon.at(-1)!.params.input.now).toBeUndefined()

    await sendMessage('u', 't', { prompt: 'stop that', chatId, steerId: 'steer-0002', now: true }, licensed)
    expect(state.daemon.at(-1)!.params.input).toMatchObject({ steerId: 'steer-0002', now: true })
  })
})
