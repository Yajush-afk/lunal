import { beforeEach, describe, expect, test, vi } from 'vitest'

type Row = {
  id: string
  userId: string
  credentialId: string
  provider: string
  externalId: string | null
  status: string
  lastActiveAt: Date
}
const db = vi.hoisted(() => ({ rows: [] as Row[], seenAt: 0, getState: vi.fn(), disconnect: vi.fn(), paused: vi.fn() }))

vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    sandbox: {
      findMany: async () => db.rows.filter((row) => ['STARTING', 'RUNNING', 'STOPPED'].includes(row.status)).map((row) => ({ ...row })),
      findFirst: async ({ where }: { where: { id: string } }) => db.rows.find((row) => row.id === where.id) ?? null,
      updateMany: async ({
        where,
        data,
      }: {
        where: Pick<Row, 'id' | 'lastActiveAt'> & { status: string | { in: string[] } }
        data: object
      }) => {
        const row = db.rows.find(
          ({ id, status, lastActiveAt }) =>
            id === where.id &&
            (typeof where.status === 'string' ? status === where.status : where.status.in.includes(status)) &&
            (!where.lastActiveAt || lastActiveAt.getTime() === where.lastActiveAt.getTime()),
        )
        if (row) Object.assign(row, data)
        return { count: row ? 1 : 0 }
      },
    },
  },
}))
vi.mock('../src/services/credential-service.js', () => ({
  getCredential: async () => ({ id: 'key' }),
  revealCredentials: () => ({}),
  requireProvider: () => ({ info: { name: 'Fake' }, getState: db.getState }),
}))
vi.mock('../src/services/daemon-gateway.js', () => ({
  daemonSeenAt: () => db.seenAt,
  daemonStatus: () => ({ connected: false }),
  disconnectDaemon: db.disconnect,
  disconnectPausedDaemon: db.paused,
}))

const { syncSandboxes } = await import('../src/services/sandbox-service.ts')

const row = (id: string, status: string, externalId: string | null = `ext-${id}`): Row => ({
  id,
  userId: 'u',
  credentialId: 'key',
  provider: 'fake',
  externalId,
  status,
  lastActiveAt: new Date(0),
})
const status = (id: string) => db.rows.find((candidate) => candidate.id === id)!.status

beforeEach(() => {
  vi.clearAllMocks()
  db.seenAt = 0
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

describe('bringing sandboxes in step with their providers', () => {
  test('one deleted there ends here, one paused there is paused, and one that can’t be asked stays', async () => {
    db.rows = [row('gone', 'STOPPED'), row('paused', 'RUNNING'), row('down', 'RUNNING'), row('new', 'STARTING', null)]
    db.getState.mockImplementation(async (_: unknown, id: string) => {
      if (id === 'ext-gone') return 'TERMINATED'
      if (id === 'ext-paused') return 'STOPPED'
      throw new Error('offline')
    })
    await syncSandboxes('user-1')
    expect([status('gone'), status('paused'), status('down'), status('new')]).toEqual(['TERMINATED', 'STOPPED', 'RUNNING', 'STARTING'])
    expect(db.disconnect.mock.calls).toEqual([['gone']])
    expect(db.paused.mock.calls.map(([id]) => id)).toEqual(['paused'])
  })

  test('a change made meanwhile wins over the provider’s older answer', async () => {
    db.rows = [row('a', 'RUNNING')]
    db.getState.mockImplementation(async () => {
      db.rows[0]!.status = 'TERMINATED'
      return 'STOPPED'
    })
    await syncSandboxes('user-2')
    expect(status('a')).toBe('TERMINATED')
  })

  test('one used and up again meanwhile isn’t marked paused', async () => {
    db.rows = [row('a', 'RUNNING')]
    db.getState.mockImplementation(async () => {
      db.rows[0]!.lastActiveAt = new Date()
      return 'STOPPED'
    })
    await syncSandboxes('user-4')
    expect(status('a')).toBe('RUNNING')
  })

  test('a paused one’s connection is dropped even when it’s already known paused, but not one heard from just now', async () => {
    db.rows = [row('a', 'STOPPED')]
    db.getState.mockResolvedValue('STOPPED')
    await syncSandboxes('user-5')
    expect(db.paused).toHaveBeenCalledOnce()
    db.seenAt = Date.now()
    await syncSandboxes('user-6')
    expect(db.paused).toHaveBeenCalledOnce()
  })

  test('two tabs ask the providers once', async () => {
    db.rows = [row('a', 'RUNNING')]
    db.getState.mockResolvedValue('RUNNING')
    await Promise.all([syncSandboxes('user-3'), syncSandboxes('user-3')])
    expect(db.getState).toHaveBeenCalledTimes(1)
  })
})
