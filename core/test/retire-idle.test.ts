import { beforeEach, describe, expect, test, vi } from 'vitest'

const MINUTE = 60_000
const box = (id: string) => ({
  id,
  userId: 'u',
  provider: 'fake',
  externalId: id,
  status: 'RUNNING',
  lastActiveAt: new Date(Date.now() - 30 * MINUTE),
  repoPath: '/work',
  user: { sandboxIdleMinutes: 15, sandboxDeleteDays: 7 },
})
const { db, pause, destroy, provider, saves } = vi.hoisted(() => ({
  db: { rows: [] as ReturnType<typeof box>[], update: vi.fn() },
  pause: vi.fn(),
  destroy: vi.fn(),
  provider: { info: { name: 'Fake' } } as { info: { name: string }; pause?: unknown },
  saves: { enabled: false },
}))

vi.mock('../src/lib/prisma.js', () => {
  const prisma = {
    $transaction: (work: (tx: object) => unknown) => work(prisma),
    task: { findFirst: async () => ({ id: 'task' }), update: async () => {} },
    sandbox: {
      findMany: async () => db.rows.map((row) => ({ ...row })),
      count: async ({ where }: { where: { id: string; lastActiveAt: Date } }) =>
        db.rows.filter((row) => row.id === where.id && row.lastActiveAt.getTime() === where.lastActiveAt.getTime()).length,
      update: db.update,
      updateMany: async () => ({ count: 1 }),
    },
  }
  return { prisma }
})
vi.mock('../src/services/credential-service.js', () => ({
  getCredential: async () => ({ id: 'key' }),
  revealCredentials: () => ({}),
  requireProvider: () => provider,
}))
vi.mock('../src/sandbox/registry.js', () => ({
  listProviders: () => [],
  getProvider: () => ({ ...provider, destroy: (_credentials: object, id: string) => destroy(id) }),
}))
vi.mock('../src/services/repo-service.js', () => ({ sandboxRepos: () => [] }))
vi.mock('../src/services/snapshot-service.js', () => ({
  get snapshotsEnabled() {
    return saves.enabled
  },
  snapshotSandbox: async () => 'saved',
  pruneSnapshots: async () => {},
}))
vi.mock('../src/services/spare-sandboxes.js', () => ({ sweepSpares: vi.fn() }))
vi.mock('../src/services/terminal-resume.js', () => ({ captureTerminals: vi.fn() }))

const { deleteStaleSandboxes, retireIdleSandboxes } = await import('../src/services/sandbox-cleanup.ts')

beforeEach(() => {
  vi.clearAllMocks()
  provider.pause = (_credentials: object, id: string) => pause(id)
  saves.enabled = false
  destroy.mockReset()
  db.rows = [box('a'), box('b'), box('c')]
})

test('one used while the ones before it were being paused isn’t paused', async () => {
  pause.mockImplementation(async (id: string) => {
    if (id === 'a') db.rows[1]!.lastActiveAt = new Date()
  })
  await retireIdleSandboxes()
  expect(pause.mock.calls).toEqual([['a'], ['c']])
})

describe('one used while the ones before it were being deleted', () => {
  beforeEach(() => {
    destroy.mockImplementation(async (id: string) => {
      if (id === 'a') db.rows[1]!.lastActiveAt = new Date()
    })
  })

  test('isn’t saved and removed as idle', async () => {
    delete provider.pause
    saves.enabled = true
    await retireIdleSandboxes()
    expect(destroy.mock.calls).toEqual([['a'], ['c']])
  })

  test('isn’t deleted as unused', async () => {
    for (const row of db.rows) row.lastActiveAt = new Date(Date.now() - 8 * 24 * 60 * MINUTE)
    await deleteStaleSandboxes()
    expect(destroy.mock.calls).toEqual([['a'], ['c']])
  })
})

test('a failed pause leaves when it was last used alone, and the rest still pause', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  pause.mockRejectedValueOnce(new Error('refused'))
  await retireIdleSandboxes()
  expect(pause.mock.calls).toEqual([['a'], ['b'], ['c']])
  expect(db.update).not.toHaveBeenCalled()
})
