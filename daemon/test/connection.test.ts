import { HEARTBEAT_MS } from '@lunal/shared'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Connection } from '../src/connection.ts'
import { Rpc } from '../src/rpc.ts'

const links: CoreSocket[] = []
let pings = 0
let connection: Connection

/** A connection to core, which welcomes the daemon and answers its pings until the link dies. */
class CoreSocket extends EventTarget {
  static readonly OPEN = 1
  readonly readyState = CoreSocket.OPEN
  dead = false

  constructor() {
    super()
    links.push(this)
    queueMicrotask(() => this.dispatchEvent(new Event('open')))
  }

  send(data: string) {
    const message = JSON.parse(data)
    if (message.type === 'ping') pings++
    if (this.dead) return
    const answer =
      message.type === 'hello' ? { type: 'welcome', sandboxId: 'box', heartbeatMs: HEARTBEAT_MS } : { type: 'pong', at: message.at }
    queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(answer) })))
  }

  close() {}
}

beforeEach(async () => {
  links.length = pings = 0
  vi.useFakeTimers()
  vi.stubGlobal('WebSocket', CoreSocket)
  vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  connection = new Connection({ url: 'ws://core', token: 't' }, new Rpc(), { onFinal: () => {} })
  connection.start()
  await vi.advanceTimersByTimeAsync(5_000)
  expect(connection.connected).toBe(true)
})
afterEach(() => {
  connection.stop()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** As a paused sandbox wakes: the time moved on, its uptime didn't. */
const wakeAfter = (ms: number) => vi.setSystemTime(Date.now() + ms)

test('after a pause that killed its link, connects again within seconds', async () => {
  links[0]!.dead = true
  wakeAfter(10_000)
  await vi.advanceTimersByTimeAsync(4_000)
  expect(links).toHaveLength(2)
  expect(connection.connected).toBe(true)
})

test('after a pause its link survived, keeps it', async () => {
  wakeAfter(10_000)
  await vi.advanceTimersByTimeAsync(4_000)
  expect(pings).toBe(1)
  expect(links).toHaveLength(1)
  expect(connection.connected).toBe(true)
})

test('without a pause, pings only at its heartbeats', async () => {
  await vi.advanceTimersByTimeAsync(HEARTBEAT_MS * 2)
  expect(pings).toBe(2)
  expect(links).toHaveLength(1)
})
