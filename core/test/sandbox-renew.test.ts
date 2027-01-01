import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Sandbox } from '../src/generated/prisma/client.js'
import { ProviderError, type SandboxProvider } from '../src/sandbox/types.js'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const START = new Date('2027-01-01T00:00:00Z')

const { db, daemon, disconnectPausedDaemon, provider } = vi.hoisted(() => ({
  db: {
    rows: [] as Sandbox[],
    /** The one most tests are about. */
    get row() {
      return this.rows[0]!
    },
    running: false,
    keyStatus: 'VALID',
    idleMinutes: 15,
  },
  daemon: { connectedAt: null as Date | null },
  disconnectPausedDaemon: vi.fn(),
  provider: {} as SandboxProvider,
}))

/** The filters these services use. */
const matches = (row: Sandbox, where: Record<string, unknown>): boolean =>
  Object.entries(where).every(([key, want]) => {
    const has = key in row ? row[key as keyof Sandbox] : undefined
    if (key === 'OR') return (want as Record<string, unknown>[]).some((other) => matches(row, other))
    if (key === 'credential') return (want as { status: string }).status === db.keyStatus
    if (key === 'tasks') return !db.running
    if (want instanceof Date) return has instanceof Date && has.getTime() === want.getTime()
    if (want === null || typeof want !== 'object') return has === want
    if ('in' in want) return (want.in as unknown[]).includes(has)
    const at = has instanceof Date ? has.getTime() : NaN
    return 'lte' in want ? at <= (want.lte as Date).getTime() : at < ((want as { lt: Date }).lt as Date).getTime()
  })
const write = ({ where, data }: { where: Record<string, unknown>; data: Partial<Sandbox> }) => {
  const found = db.rows.filter((row) => matches(row, where))
  for (const row of found) Object.assign(row, data)
  return { count: found.length }
}

vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    sandbox: {
      findMany: async ({ where, orderBy }: { where: Record<string, unknown>; orderBy?: object }) => {
        // As Postgres, asked for nulls first.
        const due = (row: Sandbox) => row.pauseRenewAt?.getTime() ?? 0
        const found = db.rows.filter((row) => matches(row, where))
        if (orderBy) {
          expect(orderBy).toEqual({ pauseRenewAt: { sort: 'asc', nulls: 'first' } })
          found.sort((a, b) => due(a) - due(b))
        }
        return found.map((row) => ({ ...row, tasks: [], user: { sandboxIdleMinutes: db.idleMinutes } }))
      },
      findFirst: async ({ where }: { where: { id: string } }) => ({ ...db.rows.find(({ id }) => id === where.id)! }),
      count: async ({ where }: { where: Record<string, unknown> }) => db.rows.filter((row) => matches(row, where)).length,
      update: async (args: Parameters<typeof write>[0]) => (write(args), { ...db.rows.find(({ id }) => id === args.where.id)! }),
      updateMany: async (args: Parameters<typeof write>[0]) => write(args),
    },
    user: { findUniqueOrThrow: async () => ({ sandboxIdleMinutes: db.idleMinutes }) },
  },
}))
vi.mock('../src/services/credential-service.js', () => ({
  getCredential: async () => ({ id: 'key' }),
  revealCredentials: () => ({}),
  markCredentialInvalid: vi.fn(),
  requireProvider: () => provider,
}))
vi.mock('../src/sandbox/registry.js', () => ({ listProviders: () => [provider.info], getProvider: () => provider }))
vi.mock('../src/services/snapshot-service.js', () => ({ snapshotsEnabled: false, pruneSnapshots: vi.fn(), snapshotSandbox: vi.fn() }))
vi.mock('../src/services/terminal-resume.js', () => ({ captureTerminals: vi.fn() }))
vi.mock('../src/services/daemon-gateway.js', () => ({
  daemonSeenAt: () => 0,
  daemonStatus: () => (daemon.connectedAt ? { connected: true, connectedAt: daemon.connectedAt } : { connected: false }),
  disconnectDaemon: vi.fn(),
  disconnectPausedDaemon,
}))

const { renewPausedSandboxes, retireIdleSandboxes } = await import('../src/services/sandbox-cleanup.js')
const { refreshSandbox, syncSandboxes, withSandboxAwake } = await import('../src/services/sandbox-service.js')

/** A provider that deletes a sandbox paused for longer than `retention`. */
const vm = { pausedAt: null as Date | null, retention: 7 * DAY }
const until = () => new Date(vm.pausedAt!.getTime() + vm.retention)
const gone = () => vm.pausedAt !== null && until().getTime() <= Date.now()
const here = () => {
  if (gone()) throw new ProviderError('not_found', 'Deleted', 'fake')
}
const pausedFor = vi.fn()
const keepAwake = vi.fn()
const pause = vi.fn()

let warn: ReturnType<typeof vi.spyOn>
let sandboxes = 0
const pausedBox = (externalId = 'vm') =>
  ({
    id: `renew-${sandboxes++}`,
    userId: 'user',
    provider: 'fake',
    credentialId: 'key',
    externalId,
    status: 'STOPPED',
    pauseWhenIdle: false,
    lastActiveAt: new Date(START.getTime() - 15 * MINUTE),
    pauseRenewAt: null,
  }) as Sandbox

beforeEach(() => {
  vi.useFakeTimers({ now: START })
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'log').mockImplementation(() => {})
  Object.assign(vm, { pausedAt: START, retention: 7 * DAY })
  Object.assign(db, { running: false, keyStatus: 'VALID', idleMinutes: 15, rows: [pausedBox()] })
  daemon.connectedAt = null
  disconnectPausedDaemon.mockReset()
  pausedFor.mockReset().mockImplementation(async () => {
    here()
    return vm.pausedAt && { from: vm.pausedAt, until: until() }
  })
  keepAwake.mockReset().mockImplementation(async () => {
    here()
    vm.pausedAt = null
  })
  pause.mockReset().mockImplementation(async () => {
    vm.pausedAt = new Date()
  })
  Object.assign(provider, {
    info: { id: 'fake', name: 'Fake' },
    getState: async () => (gone() ? 'TERMINATED' : vm.pausedAt ? 'STOPPED' : 'RUNNING'),
    pausedFor,
    keepAwake,
    pause,
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

test('a paused sandbox outlives its provider’s limit without counting as used, and the provider is rarely asked', async () => {
  const { lastActiveAt } = db.row
  for (let hour = 0; hour < 90 * 24; hour++) {
    await renewPausedSandboxes()
    await vi.advanceTimersByTimeAsync(HOUR)
  }
  expect(gone()).toBe(false)
  expect(db.row).toMatchObject({ status: 'STOPPED', lastActiveAt })
  // Every 3.5 days: once to note when, once more as that comes.
  expect(pause).toHaveBeenCalledTimes(25)
  expect(pausedFor.mock.calls.length).toBeLessThanOrEqual(52)
})

test('one kept only for hours is renewed with half of them left', async () => {
  vm.retention = 4 * HOUR
  await renewPausedSandboxes()
  await vi.advanceTimersByTimeAsync(2 * HOUR - MINUTE)
  await renewPausedSandboxes()
  expect(keepAwake).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(MINUTE)
  await renewPausedSandboxes()
  expect(keepAwake).toHaveBeenCalledOnce()
  expect(vm.pausedAt).toEqual(new Date(START.getTime() + 2 * HOUR))
})

test('ones that hang don’t keep the others with the same key from their turn', async () => {
  db.rows = [pausedBox('hangs-1'), pausedBox('hangs-2'), pausedBox('fine')]
  db.rows.forEach((row, i) => (row.pauseRenewAt = new Date(START.getTime() - HOUR + i * MINUTE)))
  pausedFor.mockResolvedValue({ from: new Date(START.getTime() - 6 * DAY), until: new Date(START.getTime() + DAY) })
  keepAwake.mockImplementation(async (_credentials, externalId) => {
    if (externalId === 'fine') return
    await new Promise((resolve) => setTimeout(resolve, 3.5 * MINUTE))
    throw new ProviderError('timeout', 'Still resuming', 'fake')
  })
  for (let pass = 0; pass < 2; pass++) {
    const renewal = renewPausedSandboxes()
    await vi.advanceTimersByTimeAsync(8 * MINUTE)
    await renewal
  }
  expect(pause.mock.calls.map(([, externalId]) => externalId)).toEqual(['fine'])
  // And those are still tried.
  expect(keepAwake.mock.calls.map(([, externalId]) => externalId)).toEqual(['hangs-1', 'hangs-2', 'fine', 'hangs-1', 'hangs-2'])
})

test.each([
  ['by Lunal', () => retireIdleSandboxes()],
  [
    'in the provider’s dashboard',
    async () => {
      vm.pausedAt = new Date()
      await refreshSandbox('user', db.row.id)
    },
  ],
])('one used and paused again %s is asked about again: its provider may keep it for less by now', async (_, pauseAgain) => {
  await renewPausedSandboxes()
  await vi.advanceTimersByTimeAsync(DAY)
  await withSandboxAwake('user', db.row.id, 0, async () => {})
  vm.retention = DAY
  await vi.advanceTimersByTimeAsync(16 * MINUTE)
  await pauseAgain()
  for (let hour = 0; hour < 3 * 24; hour++) {
    await renewPausedSandboxes()
    await vi.advanceTimersByTimeAsync(HOUR)
  }
  expect(gone()).toBe(false)
  expect(db.row.status).toBe('STOPPED')
})

test('one whose key was rejected is left alone', async () => {
  db.keyStatus = 'INVALID'
  await renewPausedSandboxes()
  expect(pausedFor).not.toHaveBeenCalled()
})

describe('the idle pass counts from when a sandbox was last used', () => {
  beforeEach(async () => {
    await withSandboxAwake('user', db.row.id, 0, async () => {})
  })

  test('the end of a long call', async () => {
    await withSandboxAwake('user', db.row.id, 20 * MINUTE, () => vi.advanceTimersByTimeAsync(20 * MINUTE))
    await vi.advanceTimersByTimeAsync(14 * MINUTE)
    await retireIdleSandboxes()
    expect(pause).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2 * MINUTE)
    await retireIdleSandboxes()
    expect(pause).toHaveBeenCalledOnce()
  })

  test('short calls a deadline set earlier already covers', async () => {
    Object.assign(db, { idleMinutes: 1 })
    db.row.userId = 'brisk'
    await withSandboxAwake('brisk', db.row.id, 4 * MINUTE, async () => {})
    for (let second = 0; second < 5 * 60; second += 5) {
      await withSandboxAwake('brisk', db.row.id, 0, async () => {})
      await vi.advanceTimersByTimeAsync(5_000)
      await retireIdleSandboxes()
    }
    expect(pause).not.toHaveBeenCalled()
  })
})

test('one that was used and paused again is renewed by its new pause', async () => {
  await renewPausedSandboxes()
  await vi.advanceTimersByTimeAsync(3 * DAY)
  await withSandboxAwake('user', db.row.id, 0, async () => {})
  expect(db.row.status).toBe('RUNNING')
  await vi.advanceTimersByTimeAsync(16 * MINUTE)
  await retireIdleSandboxes()
  const pausedAt = vm.pausedAt!
  keepAwake.mockClear()
  await vi.advanceTimersByTimeAsync(3 * DAY)
  await renewPausedSandboxes()
  expect(keepAwake).not.toHaveBeenCalled()
  expect(db.row).toMatchObject({ status: 'STOPPED', pauseRenewAt: new Date(pausedAt.getTime() + 3.5 * DAY) })
})

test('a user who comes back while it’s woken waits for that, and it isn’t paused under them', async () => {
  await vi.advanceTimersByTimeAsync(6 * DAY)
  const woken = Promise.withResolvers<void>()
  keepAwake.mockImplementationOnce(async () => {
    await woken.promise
    vm.pausedAt = null
  })
  const renewal = renewPausedSandboxes()
  await vi.waitFor(() => expect(keepAwake).toHaveBeenCalledOnce())
  const work = vi.fn()
  const use = withSandboxAwake('user', db.row.id, 0, work)
  await vi.advanceTimersByTimeAsync(0)
  expect(work).not.toHaveBeenCalled()
  woken.resolve()
  await Promise.all([renewal, use])
  expect(pause).not.toHaveBeenCalled()
  expect(work).toHaveBeenCalledOnce()
  expect(db.row).toMatchObject({ status: 'RUNNING', lastActiveAt: new Date() })
})

test('a user who comes back while it’s paused again gets it woken right after', async () => {
  await vi.advanceTimersByTimeAsync(6 * DAY)
  const paused = Promise.withResolvers<void>()
  pause.mockImplementationOnce(async () => {
    await paused.promise
    vm.pausedAt = new Date()
  })
  const renewal = renewPausedSandboxes()
  await vi.waitFor(() => expect(pause).toHaveBeenCalledOnce())
  const use = withSandboxAwake('user', db.row.id, 0, async () => vm.pausedAt)
  await vi.advanceTimersByTimeAsync(0)
  expect(keepAwake).toHaveBeenCalledOnce()
  paused.resolve()
  await renewal
  // Up when their work runs, and after.
  await expect(use).resolves.toBeNull()
  expect(keepAwake).toHaveBeenCalledTimes(2)
  expect(db.row.status).toBe('RUNNING')
})

test.each([
  ['used by another server', () => void (db.row.lastActiveAt = new Date())],
  ['given a run', () => void (db.running = true)],
])('one %s while it’s woken is left up', async (_, meanwhile) => {
  await vi.advanceTimersByTimeAsync(6 * DAY)
  keepAwake.mockImplementationOnce(async () => {
    vm.pausedAt = null
    meanwhile()
  })
  await renewPausedSandboxes()
  expect(keepAwake).toHaveBeenCalledOnce()
  expect(pause).not.toHaveBeenCalled()
})

test('someone looking at their sandboxes meanwhile doesn’t get it marked running', async () => {
  await vi.advanceTimersByTimeAsync(6 * DAY)
  const paused = Promise.withResolvers<void>()
  pause.mockImplementationOnce(async () => {
    await paused.promise
    vm.pausedAt = new Date()
  })
  const renewal = renewPausedSandboxes()
  await vi.waitFor(() => expect(pause).toHaveBeenCalledOnce())
  await syncSandboxes('user')
  expect(db.row.status).toBe('STOPPED')
  paused.resolve()
  await renewal
})

test('one that can’t be paused again is found up by the next pass, and the idle pass pauses it', async () => {
  const { lastActiveAt } = db.row
  await vi.advanceTimersByTimeAsync(6 * DAY)
  pause.mockRejectedValueOnce(new ProviderError('unavailable', 'Try later', 'fake'))
  await renewPausedSandboxes()
  expect(warn).toHaveBeenCalledWith('[sandbox] pause not renewed', db.row.id, expect.anything())
  await renewPausedSandboxes()
  expect(db.row).toMatchObject({ status: 'RUNNING', lastActiveAt })
  await retireIdleSandboxes()
  expect(vm.pausedAt).toEqual(new Date())
  // To be asked about anew.
  expect(db.row).toMatchObject({ status: 'STOPPED', lastActiveAt, pauseRenewAt: null })
})

test('a wake that fails is logged and tried again by the next pass', async () => {
  await vi.advanceTimersByTimeAsync(6 * DAY)
  keepAwake.mockRejectedValueOnce(new ProviderError('unavailable', 'Try later', 'fake'))
  await renewPausedSandboxes()
  expect(warn).toHaveBeenCalledOnce()
  expect(db.row.status).toBe('STOPPED')
  await renewPausedSandboxes()
  expect(vm.pausedAt).toEqual(new Date())
})

test('one woken outside Lunal is marked running, and one deleted there is marked ended', async () => {
  vm.pausedAt = null
  await renewPausedSandboxes()
  expect(keepAwake).not.toHaveBeenCalled()
  expect(db.row.status).toBe('RUNNING')

  Object.assign(db.row, { status: 'STOPPED' })
  vm.pausedAt = new Date(START.getTime() - 8 * DAY)
  await renewPausedSandboxes()
  expect(db.row.status).toBe('TERMINATED')
})

test('drops a daemon that connected just as its sandbox was paused again', async () => {
  await vi.advanceTimersByTimeAsync(6 * DAY)
  pause.mockImplementationOnce(async () => {
    daemon.connectedAt = vm.pausedAt = new Date()
  })
  await renewPausedSandboxes()
  expect(disconnectPausedDaemon).toHaveBeenCalledExactlyOnceWith(db.row.id, { connected: true, connectedAt: daemon.connectedAt })
})
