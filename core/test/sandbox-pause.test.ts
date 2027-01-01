import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { DAEMON_PATH, PROTOCOL_VERSION } from '@lunal/shared'
import { expect, test, vi } from 'vitest'
import { WebSocket } from 'ws'
import type { Sandbox } from '../src/generated/prisma/client.js'

const pause = vi.hoisted(() => vi.fn())
const sandbox = { id: 'pause-test', provider: 'fake', credentialId: 'key', externalId: 'vm', status: 'RUNNING', tokenVersion: 1 } as Sandbox

vi.mock('../src/lib/prisma.js', () => ({
  prisma: { sandbox: { findUnique: async () => sandbox, updateMany: async () => ({ count: 1 }) } },
}))
vi.mock('../src/services/credential-service.js', () => ({
  getCredential: async () => ({ id: 'key' }),
  revealCredentials: () => ({}),
  requireProvider: () => ({ info: { name: 'Fake' }, pause }),
}))

const { daemonToken } = await import('../src/lib/crypto.js')
const { daemonStatus, handleDaemonUpgrade, waitForDaemon } = await import('../src/services/daemon-gateway.js')
const { pauseOnProvider } = await import('../src/services/sandbox-service.js')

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
    expect(await closed).toBe(1006)

    connect()
    expect(await waitForDaemon(sandbox.id, 1_000)).toBe(true)
  } finally {
    for (const socket of sockets) socket.terminate()
    await new Promise<void>((done) => server.close(() => done()))
  }
})
