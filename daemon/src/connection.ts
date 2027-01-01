import {
  CloseCode,
  decodeDaemonFrame,
  FINAL_CLOSE_CODES,
  HEARTBEAT_MS,
  HELLO_TIMEOUT_MS,
  MAX_MESSAGE_BYTES,
  parseCoreMessage,
  PROTOCOL_VERSION,
  type DaemonMessage,
  type RequestMessage,
  type WelcomeMessage,
} from '@lunal/shared'
import { VERSION, type Config } from './config.ts'
import { log } from './log.ts'
import type { Rpc } from './rpc.ts'

/** Reconnect delays: doubling from the first to the last, with jitter. */
const RETRY_FIRST_MS = 500
const RETRY_MAX_MS = 30_000
/** A connection that lasts this long resets the delay back to the first. */
const STABLE_MS = 30_000
/** Missed pongs before the link counts as dead. */
const MISSED_PONGS = 2
/** How often to look whether the sandbox was paused, and how far the clock has to jump to say so. */
const PAUSE_CHECK_MS = 1000
const PAUSE_JUMP_MS = 300
/** How long core has to answer after a pause before the link counts as dead. */
const PAUSE_PONG_MS = 2000

type State = 'idle' | 'connecting' | 'ready' | 'stopped'

export interface ConnectionEvents {
  /** core closed with a final code: reconnecting wouldn't help. */
  onFinal(code: number, reason: string): void
}

/**
 * The daemon's one link to core. Connects, says hello, keeps the link alive
 * with pings, answers core's requests, and reconnects with backoff whenever
 * the link drops, until core closes it for good or `stop` is called.
 *
 * Every handler checks it still belongs to the current socket, so events
 * from a socket that has been replaced are ignored.
 */
export class Connection {
  private state: State = 'idle'
  private socket: WebSocket | null = null
  private attempt = 0
  private timers = new Set<ReturnType<typeof setTimeout>>()
  private heartbeat: ReturnType<typeof setInterval> | null = null
  private pauseCheck: ReturnType<typeof setInterval> | null = null
  private lastPongAt = 0
  private sandboxId: string | null = null

  constructor(
    private readonly config: Config,
    private readonly rpc: Rpc,
    private readonly events: ConnectionEvents,
  ) {}

  get connected() {
    return this.state === 'ready'
  }

  start() {
    if (this.state !== 'idle') return
    this.connect()
  }

  /** Closes the link and stops reconnecting. */
  stop() {
    if (this.state === 'stopped') return
    this.state = 'stopped'
    this.clearTimers()
    this.detach()
    this.socket?.close(1000, 'daemon stopping')
    this.socket = null
  }

  private connect() {
    this.state = 'connecting'
    log.info('connecting', { url: this.config.url, attempt: this.attempt })

    let socket: WebSocket
    try {
      socket = new WebSocket(this.config.url)
    } catch (error) {
      log.error('could not open the connection', { error: String(error) })
      return this.retry()
    }
    socket.binaryType = 'arraybuffer'
    this.socket = socket
    const current = () => this.socket === socket && this.state !== 'stopped'

    const helloTimer = this.after(HELLO_TIMEOUT_MS, () => {
      if (current() && this.state === 'connecting') {
        log.warn('no welcome from core in time')
        this.abandon(socket, CloseCode.HelloTimeout, 'no welcome')
      }
    })

    socket.addEventListener('open', () => {
      if (!current()) return
      this.send({
        type: 'hello',
        token: this.config.token,
        protocol: PROTOCOL_VERSION,
        version: VERSION,
        ...(this.config.terminalPort && { terminalPort: this.config.terminalPort }),
        binaryPreview: true,
      })
    })

    socket.addEventListener('message', (event) => {
      if (!current()) return
      if (typeof event.data !== 'string') {
        if (this.state !== 'ready') return
        const bytes =
          event.data instanceof ArrayBuffer
            ? new Uint8Array(event.data)
            : ArrayBuffer.isView(event.data)
              ? new Uint8Array(event.data.buffer, event.data.byteOffset, event.data.byteLength)
              : null
        if (!bytes || bytes.length > MAX_MESSAGE_BYTES) return
        const frame = decodeDaemonFrame(bytes)
        if (frame?.kind === 'ws.message') this.rpc.notifyWsBinary(frame.id, frame.data, frame.binary)
        return
      }
      if (event.data.length > MAX_MESSAGE_BYTES) return
      const message = parseCoreMessage(event.data)
      if (!message) return log.warn('dropped a malformed message')

      switch (message.type) {
        case 'welcome':
          if (this.state !== 'connecting') return
          this.clearTimer(helloTimer)
          this.onWelcome(socket, message)
          return
        case 'pong':
          this.lastPongAt = Date.now()
          return
        case 'request':
          if (this.state === 'ready') void this.answer(socket, message)
          return
        case 'notify':
          if (this.state === 'ready') this.rpc.notify(message.method, message.params)
          return
      }
    })

    // A failed connection fires error then close; close does the work.
    socket.addEventListener('error', () => {})

    socket.addEventListener('close', (event) => {
      if (this.socket !== socket) return
      this.socket = null
      this.clearTimers()
      this.detach()
      if (this.state === 'stopped') return

      const reason = event.reason || 'no reason'
      if (FINAL_CLOSE_CODES.includes(event.code)) {
        log.error('core closed the connection for good', { code: event.code, reason })
        this.state = 'stopped'
        return this.events.onFinal(event.code, reason)
      }
      log.warn('disconnected', { code: event.code, reason })
      this.retry()
    })
  }

  private onWelcome(
    socket: WebSocket,
    { sandboxId, heartbeatMs, binaryTerminal = false, binaryPreview = false, desktopStart = false, previewLinks = false }: WelcomeMessage,
  ) {
    this.state = 'ready'
    this.sandboxId = sandboxId
    this.lastPongAt = Date.now()
    log.info('connected', { sandboxId, binaryTerminal, binaryPreview })
    this.rpc.desktopStart = desktopStart
    this.rpc.previewLinks = previewLinks
    const sendBin = (frame: Uint8Array<ArrayBuffer>) => this.socket === socket && this.sendBinary(frame)
    this.rpc.attach(
      (event, data) => this.socket === socket && this.send({ type: 'event', event, data }),
      binaryTerminal ? sendBin : null,
      binaryPreview ? sendBin : null,
      () => (this.socket === socket ? socket.bufferedAmount : 0),
    )

    // Only a link that stays up resets the backoff, so a flapping one keeps slowing down.
    this.after(STABLE_MS, () => {
      if (this.socket === socket) this.attempt = 0
    })

    const interval = Math.max(1000, heartbeatMs || HEARTBEAT_MS)
    this.heartbeat = setInterval(() => {
      if (this.socket !== socket) return
      if (Date.now() - this.lastPongAt > interval * (MISSED_PONGS + 1)) {
        log.warn('core stopped answering pings')
        this.abandon(socket, CloseCode.HeartbeatTimeout, 'no pong')
        return
      }
      this.send({ type: 'ping', at: Date.now() })
    }, interval)

    // A paused sandbox wakes with the time moved on but its uptime not (a slow machine moves both). Its link is
    // likely dead and core is waiting for a new one, so it's tried now instead of at the next heartbeats.
    const sinceBoot = () => Date.now() - performance.now()
    let before = sinceBoot()
    this.pauseCheck = setInterval(() => {
      const jump = sinceBoot() - before
      before += jump
      if (this.socket !== socket || jump < PAUSE_JUMP_MS) return
      const askedAt = Date.now()
      this.send({ type: 'ping', at: askedAt })
      this.after(PAUSE_PONG_MS, () => {
        if (this.socket !== socket || this.lastPongAt >= askedAt) return
        log.warn('the sandbox was paused, and its connection with it')
        this.abandon(socket, CloseCode.HeartbeatTimeout, 'no pong')
      })
    }, PAUSE_CHECK_MS)
  }

  private async answer(socket: WebSocket, request: RequestMessage) {
    const outcome = await this.rpc.call(request.method, request.params)
    // The link may have dropped while the method ran: core has given up on this request.
    if (this.socket !== socket) return
    this.send(
      outcome.ok
        ? { type: 'response', id: request.id, ok: true, result: outcome.result }
        : { type: 'response', id: request.id, ok: false, error: outcome.error },
    )
  }

  private send(message: DaemonMessage) {
    if (this.socket?.readyState !== WebSocket.OPEN) return false
    this.socket.send(JSON.stringify(message))
    return true
  }

  private sendBinary(frame: Uint8Array<ArrayBuffer>) {
    if (this.socket?.readyState !== WebSocket.OPEN) return false
    this.socket.send(frame)
    return true
  }

  /**
   * Gives up on a socket that has gone quiet and reconnects now. Its close
   * handshake may never finish on a dead link, so this doesn't wait for it:
   * the late close event is ignored, being from a socket no longer current.
   */
  private abandon(socket: WebSocket, code: number, reason: string) {
    if (this.socket !== socket) return
    this.socket = null
    this.clearTimers()
    this.detach()
    try {
      socket.close(code, reason)
    } catch {
      // Already closing.
    }
    this.retry()
  }

  /** The link is gone: nothing more goes out, and what belonged to it ends. */
  private detach() {
    this.rpc.attach(null)
  }

  private retry() {
    if (this.state === 'stopped') return
    this.state = 'connecting'
    const ceiling = Math.min(RETRY_MAX_MS, RETRY_FIRST_MS * 2 ** this.attempt)
    // Full jitter between half and all of the ceiling, so daemons don't reconnect in lockstep after a core restart.
    const delay = Math.round(ceiling / 2 + Math.random() * (ceiling / 2))
    this.attempt++
    log.info('reconnecting', { inMs: delay, sandboxId: this.sandboxId })
    this.after(delay, () => this.connect())
  }

  private after(ms: number, fn: () => void) {
    const timer = setTimeout(() => {
      this.timers.delete(timer)
      fn()
    }, ms)
    this.timers.add(timer)
    return timer
  }

  private clearTimer(timer: ReturnType<typeof setTimeout>) {
    clearTimeout(timer)
    this.timers.delete(timer)
  }

  private clearTimers() {
    for (const timer of this.timers) clearTimeout(timer)
    this.timers.clear()
    if (this.heartbeat) clearInterval(this.heartbeat)
    this.heartbeat = null
    if (this.pauseCheck) clearInterval(this.pauseCheck)
    this.pauseCheck = null
  }
}
