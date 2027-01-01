import { randomBytes, randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import {
  CloseCode,
  DAEMON_PATH,
  DAEMON_SOCKET_PATH,
  decodeDaemonFrame,
  encodeWsMessage,
  maxPreviewMessageBytes,
  HEARTBEAT_MS,
  HELLO_TIMEOUT_MS,
  MAX_MESSAGE_BYTES,
  parseDaemonMessage,
  PROTOCOL_VERSION,
  type CoreMessage,
  type DaemonError,
  type DaemonEvent,
  type DaemonMethod,
  type DaemonMethods,
  type DaemonNotification,
  type DaemonNotifications,
} from '@lunal/shared'
import { WebSocketServer, type RawData, type WebSocket } from 'ws'
import { verifyDaemonToken, verifyLegacyDaemonToken, legacyDaemonTokensUntil } from '../lib/crypto.js'
import { HttpError } from '../lib/http-error.js'
import { prisma } from '../lib/prisma.js'

/*
 * Where sandbox daemons connect (see shared/src/daemon-protocol.ts). Each
 * daemon dials in, says hello with its sandbox's token, and from then on
 * core calls its methods over that socket. One connection per sandbox: a
 * new one replaces the old.
 *
 * Connections live in this process's memory. With several core instances,
 * a sandbox is reachable only from the one its daemon is connected to.
 */

/** Protocol versions core speaks. */
const SUPPORTED_PROTOCOLS = [PROTOCOL_VERSION]
/** Silence longer than this (no pings, no responses) means the daemon is gone. */
const SILENCE_LIMIT_MS = HEARTBEAT_MS * 3
const DEFAULT_CALL_TIMEOUT_MS = 30_000

interface Pending {
  resolve(result: unknown): void
  reject(error: Error): void
  timer: NodeJS.Timeout
}

interface DaemonConnection {
  sandboxId: string
  socket: WebSocket
  version: string
  protocol: number
  /** The port it serves shells on straight to browsers, if it does. */
  terminalPort: number | null
  /** Whether the daemon accepts binary preview WebSocket frames (`ws.send`). */
  binaryPreview: boolean
  /** The token version it connected with (null: a legacy token), to key its terminal tickets. */
  tokenVersion: number | null
  connectedAt: Date
  lastSeenAt: number
  pending: Map<string, Pending>
}

const connections = new Map<string, DaemonConnection>()
/**
 * Per sandbox: `connect:<id>`, `disconnect:<id>`, and `event:<id>` with
 * (event, data) for what its daemon reports. Event data comes from inside a
 * sandbox: listeners check it before use.
 */
const bus = new EventEmitter().setMaxListeners(0)
const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES })

const send = (socket: WebSocket, message: CoreMessage) => socket.send(JSON.stringify(message))

const isLive = (status: string) => status === 'STARTING' || status === 'RUNNING' || status === 'STOPPED'

/** Takes daemon WebSocket upgrades. Returns false for any other path. */
export const handleDaemonUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
  const { pathname } = new URL(req.url ?? '/', 'http://core')
  if (pathname === DAEMON_SOCKET_PATH) {
    acceptLink(req, socket, head)
    return true
  }
  if (pathname !== DAEMON_PATH) return false
  wss.handleUpgrade(req, socket, head, (ws) => accept(ws))
  return true
}

/*
 * Connections daemons open for one busy socket each (see DAEMON_SOCKET_PATH).
 * Core offers one with a token that works once; whoever offered it takes it.
 */
const offers = new Map<string, { sandboxId: string; socket: WebSocket | null }>()
const links = new Map<string, Set<WebSocket>>()

const acceptLink = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
  const offer = offers.get(/^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '')
  if (!offer || offer.socket) {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n')
    return void socket.destroy()
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    offer.socket = ws
    // Nothing is read until there's a browser to pass it to.
    ws.pause()
    const open = links.get(offer.sandboxId) ?? new Set()
    links.set(offer.sandboxId, open.add(ws))
    ws.on('error', () => ws.terminate())
    ws.on('close', () => {
      open.delete(ws)
      if (!open.size && links.get(offer.sandboxId) === open) links.delete(offer.sandboxId)
    })
  })
}

/** Offers the sandbox's daemon a connection for one socket. `take` ends the offer: the connection, paused, if it was used and is still open. */
export const offerLink = (sandboxId: string) => {
  const token = randomBytes(32).toString('base64url')
  const offer = { sandboxId, socket: null as WebSocket | null }
  offers.set(token, offer)
  return {
    token,
    take: (used: boolean) => {
      offers.delete(token)
      if (used && offer.socket?.readyState === offer.socket?.OPEN) return offer.socket
      offer.socket?.terminate()
      return null
    },
  }
}

/** Ends the sandbox's connections of that kind, with its daemon's. */
const closeLinks = (sandboxId: string) => {
  for (const socket of links.get(sandboxId) ?? []) socket.terminate()
}

const accept = (socket: WebSocket) => {
  let connection: DaemonConnection | null = null
  let greeting = false
  const helloTimer = setTimeout(() => socket.close(CloseCode.HelloTimeout, 'no hello'), HELLO_TIMEOUT_MS)

  socket.on('message', (data: RawData, isBinary) => {
    if (isBinary) {
      // Terminal output, preview HTTP chunks, and preview/desktop WebSocket frames (no base64, no JSON).
      if (!connection) return
      connection.lastSeenAt = Date.now()
      const frame = decodeDaemonFrame(Buffer.isBuffer(data) ? data : Buffer.concat(Array.isArray(data) ? data : [Buffer.from(data)]))
      if (frame && (frame.kind === 'terminal.data' || connection.binaryPreview))
        bus.emit(`event:${connection.sandboxId}`, frame.kind, frame)
      return
    }
    const message = parseDaemonMessage(data.toString())
    if (!message) return

    if (!connection) {
      if (message.type !== 'hello' || greeting) return
      greeting = true
      void greet(socket, message.token, message.protocol, message.version, message.terminalPort, message.binaryPreview).then(
        (accepted) => {
          clearTimeout(helloTimer)
          connection = accepted
        },
        (error: unknown) => {
          console.error('[daemon] hello failed', error)
          clearTimeout(helloTimer)
          socket.close(1011, 'server error')
        },
      )
      return
    }

    connection.lastSeenAt = Date.now()
    if (message.type === 'ping') return send(socket, { type: 'pong', at: message.at })
    if (message.type === 'event') {
      bus.emit(`event:${connection.sandboxId}`, message.event, message.data)
      bus.emit(`any:${message.event}`, connection.sandboxId, message.data)
      return
    }
    if (message.type === 'response') {
      const pending = connection.pending.get(message.id)
      if (!pending) return
      connection.pending.delete(message.id)
      clearTimeout(pending.timer)
      if (message.ok) pending.resolve(message.result)
      else pending.reject(daemonError(message.error))
    }
  })

  socket.on('close', () => {
    clearTimeout(helloTimer)
    if (!connection) return
    failPending(connection, new HttpError(503, 'daemon_disconnected', 'The sandbox disconnected.'))
    if (connections.get(connection.sandboxId) === connection) {
      connections.delete(connection.sandboxId)
      console.log('[daemon] disconnected', connection.sandboxId)
    }
    // Also for a replaced connection: what was opened through it went with it.
    bus.emit(`disconnect:${connection.sandboxId}`, connection.socket)
  })

  socket.on('error', () => socket.terminate())
}

/** Checks a hello and registers the daemon. Null when it was turned away (the socket is closed). */
const greet = async (
  socket: WebSocket,
  token: string,
  protocol: number,
  version: string,
  terminalPort?: number,
  binaryPreview?: boolean,
) => {
  const load = (id: string) => prisma.sandbox.findUnique({ where: { id }, select: { id: true, status: true, tokenVersion: true } })
  const current = await verifyDaemonToken(token, load)
  const sandbox = current ?? (await verifyLegacyDaemonToken(token, load))
  if (!sandbox || !isLive(sandbox.status)) {
    socket.close(CloseCode.Unauthorized, 'unknown sandbox')
    return null
  }
  if (!SUPPORTED_PROTOCOLS.includes(protocol)) {
    socket.close(CloseCode.UnsupportedProtocol, `protocol ${protocol} is not supported`)
    return null
  }
  // Closed while the database answered.
  if (socket.readyState !== socket.OPEN) return null
  const sandboxId = sandbox.id
  // The version moved on while the database answered (a revocation or a restart; it read the one
  // before): turned away here. Nothing is awaited between this check and registering, so a bump either
  // came before and raised the floor this checks, or comes after and its disconnect finds this one.
  if ((current ? sandbox.tokenVersion : 0) < (minimumVersion.get(sandboxId) ?? 0)) {
    socket.close(CloseCode.Unauthorized, 'tokens revoked')
    return null
  }

  const previous = connections.get(sandboxId)
  // A legacy token (one an old git helper held, so maybe copied) never takes over a live connection.
  if (!current && previous) {
    socket.close(CloseCode.Unauthorized, 'token retired')
    return null
  }
  const connection: DaemonConnection = {
    sandboxId,
    socket,
    version,
    protocol,
    terminalPort: terminalPort ?? null,
    binaryPreview: binaryPreview === true,
    tokenVersion: current ? sandbox.tokenVersion : null,
    connectedAt: new Date(),
    lastSeenAt: Date.now(),
    pending: new Map(),
  }
  connections.set(sandboxId, connection)
  reconnectingAfterPause.delete(sandboxId)
  if (previous) {
    // No answer comes over the old one any more, and after a pause it may not even close: what waits on it can go over this one.
    failPending(previous, new HttpError(503, 'sandbox_paused', 'The sandbox reconnected before it answered. Try again.'))
    previous.socket.close(CloseCode.Replaced, 'another daemon connected')
  }
  send(socket, {
    type: 'welcome',
    sandboxId,
    heartbeatMs: HEARTBEAT_MS,
    binaryTerminal: true,
    binaryPreview: connection.binaryPreview,
    desktopStart: true,
    previewLinks: true,
  })
  console.log('[daemon] connected', sandboxId, `v${version}`)
  bus.emit(`connect:${sandboxId}`)
  return connection
}

/** Ends the calls still waiting for an answer over this connection. */
const failPending = ({ pending }: DaemonConnection, error: HttpError) => {
  for (const call of pending.values()) {
    clearTimeout(call.timer)
    call.reject(error)
  }
  pending.clear()
}

const daemonError = (error: DaemonError) => new HttpError(502, `daemon_${error.code}`, error.message)

/** Whether the sandbox's daemon is connected, and which version it runs. */
export const daemonStatus = (sandboxId: string) => {
  const connection = connections.get(sandboxId)
  return connection
    ? { connected: true as const, version: connection.version, connectedAt: connection.connectedAt, terminalPort: connection.terminalPort }
    : { connected: false as const }
}

/** When the sandbox's connected daemon was last heard from; 0 when none is connected. */
export const daemonSeenAt = (sandboxId: string) => connections.get(sandboxId)?.lastSeenAt ?? 0

/**
 * The token version the sandbox's connected daemon holds (null: a legacy
 * token), or undefined when none is connected. Terminal tickets are keyed
 * with it, so they match the daemon that will check them even right after
 * a bump.
 */
export const daemonTokenVersion = (sandboxId: string) => connections.get(sandboxId)?.tokenVersion

/** Calls a method on the sandbox's daemon. Rejects with an HttpError if it isn't connected, fails or times out. */
export const callDaemon = <M extends DaemonMethod>(
  sandboxId: string,
  method: M,
  params: DaemonMethods[M]['params'],
  options: { timeoutMs?: number } = {},
): Promise<DaemonMethods[M]['result']> => {
  const connection = connections.get(sandboxId)
  if (!connection) return Promise.reject(new HttpError(409, 'daemon_not_connected', 'The sandbox isn’t connected.'))

  const id = randomUUID()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      connection.pending.delete(id)
      reject(new HttpError(504, 'daemon_timeout', `The sandbox didn’t answer ${method} in time.`))
    }, options.timeoutMs ?? DEFAULT_CALL_TIMEOUT_MS)
    connection.pending.set(id, { resolve: resolve as (result: unknown) => void, reject, timer })
    send(connection.socket, { type: 'request', id, method, params })
  })
}

/** Sends a call that gets no answer. False if the daemon isn't connected. */
export const notifyDaemon = <N extends DaemonNotification>(sandboxId: string, method: N, params: DaemonNotifications[N]) => {
  const connection = connections.get(sandboxId)
  if (!connection) return false
  send(connection.socket, { type: 'notify', method, params })
  return true
}

/** Sends a preview/desktop WebSocket message: raw binary frame when the daemon supports it, else base64 JSON. */
export const sendDaemonWsMessage = (sandboxId: string, id: string, bytes: Uint8Array, binary: boolean) => {
  const connection = connections.get(sandboxId)
  if (!connection || connection.socket.readyState !== connection.socket.OPEN) return 'disconnected'
  if (bytes.byteLength > maxPreviewMessageBytes(connection.binaryPreview)) return 'too_large'
  if (connection.binaryPreview) {
    connection.socket.send(encodeWsMessage(id, bytes, binary))
  } else {
    const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    send(connection.socket, { type: 'notify', method: 'ws.send', params: { id, data: buf.toString('base64'), binary } })
  }
  return 'sent'
}

/** Resolves once the sandbox's daemon is connected; false if it doesn't connect within `timeoutMs`. */
export const waitForDaemon = (sandboxId: string, timeoutMs: number) =>
  new Promise<boolean>((resolve) => {
    if (connections.has(sandboxId)) return resolve(true)
    const done = (connected: boolean) => {
      clearTimeout(timer)
      bus.off(`connect:${sandboxId}`, onConnect)
      resolve(connected)
    }
    const onConnect = () => done(true)
    const timer = setTimeout(() => done(false), timeoutMs)
    bus.on(`connect:${sandboxId}`, onConnect)
  })

/**
 * Follows one daemon connection: its events, and its end. Returns a function
 * that stops listening. Something opened through a connection (a terminal)
 * goes with it, so the listener ends when that connection does.
 */
export const followDaemon = (sandboxId: string, listeners: { onEvent(event: string, data: unknown): void; onDisconnect(): void }) => {
  const socket = connections.get(sandboxId)?.socket
  const onEvent = (event: string, data: unknown) => listeners.onEvent(event, data)
  const onDisconnect = (closed: WebSocket) => {
    if (closed !== socket) return
    stop()
    listeners.onDisconnect()
  }
  const stop = () => {
    bus.off(`event:${sandboxId}`, onEvent)
    bus.off(`disconnect:${sandboxId}`, onDisconnect)
  }
  if (!socket) {
    queueMicrotask(() => listeners.onDisconnect())
    return stop
  }
  bus.on(`event:${sandboxId}`, onEvent)
  bus.on(`disconnect:${sandboxId}`, onDisconnect)
  return stop
}

/** Listens for one event from every sandbox's daemon, for as long as core runs. Its data comes from inside a sandbox: check it. */
export const onDaemonEvent = (event: DaemonEvent, listener: (sandboxId: string, data: unknown) => void) => {
  bus.on(`any:${event}`, listener)
}

/** Drops the sandbox's daemon, if connected: its sandbox has ended, or its tokens were revoked. The daemon exits. */
export const disconnectDaemon = (sandboxId: string, reason = 'sandbox ended') => {
  reconnectingAfterPause.delete(sandboxId)
  const connection = connections.get(sandboxId)
  if (connection) {
    // At once: a machine that's gone never answers the close.
    failPending(connection, new HttpError(503, 'daemon_disconnected', 'The sandbox disconnected.'))
    connection.socket.close(CloseCode.Unauthorized, reason)
  }
  closeLinks(sandboxId)
}

const reconnectingAfterPause = new Set<string>()
export const daemonWasPaused = (sandboxId: string) => reconnectingAfterPause.has(sandboxId)

/**
 * A provider can freeze the VM before its sockets close. Drop the connection
 * it had then without retiring the daemon; one made since (it's up again) stays.
 */
export const disconnectPausedDaemon = (sandboxId: string, before: ReturnType<typeof daemonStatus>) => {
  const connection = connections.get(sandboxId)
  if (connection && !(before.connected && connection.connectedAt === before.connectedAt)) return
  if (connection) {
    reconnectingAfterPause.add(sandboxId)
    connections.delete(sandboxId)
    failPending(connection, new HttpError(503, 'sandbox_paused', 'The sandbox was paused. Try again.'))
    connection.socket.terminate()
  }
  closeLinks(sandboxId)
}

/**
 * The lowest token version a sandbox's daemon may still connect with, after a
 * revocation. A daemon whose hello was being checked as the version moved on
 * read the old one; this turns it away (greet). Only for this instance.
 */
const minimumVersion = new Map<string, number>()

/** Turns away any daemon still connecting with a token from before `version`. For every bump (sandbox-tokens.ts). */
export const raiseTokenFloor = (sandboxId: string, version: number) => {
  minimumVersion.set(sandboxId, Math.max(version, minimumVersion.get(sandboxId) ?? 0))
}

/** Closes every daemon connection so they reconnect to the next instance. For shutdown. */
export const closeDaemonConnections = () => {
  for (const connection of connections.values()) connection.socket.close(1001, 'core restarting')
  for (const sandboxId of [...links.keys()]) closeLinks(sandboxId)
}

// Drops daemons that went silent without closing (a dead network, a frozen sandbox).
setInterval(() => {
  const cutoff = Date.now() - SILENCE_LIMIT_MS
  const legacyOver = Date.now() >= legacyDaemonTokensUntil()
  for (const connection of connections.values()) {
    if (connection.lastSeenAt < cutoff) {
      console.warn('[daemon] silent, dropping', connection.sandboxId)
      connection.socket.terminate()
      closeLinks(connection.sandboxId)
    } else if (legacyOver && connection.tokenVersion === null) {
      // Past the cutoff, a daemon still on a legacy token goes; its next use starts one with a current token.
      connection.socket.close(CloseCode.Unauthorized, 'token retired')
    }
  }
}, HEARTBEAT_MS).unref()
