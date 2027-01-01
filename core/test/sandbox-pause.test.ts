import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { DAEMON_PATH, PROTOCOL_VERSION } from '@lunal/shared'
import { expect, test, vi } from 'vitest'
import { WebSocket } from 'ws'
import type { Sandbox } from '../src/generated/prisma/client.js'

const { pause, keepAwake } = vi.hoisted(() => ({ pause: vi.fn(), keepAwake: vi.fn() }))
const sandbox = { id: 'pause-test', provider: 'fake', credentialId: 'key', externalId: 'vm', status: 'RUNNING', tokenVersion: 1 } as Sandbox

vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    sandbox: {
      findUnique: async () => sandbox,
      findFirst: async () => sandbox,
      count: async () => 1,
      updateMany: async () => ({ count: 1 }),
    },
    user: { findUniqueOrThrow: async () => ({ sandboxIdleMinutes: 15 }) },
  },
}))
vi.mock('../src/services/credential-service.js', () => ({
  getCredential: async () => ({ id: 'key' }),
  revealCredentials: () => ({}),
  requireProvider: () => ({ info: { name: 'Fake' }, pause, keepAwake }),
}))

const { daemonToken } = await import('../src/lib/crypto.js')
const { daemonStatus, daemonWasPaused, handleDaemonUpgrade, waitForDaemon } = await import('../src/services/daemon-gateway.js')
const { pauseOnProvider, withSandboxAwake } = await import('../src/services/sandbox-service.js')

test('after provider pause, a stale daemon socket is unusable and can reconnect with the same token', async () => {
  const server = createServer()
  server.on('upgrade', (req, socket, head) => handleDaemonUpgrade(req, socket, head) || socket.destroy())
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const { port } = server.address() as AddressInfo
  const sockets: WebSocket[] = []
  const token = daemonToken(sandbox.id, sandbox.tokenVersion)
  const connect = () => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}${DAEMON_PATH}`)
    sockets.push(socket)
    socket.on('open', () => socket.send(JSON.stringify({ type: 'hello', token, protocol: PROTOCOL_VERSION, version: 'test' })))
    return socket
  }

  try {
    const old = connect()
    expect(await waitForDaemon(sandbox.id, 1_000)).toBe(true)
    // The provider confirms pause while the old connection still looks open to core.
    pause.mockResolvedValue(undefined)
    const closed = new Promise<number>((resolve) => old.once('close', resolve))
    expect(await pauseOnProvider('user', sandbox)).toBe(true)
    expect(daemonStatus(sandbox.id).connected).toBe(false)
    expect(daemonWasPaused(sandbox.id)).toBe(true)
    expect(await closed).toBe(1006)

    connect()
    expect(await waitForDaemon(sandbox.id, 1_000)).toBe(true)
    expect(daemonWasPaused(sandbox.id)).toBe(false)
  } finally {
    for (const socket of sockets) socket.terminate()
    await new Promise<void>((done) => server.close(() => done()))
  }
})

test('concurrent callers wait for the same blocking wake before starting work', async () => {
  const resumed = Promise.withResolvers<void>()
  const entered = Promise.withResolvers<void>()
  keepAwake.mockImplementation(async () => {
    entered.resolve()
    await resumed.promise
  })
  const work = vi.fn()
  const first = withSandboxAwake('user', sandbox.id, 0, work)
  await entered.promise
  const second = withSandboxAwake('user', sandbox.id, 0, work)
  try {
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(work).not.toHaveBeenCalled()
  } finally {
    resumed.resolve()
    await Promise.all([first, second])
  }
  expect(keepAwake).toHaveBeenCalledOnce()
  expect(work).toHaveBeenCalledTimes(2)
})
