import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { DAEMON_PATH, PROTOCOL_VERSION } from '@lunal/shared'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { WebSocket } from 'ws'
import type { Sandbox } from '../src/generated/prisma/client.js'

/*
 * Calls that meet a pause: Lunal's own, or one made behind its back in the
 * provider's dashboard. The provider and the sandbox's daemon are stand-ins;
 * the daemon's connection to core is a real one.
 */

const MINUTE = 60_000
type Row = Pick<Sandbox, 'id' | 'userId' | 'provider' | 'credentialId' | 'externalId' | 'status' | 'tokenVersion' | 'lastActiveAt'>

const { db, vm, provider } = vi.hoisted(() => {
  process.env.SANDBOX_API_URL = 'http://127.0.0.1'
  return {
    db: { row: {} as Row, saving: null as Promise<void> | null, key: null as Promise<void> | null },
    /** The sandbox on its provider, and what happened to it in order. */
    vm: { state: 'RUNNING', log: [] as string[] },
    provider: {
      info: { name: 'Fake' },
      pause: vi.fn(),
      keepAwake: vi.fn(),
      getState: vi.fn(),
      exec: vi.fn(),
    },
  }
})

type Where = Partial<Pick<Row, 'lastActiveAt'>> & { status?: string | { in: string[] } }
const matches = ({ status, lastActiveAt }: Where) =>
  (!status || (typeof status === 'string' ? status === db.row.status : status.in.includes(db.row.status))) &&
  (!lastActiveAt || lastActiveAt.getTime() === db.row.lastActiveAt.getTime())
vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    sandbox: {
      findUnique: async () => ({ ...db.row }),
      findUniqueOrThrow: async () => ({ ...db.row }),
      findFirst: async () => ({ ...db.row }),
      count: async () => 1,
      update: async ({ data }: { data: Partial<Row> | { tokenVersion: { increment: number } } }) =>
        Object.assign(db.row, data, typeof data.tokenVersion === 'object' && { tokenVersion: db.row.tokenVersion + 1 }),
      updateMany: async ({ where, data }: { where: Where; data: Partial<Row> }) => {
        if (data.status === 'STOPPED') await db.saving
        if (!matches(where)) return { count: 0 }
        Object.assign(db.row, data)
        return { count: 1 }
      },
    },
    user: { findUniqueOrThrow: async () => ({ sandboxIdleMinutes: 15 }) },
  },
}))
vi.mock('../src/services/credential-service.js', () => ({
  getCredential: async () => {
    await db.key
    return { id: 'key' }
  },
  revealCredentials: () => ({}),
  requireProvider: () => provider,
}))
vi.mock('../src/services/daemon-binary.js', () => ({ daemonManifest: async () => null }))

const { daemonToken } = await import('../src/lib/crypto.js')
const { daemonStatus, disconnectPausedDaemon, handleDaemonUpgrade, waitForDaemon } = await import('../src/services/daemon-gateway.js')
const { callSandbox } = await import('../src/services/daemon-service.js')
const { destroySandbox, isSandboxBusy, pauseOnProvider, refreshSandbox, withSandboxAwake } =
  await import('../src/services/sandbox-service.js')

const server = createServer()
server.on('upgrade', (req, socket, head) => handleDaemonUpgrade(req, socket, head) || socket.destroy())
const daemons: WebSocket[] = []

/** Connects the sandbox's daemon. It answers while the sandbox runs; a connection from before a pause stays dead after it. */
const connectDaemon = async () => {
  const { port } = server.address() as AddressInfo
  const socket = new WebSocket(`ws://127.0.0.1:${port}${DAEMON_PATH}`)
  const number = daemons.push(socket)
  let dead = false
  socket.on('open', () =>
    socket.send(
      JSON.stringify({ type: 'hello', token: daemonToken(db.row.id, db.row.tokenVersion), protocol: PROTOCOL_VERSION, version: 'test' }),
    ),
  )
  socket.on('message', (data) => {
    const { type, id, method } = JSON.parse(String(data))
    dead ||= vm.state !== 'RUNNING'
    if (type !== 'request' || dead) return
    vm.log.push(`${method} over ${number}`)
    socket.send(JSON.stringify({ type: 'response', id, ok: true, result: { number } }))
  })
  await waitForDaemon(db.row.id, 1_000)
  return { kill: () => (dead = true) }
}
const pauseElsewhere = (daemon: { kill: () => void }) => {
  vm.state = 'STOPPED'
  daemon.kill()
}
const call = (method: 'agent.start' | 'exec' | 'fs.read' = 'agent.start') => callSandbox('user', db.row.id, method, {} as never)
const { setTimeout: later } = globalThis
/** Lets everything that can happen now happen. */
const settle = () => new Promise((resolve) => later(resolve, 20))
let boxes = 0

beforeAll(() => new Promise<void>((done) => server.listen(0, '127.0.0.1', done)))
afterAll(() => new Promise<void>((done) => server.close(() => done())))

beforeEach(() => {
  daemons.length = 0
  db.row = {
    id: `box-${++boxes}`,
    userId: 'user',
    provider: 'fake',
    credentialId: 'key',
    externalId: 'vm',
    status: 'RUNNING',
    tokenVersion: 1,
    lastActiveAt: new Date(0),
  }
  db.saving = db.key = null
  vm.state = 'RUNNING'
  vm.log = []
  provider.pause.mockReset().mockImplementation(async () => {
    vm.log.push('pause')
    vm.state = 'STOPPED'
  })
  provider.keepAwake.mockReset().mockImplementation(async () => {
    const resumed = vm.state !== 'RUNNING'
    // Not at once, as anywhere.
    await new Promise<void>((resolve) => setImmediate(resolve))
    if (resumed) vm.log.push('resume')
    vm.state = 'RUNNING'
    return resumed
  })
  provider.getState.mockReset().mockImplementation(async () => vm.state)
  // Starting the daemon finds it running: it connects again by itself.
  provider.exec.mockReset().mockImplementation(async () => {
    if (vm.state !== 'RUNNING') throw new Error('not running')
    setImmediate(() => void connectDaemon())
    return { exitCode: 0, stdout: 'running', stderr: '' }
  })
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.useRealTimers()
  for (const socket of daemons) socket.terminate()
})

describe('a call that meets Lunal’s own pause', () => {
  test('waits for the pause under way, then wakes the sandbox and goes over the new connection', async () => {
    await connectDaemon()
    await call()
    const paused = Promise.withResolvers<void>()
    provider.pause.mockImplementation(async () => {
      await paused.promise
      vm.state = 'STOPPED'
      vm.log.push('pause')
    })
    vm.log = []
    const pausing = pauseOnProvider('user', db.row as Sandbox)
    await settle()
    const calls = [call(), call('exec')]
    await settle()
    expect(vm.log).toEqual([])
    paused.resolve()
    await expect(pausing).resolves.toBe(true)
    await expect(Promise.all(calls)).resolves.toEqual([{ number: 2 }, { number: 2 }])
    expect(vm.log.slice(0, 2)).toEqual(['pause', 'resume'])
    expect(vm.log.slice(2).sort()).toEqual(['agent.start over 2', 'exec over 2'])
    expect(db.row.status).toBe('RUNNING')
  })

  test('that lands while the pause is being recorded still wakes it, and it ends up running', async () => {
    await connectDaemon()
    await call()
    const saved = Promise.withResolvers<void>()
    db.saving = saved.promise
    const pausing = pauseOnProvider('user', db.row as Sandbox)
    await vi.waitFor(() => expect(vm.state).toBe('STOPPED'))
    await settle()
    const late = call()
    await settle()
    saved.resolve()
    await pausing
    await expect(late).resolves.toEqual({ number: 2 })
    expect(db.row.status).toBe('RUNNING')
    // And its deadline is known again: the next one asks the provider nothing.
    provider.keepAwake.mockClear()
    await call()
    expect(provider.keepAwake).not.toHaveBeenCalled()
  })

  test('that started first keeps it from pausing, even while the pause was being readied', async () => {
    await connectDaemon()
    const key = Promise.withResolvers<void>()
    const work = Promise.withResolvers<void>()
    await call()
    const working = withSandboxAwake('user', db.row.id, 0, () => work.promise)
    await settle()
    provider.keepAwake.mockClear()
    await expect(pauseOnProvider('user', db.row as Sandbox)).resolves.toBe(false)
    // Nor does a renewal touch its deadline.
    await expect(pauseOnProvider('user', db.row as Sandbox, 2 * MINUTE)).resolves.toBe(false)
    expect(provider.keepAwake).not.toHaveBeenCalled()
    work.resolve()
    await working

    db.key = key.promise
    const pausing = pauseOnProvider('user', db.row as Sandbox)
    db.key = null
    const second = Promise.withResolvers<void>()
    const workingAgain = withSandboxAwake('user', db.row.id, 0, () => second.promise)
    await settle()
    key.resolve()
    await expect(pausing).resolves.toBe(false)
    second.resolve()
    await workingAgain
    expect(provider.pause).not.toHaveBeenCalled()
  })

  test('doesn’t fail with a pause that does: it makes sure the sandbox is up, and the next pause works', async () => {
    await connectDaemon()
    await call()
    provider.pause.mockImplementationOnce(async () => {
      await settle()
      throw new Error('pause refused')
    })
    provider.keepAwake.mockClear()
    const pausing = pauseOnProvider('user', db.row as Sandbox)
    const failed = expect(pausing).rejects.toThrow('pause refused')
    await new Promise<void>((resolve) => setImmediate(resolve))
    await expect(call()).resolves.toEqual({ number: 1 })
    await failed
    expect(provider.keepAwake).toHaveBeenCalledOnce()
    expect(isSandboxBusy(db.row.id)).toBe(false)
    await expect(pauseOnProvider('user', db.row as Sandbox)).resolves.toBe(true)
  })
})

describe('a call to a sandbox paused behind Lunal’s back', () => {
  test('asks the provider once its daemon has missed a heartbeat, and wakes it before anything is sent', async () => {
    const daemon = await connectDaemon()
    await call()
    pauseElsewhere(daemon)
    vm.log = []
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 25_000 })
    await expect(Promise.all([call('exec'), call('exec')])).resolves.toEqual([{ number: 2 }, { number: 2 }])
    expect(vm.log).toEqual(['resume', 'exec over 2', 'exec over 2'])
    expect(provider.getState).toHaveBeenCalledOnce()
  })

  test('runs nothing before it’s up, however many calls wait and however long the wake takes', async () => {
    const daemon = await connectDaemon()
    await call()
    pauseElsewhere(daemon)
    provider.keepAwake.mockImplementation(async () => {
      await settle()
      vm.state = 'RUNNING'
      return true
    })
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 25_000 })
    const use = () => withSandboxAwake('user', db.row.id, 0, async () => vm.state)
    await expect(Promise.all([use(), use()])).resolves.toEqual(['RUNNING', 'RUNNING'])
  })

  test('is sent over the daemon’s new connection where the provider doesn’t say it resumed it', async () => {
    const daemon = await connectDaemon()
    await call()
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2 * MINUTE })
    daemons[0]!.send(JSON.stringify({ type: 'ping', at: 0 }))
    await settle()
    pauseElsewhere(daemon)
    // A dead peer doesn't answer the close either.
    daemons[0]!.pause()
    provider.keepAwake.mockImplementation(async () => void (vm.state = 'RUNNING'))
    vm.log = []
    const sent = call()
    await settle()
    expect(vm.log).toEqual([])
    await connectDaemon()
    await expect(sent).resolves.toEqual({ number: 2 })
  })

  test('with no connection left to drop, starts a daemon over that doesn’t come back soon', async () => {
    vm.state = 'STOPPED'
    await refreshSandbox('user', db.row.id)
    // Running, but dialing an old URL.
    provider.exec.mockImplementation(async (_credentials, _id, { env }: { env: { RESTART: string } }) => {
      if (env.RESTART === '1') setImmediate(() => void connectDaemon())
      return { exitCode: 0, stdout: 'running', stderr: '' }
    })
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const sent = call()
    await settle()
    await vi.advanceTimersByTimeAsync(8_000)
    vi.useRealTimers()
    await expect(sent).resolves.toEqual({ number: 1 })
  })

  test('long after its daemon was given up, wakes it before starting the daemon', async () => {
    const daemon = await connectDaemon()
    await call()
    pauseElsewhere(daemon)
    daemons[0]!.terminate()
    await settle()
    vm.log = []
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 5 * MINUTE })
    await expect(call()).resolves.toEqual({ number: 2 })
    expect(vm.log).toEqual(['resume', 'agent.start over 2'])
  })

  test('just now is sent again once the deadline’s refresh turns out to have resumed it', async () => {
    const daemon = await connectDaemon()
    await call()
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2 * MINUTE })
    daemons[0]!.send(JSON.stringify({ type: 'ping', at: 0 }))
    await settle()
    pauseElsewhere(daemon)
    vm.log = []
    await expect(call()).resolves.toEqual({ number: 2 })
    expect(vm.log).toEqual(['resume', 'agent.start over 2'])
    expect(provider.getState).not.toHaveBeenCalled()
  })

  test('just now, with no refresh due, is sent again once the daemon doesn’t answer a ping', async () => {
    const daemon = await connectDaemon()
    await call()
    pauseElsewhere(daemon)
    vm.log = []
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const sent = call()
    await vi.advanceTimersByTimeAsync(3_000)
    await vi.advanceTimersByTimeAsync(2_000)
    vi.useRealTimers()
    await expect(sent).resolves.toEqual({ number: 2 })
    expect(vm.log).toEqual(['resume', 'agent.start over 2'])
  })

  test('fails at once instead of running twice when it may have got through, and the next one works', async () => {
    const daemon = await connectDaemon()
    await call()
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2 * MINUTE })
    daemons[0]!.send(JSON.stringify({ type: 'ping', at: 0 }))
    await settle()
    pauseElsewhere(daemon)
    vm.log = []
    await expect(call('exec')).rejects.toMatchObject({ code: 'sandbox_paused' })
    await expect(call('exec')).resolves.toEqual({ number: 2 })
    expect(vm.log).toEqual(['resume', 'exec over 2'])
  })

  test('wakes it first when a state check already found it paused', async () => {
    const daemon = await connectDaemon()
    await call()
    pauseElsewhere(daemon)
    vm.log = []
    await refreshSandbox('user', db.row.id)
    expect(db.row.status).toBe('STOPPED')
    await expect(call('exec')).resolves.toEqual({ number: 2 })
    expect(vm.log).toEqual(['resume', 'exec over 2'])
  })
})

describe('a provider’s answer', () => {
  /** Has it answer `state`, but only once `meanwhile` is done. */
  const answersAfter = (state: string, meanwhile: () => Promise<unknown>) =>
    provider.getState.mockImplementationOnce(async () => {
      await meanwhile()
      return state
    })

  test('from before the sandbox was woken doesn’t mark it paused', async () => {
    answersAfter('STOPPED', () => withSandboxAwake('user', db.row.id, 0, async () => {}))
    await expect(refreshSandbox('user', db.row.id)).resolves.toMatchObject({ status: 'RUNNING' })

    // And while a call is still at it.
    const work = Promise.withResolvers<void>()
    let working: Promise<void> | undefined
    answersAfter('STOPPED', async () => {
      working = withSandboxAwake('user', db.row.id, 0, () => work.promise)
      await settle()
    })
    await refreshSandbox('user', db.row.id)
    expect(db.row.status).toBe('RUNNING')
    work.resolve()
    await working
  })

  test('from before the sandbox was deleted doesn’t bring it back', async () => {
    db.row.status = 'STOPPED'
    answersAfter('RUNNING', () => destroySandbox('user', db.row.id))
    await expect(refreshSandbox('user', db.row.id)).resolves.toMatchObject({ status: 'TERMINATED' })
  })

  test('is asked for once by a call whose sandbox is deleted meanwhile', async () => {
    await connectDaemon()
    await call()
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 25_000 })
    provider.getState.mockImplementation(async () => {
      await settle()
      if (db.row.status !== 'TERMINATED') await destroySandbox('user', db.row.id)
      return 'RUNNING'
    })
    await withSandboxAwake('user', db.row.id, 0, async () => {})
    expect(provider.getState).toHaveBeenCalledOnce()
  })

  test('that can’t be had leaves a quiet sandbox taken to be up', async () => {
    await connectDaemon()
    await call()
    provider.getState.mockRejectedValue(new Error('down'))
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 25_000 })
    await expect(call('exec')).resolves.toEqual({ number: 1 })
    expect(provider.getState).toHaveBeenCalledOnce()
  })

  test('that it’s gone ends it here, and what waits on it', async () => {
    const daemon = await connectDaemon()
    await call()
    daemon.kill()
    daemons[0]!.pause()
    vm.state = 'TERMINATED'
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const sent = expect(call()).rejects.toMatchObject({ code: 'daemon_disconnected' })
    await vi.advanceTimersByTimeAsync(3_000)
    await vi.advanceTimersByTimeAsync(2_000)
    vi.useRealTimers()
    await sent
    expect(db.row.status).toBe('TERMINATED')
  })

  test('that it’s gone fails a call before it’s sent', async () => {
    await connectDaemon()
    await call()
    vm.state = 'TERMINATED'
    provider.keepAwake.mockClear()
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 25_000 })
    await expect(call()).rejects.toMatchObject({ code: 'sandbox_gone' })
    expect(db.row.status).toBe('TERMINATED')
    expect(provider.keepAwake).not.toHaveBeenCalled()
  })
})

test('dropping a paused sandbox’s connection leaves one made since alone', async () => {
  await connectDaemon()
  const connectedAt = () => {
    const status = daemonStatus(db.row.id)
    return status.connected && status.connectedAt
  }
  const before = daemonStatus(db.row.id)
  const first = connectedAt()
  await connectDaemon()
  await vi.waitFor(() => expect(connectedAt()).not.toBe(first))
  disconnectPausedDaemon(db.row.id, before)
  expect(daemonStatus(db.row.id).connected).toBe(true)
})

test('a sandbox that’s up costs no questions, however long a call takes', async () => {
  await connectDaemon()
  await call()
  provider.keepAwake.mockClear()
  await call()
  const silent = Promise.withResolvers<void>()
  // A daemon that answers nothing but the ping: busy, not gone.
  daemons[0]!.removeAllListeners('message')
  daemons[0]!.on('message', (data) => {
    const { id, method } = JSON.parse(String(data))
    const answer = () => daemons[0]!.send(JSON.stringify({ type: 'response', id, ok: true, result: { method } }))
    vm.log.push(method)
    if (method === 'health') answer()
    else void silent.promise.then(answer)
  })
  vm.log = []
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const slow = call('exec')
  await vi.advanceTimersByTimeAsync(3_000)
  await settle()
  await vi.advanceTimersByTimeAsync(4_000)
  vi.useRealTimers()
  silent.resolve()
  await expect(slow).resolves.toEqual({ method: 'exec' })
  expect(vm.log).toEqual(['exec', 'health'])
  expect(provider.getState).not.toHaveBeenCalled()
  expect(provider.keepAwake).not.toHaveBeenCalled()
})
