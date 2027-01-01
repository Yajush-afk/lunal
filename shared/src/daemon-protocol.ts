import type { AgentCommand, AgentEvent, AgentInput, AgentModel, RequestReply } from './agent-stream.js'
/*
 * How core and the daemon talk. The daemon runs inside a sandbox and dials
 * out to core over one WebSocket; core never connects to the sandbox.
 *
 *   daemon ── hello ──▶ core       token, protocol, version
 *   daemon ◀── welcome ── core     the sandbox it is, heartbeat interval
 *   daemon ── ping ──▶ core        every heartbeatMs; core answers pong
 *   daemon ◀── request ── core     a method call, by id
 *   daemon ── response ──▶ core    its result or error, same id
 *   daemon ◀── notify ── core      a call that needs no answer (keystrokes)
 *   daemon ── event ──▶ core       something that happened (terminal output)
 *
 * Control messages use JSON. After negotiation, terminal output and
 * preview data can use binary frames on the same WebSocket.
 */

/** Bumped on breaking changes. Core accepts this version and, once there is one, the one before. */
export const PROTOCOL_VERSION = 1

/** The WebSocket path on core that daemons connect to. */
export const DAEMON_PATH = '/api/daemon'
/**
 * Where the daemon opens a connection of its own for one busy socket (the
 * desktop's stream), so it doesn't share the link with everything else. The
 * token core gave for it (`ws.open`'s `link`) goes in the Authorization
 * header; from there on the socket's messages pass as they are, both ways.
 */
export const DAEMON_SOCKET_PATH = `${DAEMON_PATH}/socket`

/** Largest message either side accepts. */
export const MAX_MESSAGE_BYTES = 16 * 1024 * 1024

/** Leave 32 KiB for the JSON and a 4096-character path (up to 6 bytes per escaped character). Base64 uses 4 bytes for every 3. */
export const MAX_DAEMON_FILE_BYTES = Math.floor((MAX_MESSAGE_BYTES - 32 * 1024) / 4) * 3

/** How long the daemon has after connecting to say hello. */
export const HELLO_TIMEOUT_MS = 10_000

/** Default heartbeat interval; core can set another in `welcome`. */
export const HEARTBEAT_MS = 15_000

/**
 * Close codes core uses. The first three are final: the daemon exits instead
 * of reconnecting. Anything else (1001 when core restarts, say) means retry.
 */
export const CloseCode = {
  /** Bad token, or its sandbox is gone. */
  Unauthorized: 4001,
  /** Core doesn't speak this protocol version: the daemon needs updating. */
  UnsupportedProtocol: 4002,
  /** Another daemon connected for the same sandbox. */
  Replaced: 4003,
  /** No hello in time. */
  HelloTimeout: 4004,
  /** Nothing heard from the other side for too long. */
  HeartbeatTimeout: 4005,
} as const

export const FINAL_CLOSE_CODES: readonly number[] = [CloseCode.Unauthorized, CloseCode.UnsupportedProtocol, CloseCode.Replaced]

/** What the sandbox reports about the daemon and the machine. */
export interface DaemonHealth {
  version: string
  protocol: number
  pid: number
  uptimeMs: number
  platform: string
  arch: string
  hostname: string
  cpus: number
  /** 1, 5 and 15 minute load averages. */
  load: number[]
  memory: { totalBytes: number; freeBytes: number; daemonRssBytes: number }
}

export interface ExecParams {
  command: string
  cwd?: string
  env?: Record<string, string>
  timeoutMs: number
}

export interface ExecResult {
  /** Null when it was killed for running past its timeout. */
  exitCode: number | null
  stdout: string
  stderr: string
  timedOut: boolean
}

export interface FsEntry {
  name: string
  type: 'dir' | 'file' | 'symlink' | 'other'
  size: number
}

export type FsReadResult =
  | { type: 'file'; size: number; tooLarge: false; base64: string }
  | { type: 'file'; size: number; tooLarge: true; base64: null }
  | { type: 'dir' | 'other' }
  | { type: 'missing' }

/** Methods core can call on the daemon: their params and results. Paths are absolute. */
export interface TerminalOpenParams {
  id: string
  cols: number
  rows: number
  /** Its folder; the home folder when left out or not there. */
  cwd?: string
  /** Variables set in the shell, on top of the daemon's own. */
  env?: Record<string, string>
  /** What core opened it as ('start': an environment's start script), listed back by `terminal.list`. */
  kind?: string
  /** Output (base64) shown above the shell's own: a terminal brought back from a saved sandbox. */
  history?: string
  /** A command typed into the shell once it's ready: run unless `enter` is false, which leaves it at the prompt. */
  run?: string
  enter?: boolean
  /** A file `run` waits to be gone first (dependencies installing). */
  waitFor?: string
  /** Opened only the first time since the daemon started; later calls answer `skipped`. */
  once?: boolean
}

export interface TerminalInfo {
  id: string
  kind: string | null
  /** Its folder at the last prompt. */
  cwd: string | null
  /** The command it's running, null at the prompt. */
  command: string | null
  /** Recent output, base64. */
  history?: string
}

export interface DaemonMethods {
  health: { params: undefined; result: DaemonHealth }
  /** Runs a command in a login shell and waits for it. */
  exec: { params: ExecParams; result: ExecResult }
  /** One directory level, unsorted. */
  'fs.list': { params: { path: string; limit: number }; result: { entries: FsEntry[]; truncated: boolean } }
  /** A file's bytes, unless it's bigger than `maxBytes`. */
  'fs.read': { params: { path: string; maxBytes: number }; result: FsReadResult }
  /** Writes a file, creating its folders. */
  'fs.write': { params: { path: string; base64: string }; result: { size: number } }
  /** Replace a regular file only if its contents still match the SHA-256 from the read. */
  'fs.replace': { params: { root: string; path: string; base64: string; originalHash: string }; result: { size: number } }
  /** Opens a shell in a PTY; its output comes back as `terminal.data` events. */
  'terminal.open': { params: TerminalOpenParams; result: { pid: number | null; skipped?: boolean } }
  'terminal.close': { params: { id: string }; result: null }
  /** What each open shell is doing: its folder and running command (from its last prompt), and with `history` its recent output. */
  'terminal.list': { params: { history?: boolean }; result: TerminalInfo[] }
  /**
   * Picks up a shell the daemon kept through a lost link (or a core restart):
   * resizes it and answers with its recent output (base64) to replay. Fails
   * with `not_found` when there's no such shell.
   */
  'terminal.attach': { params: { id: string; cols: number; rows: number }; result: { pid: number; data: string } }
  /**
   * An HTTP request to a server on localhost in the sandbox (the preview
   * browser). Answers with the response's head; the body follows as
   * `http.data` events and an `http.end`.
   */
  'http.request': { params: HttpRequestParams; result: HttpResponseHead }
  /**
   * A WebSocket to localhost (a dev server's hot reload). Frames come back as
   * `ws.message` events, unless it's `linked`: then they pass over the
   * connection the daemon opened for it (DAEMON_SOCKET_PATH), and none of the
   * `ws.` messages are used.
   */
  'ws.open': { params: WsOpenParams; result: { protocol: string; linked?: boolean } }
  /**
   * A way to the desktop's stream straight from the daemon (DAEMON_DESKTOP_PATH):
   * the path to open on its port, for `ttlMs`. The daemon adds `authorization`
   * itself. Daemons older than this fail with `unknown_method`.
   */
  'desktop.link': { params: { port: number; authorization: string; ttlMs: number }; result: { path: string } }
  /** Starts a run of a coding agent. Its events come as `agent.event`. */
  'agent.start': { params: AgentStartParams; result: { started: true } }
  /**
   * Starts a chat's agent, on its session, without a message: one is being
   * typed, and finds it up. Answers before the agent is. False when there's
   * nothing to start (it's at work, or can't be started without a message).
   */
  'agent.warm': { params: AgentWarmParams; result: { warming: boolean } }
  /** A run's events after `after` (its seq), for catching up after a reconnect. */
  'agent.replay': { params: { runId: string; after: number }; result: { events: AgentEventEnvelope[]; ended: boolean } }
  /** Ends a conversation's agent process (the chat was closed). */
  'agent.close': { params: { chatId: string }; result: null }
  /** Acknowledges only the reply that consumes a pending request in this run. */
  'agent.reply': { params: { chatId: string; runId: string; requestId: string; reply: RequestReply }; result: { accepted: boolean } }
  /**
   * Gives the conversation's current run more from the user (see AgentInput
   * 'steer'). Not taken when that run is over or ending: core starts a new one then.
   */
  'agent.steer': { params: { chatId: string; input: Extract<AgentInput, { type: 'steer' }> }; result: { taken: boolean } }
  /**
   * Starts the agent without a prompt, reads the models and slash commands it
   * offers this account, and closes it. A refreshed login still comes back as
   * `agent.login`. Fails with `unsupported` for an agent that can't be asked.
   */
  'agent.discover': { params: AgentDiscoverParams; result: { models: AgentModel[]; commands: AgentCommand[] } }
}

export type AgentDiscoverParams = Pick<AgentStartParams, 'agent' | 'cwd' | 'env' | 'login'>

/** As the message would start it, so the agent is the one the message needs. */
export type AgentWarmParams = Omit<AgentStartParams, 'runId' | 'prompt'> & {
  prompt: Pick<AgentStartParams['prompt'], 'model' | 'effort' | 'access'>
}

/** The agents the daemon has a driver for. */
export type AgentKind =
  | 'claude-code'
  | 'codex'
  | 'opencode'
  | 'gemini'
  | 'qwen'
  | 'copilot'
  | 'cursor'
  | 'goose'
  | 'kimi'
  | 'kiro'
  | 'pi'
  | 'muse'
  | 'acp'

export interface AgentStartParams {
  /** The conversation: its agent process stays up between runs. */
  chatId: string
  runId: string
  agent: AgentKind
  /** Where the agent works. */
  cwd: string
  /** Its keys and settings. */
  env?: Record<string, string>
  /** The agent's own session to continue (from a previous run's run.session). */
  sessionId?: string
  /**
   * The conversation so far, as text. Only for an agent that can't load
   * `sessionId` (a new machine, an agent without session loading): it gets
   * this with the prompt, so it still knows what was said.
   */
  history?: string
  /** A subscription login the agent signs in with: written before it starts, and sent back (`agent.login`) when the agent refreshes it. */
  login?: AgentLogin
  prompt: Omit<Extract<AgentInput, { type: 'prompt' }>, 'type' | 'runId'>
}

/** A login file, like Codex's auth.json. */
export interface AgentLogin {
  /** The agent key it belongs to, echoed back with the refreshed file. */
  id: string
  /** Where the agent reads it; a leading ~/ is the sandbox user's home. */
  path: string
  content: string
  /** Other files the login needs beside it (Kimi's device id and config), written as given. */
  files?: { path: string; content: string }[]
}

/** An agent event as the daemon sends it: numbered per run, so a reconnect can catch up. */
export interface AgentEventEnvelope {
  chatId: string
  seq: number
  event: AgentEvent
}

/** Header lists keep repeats (set-cookie) and order. */
export type HeaderList = [name: string, value: string][]

export interface HttpRequestParams {
  id: string
  port: number
  method: string
  /** Path and query. */
  path: string
  headers: HeaderList
  /** The request body, base64. */
  body?: string
}

export interface HttpResponseHead {
  status: number
  statusText: string
  headers: HeaderList
}

export interface WsOpenParams {
  id: string
  port: number
  path: string
  headers: HeaderList
  protocols: string[]
  /** A token to give the socket a connection of its own with. Older daemons don't look at it. */
  link?: string
}

export type DaemonMethod = keyof DaemonMethods

/** Calls with no answer, for traffic too frequent to wait on. */
export interface DaemonNotifications {
  'terminal.input': { id: string; data: string }
  'terminal.resize': { id: string; cols: number; rows: number }
  /** Stop a response's body (the browser went away). */
  'http.cancel': { id: string }
  'ws.send': { id: string; data: string; binary: boolean }
  'ws.close': { id: string; code?: number; reason?: string }
  /** Stop, or a reply to something the agent asked, for a conversation's current run. */
  'agent.input': { chatId: string; input: Exclude<AgentInput, { type: 'prompt' | 'steer' }> }
  /** Answers `desktop.start`: the desktop is on, or why it isn't. */
  'desktop.started': { id: string; error?: string }
  /** Answers `preview.link`: the link, or why there's none. */
  'preview.linked': { id: string; url?: string; error?: string }
}

export type DaemonNotification = keyof DaemonNotifications

/** What the daemon reports without being asked. */
export interface DaemonEvents {
  /** Terminal output, base64: it's raw bytes and may split a character. */
  'terminal.data': { id: string; data: string }
  'terminal.exit': { id: string; code: number | null }
  /**
   * A browser connected straight to the daemon for this shell (see
   * DAEMON_TERMINAL_PORT): its output from here on also goes there. Sent after
   * all the output before it, so core knows where the browser's two streams meet.
   */
  'terminal.direct': { id: string }
  /** Someone is typing in a shell connected straight to the daemon (at most every so often): the sandbox is in use. */
  'terminal.active': { id: string }
  /** Someone is using the desktop on a stream straight from the daemon (at most every so often): the sandbox is in use. */
  'desktop.active': Record<string, never>
  /** A piece of an `http.request` response's body, base64. */
  'http.data': { id: string; data: string }
  /** The body is done, or broke off (`error`). */
  'http.end': { id: string; error?: string }
  /**
   * A frame from a WebSocket opened with `ws.open`; text frames as UTF-8, base64
   * either way. A core whose `welcome` says `binaryPreview` gets it as a binary
   * frame instead (see encodeWsMessage).
   */
  'ws.message': { id: string; data: string; binary: boolean }
  'ws.close': { id: string; code: number; reason: string }
  'agent.event': AgentEventEnvelope
  /** The agent refreshed its login: the new file, for core to keep (the old one stops working). */
  'agent.login': { id: string; content: string }
  /**
   * An agent wants the sandbox's desktop on. Core starts it (it has the
   * install and start script, and the password) and answers with
   * `desktop.started`. Only for a core whose `welcome` says `desktopStart`.
   */
  'desktop.start': { id: string }
  /**
   * An agent wants the public link to a port in the sandbox. Core signs those,
   * and answers with `preview.linked`. Only for a core whose `welcome` says
   * `previewLinks`.
   */
  'preview.link': { id: string; port: number }
}

export type DaemonEvent = keyof DaemonEvents

export interface DaemonError {
  code: string
  message: string
}

// daemon → core

export interface HelloMessage {
  type: 'hello'
  token: string
  protocol: number
  version: string
  /** The port it serves terminals on for browsers to connect to straight (DAEMON_TERMINAL_PORT). Older daemons leave it out. */
  terminalPort?: number
  /** Daemon takes preview WebSocket messages (`ws.send`) as binary frames (see encodeWsMessage). Older daemons leave it out. */
  binaryPreview?: boolean
}

export interface PingMessage {
  type: 'ping'
  /** Sender's clock, echoed back in the pong. */
  at: number
}

export type ResponseMessage =
  | { type: 'response'; id: string; ok: true; result: unknown }
  | { type: 'response'; id: string; ok: false; error: DaemonError }

export interface EventMessage {
  type: 'event'
  event: string
  data?: unknown
}

export type DaemonMessage = HelloMessage | PingMessage | ResponseMessage | EventMessage

// core → daemon

export interface WelcomeMessage {
  type: 'welcome'
  sandboxId: string
  heartbeatMs: number
  /** Core takes terminal output as binary frames (see encodeTerminalData). Older cores leave it out. */
  binaryTerminal?: boolean
  /** Core takes preview HTTP response chunks and WebSocket frames as binary frames (see encodeHttpData / encodeWsMessage). */
  binaryPreview?: boolean
  /** Core starts the desktop when an agent asks (`desktop.start`). Older cores leave it out. */
  desktopStart?: boolean
  /** Core gives an agent links to its sandbox's ports (`preview.link`). Older cores leave it out. */
  previewLinks?: boolean
}

export interface PongMessage {
  type: 'pong'
  at: number
}

export interface RequestMessage {
  type: 'request'
  id: string
  method: string
  params?: unknown
}

export interface NotifyMessage {
  type: 'notify'
  method: string
  params?: unknown
}

export type CoreMessage = WelcomeMessage | PongMessage | RequestMessage | NotifyMessage

// Parsing: both sides treat the other's frames as untrusted.

type Fields = Record<string, unknown>

const parseObject = (raw: string): Fields | null => {
  try {
    const value: unknown = JSON.parse(raw)
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Fields) : null
  } catch {
    return null
  }
}

const isString = (value: unknown, max = 256): value is string => typeof value === 'string' && value.length > 0 && value.length <= max
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

const parseError = (value: unknown): DaemonError | null => {
  if (typeof value !== 'object' || value === null) return null
  const { code, message } = value as Fields
  return isString(code, 64) && typeof message === 'string' ? { code, message: message.slice(0, 4000) } : null
}

/** A frame from the daemon, or null if it isn't a valid message. */
export const parseDaemonMessage = (raw: string): DaemonMessage | null => {
  const message = parseObject(raw)
  if (!message) return null
  switch (message.type) {
    case 'hello':
      return isString(message.token, 512) && isNumber(message.protocol) && isString(message.version, 64)
        ? {
            type: 'hello',
            token: message.token,
            protocol: message.protocol,
            version: message.version,
            ...(isNumber(message.terminalPort) && { terminalPort: message.terminalPort }),
            ...(message.binaryPreview === true && { binaryPreview: true }),
          }
        : null
    case 'ping':
      return isNumber(message.at) ? { type: 'ping', at: message.at } : null
    case 'response': {
      if (!isString(message.id, 64)) return null
      if (message.ok === true) return { type: 'response', id: message.id, ok: true, result: message.result }
      const error = message.ok === false ? parseError(message.error) : null
      return error ? { type: 'response', id: message.id, ok: false, error } : null
    }
    case 'event':
      return isString(message.event, 64) ? { type: 'event', event: message.event, data: message.data } : null
    default:
      return null
  }
}

/** A frame from core, or null if it isn't a valid message. */
export const parseCoreMessage = (raw: string): CoreMessage | null => {
  const message = parseObject(raw)
  if (!message) return null
  switch (message.type) {
    case 'welcome':
      return isString(message.sandboxId, 64) && isNumber(message.heartbeatMs) && message.heartbeatMs >= 1000
        ? {
            type: 'welcome',
            sandboxId: message.sandboxId,
            heartbeatMs: message.heartbeatMs,
            binaryTerminal: message.binaryTerminal === true,
            binaryPreview: message.binaryPreview === true,
            desktopStart: message.desktopStart === true,
            previewLinks: message.previewLinks === true,
          }
        : null
    case 'pong':
      return isNumber(message.at) ? { type: 'pong', at: message.at } : null
    case 'request':
      return isString(message.id, 64) && isString(message.method, 64)
        ? { type: 'request', id: message.id, method: message.method, params: message.params }
        : null
    case 'notify':
      return isString(message.method, 64) ? { type: 'notify', method: message.method, params: message.params } : null
    default:
      return null
  }
}

/** A WebSocket close frame has 125 bytes, two of them for the status code. */
export const previewClose = (code: unknown, reason: unknown, fallback: 1000 | 1011) => {
  const valid =
    typeof code === 'number' &&
    Number.isInteger(code) &&
    ((code >= 1000 && code <= 1014 && ![1004, 1005, 1006].includes(code)) || (code >= 3000 && code < 5000))
  const text = typeof reason === 'string' ? reason : ''
  // encodeInto stops before splitting a UTF-8 character.
  const { read } = new TextEncoder().encodeInto(text, new Uint8Array(123))
  return { code: valid ? code : fallback, reason: text.slice(0, read) }
}

// Busiest streams (terminal output, preview HTTP bodies, and preview/desktop
// WebSocket frames) as raw binary frames: no base64, no JSON.

/** A binary frame's first byte: what it carries. */
const TERMINAL_DATA_FRAME = 1
const HTTP_DATA_FRAME = 2
const WS_MESSAGE_FRAME = 3

const MAX_FRAME_ID = 64
export const isDaemonFrameId = (id: string) => id.length <= MAX_FRAME_ID && /^[\x20-\x7e]+$/.test(id)

/** Reserve the header and ID, or the JSON envelope and base64 expansion on older links. */
export const maxPreviewMessageBytes = (binaryPreview: boolean) =>
  binaryPreview ? MAX_MESSAGE_BYTES - 3 - MAX_FRAME_ID : Math.floor((MAX_MESSAGE_BYTES - 256) / 4) * 3

const encodeIdFrame = (kind: number, id: string, data: Uint8Array, binary = false): Uint8Array<ArrayBuffer> => {
  if (!isDaemonFrameId(id)) throw new RangeError('Invalid daemon frame ID')
  const offset = kind === WS_MESSAGE_FRAME ? 3 : 2
  const size = offset + id.length + data.length
  if (size > MAX_MESSAGE_BYTES) throw new RangeError('Daemon frame is too large')
  const frame = new Uint8Array(size)
  frame[0] = kind
  if (kind === WS_MESSAGE_FRAME) frame[1] = binary ? 1 : 0
  frame[offset - 1] = id.length
  for (let index = 0; index < id.length; index++) frame[offset + index] = id.charCodeAt(index)
  frame.set(data, offset + id.length)
  return frame
}

/** Terminal output: kind, ASCII ID length, ID and bytes. */
export const encodeTerminalData = (id: string, data: Uint8Array) => encodeIdFrame(TERMINAL_DATA_FRAME, id, data)

/** Preview HTTP body chunk, with the same layout as terminal output. */
export const encodeHttpData = (id: string, data: Uint8Array) => encodeIdFrame(HTTP_DATA_FRAME, id, data)

/** Preview or desktop socket message, with a binary flag immediately after the kind. */
export const encodeWsMessage = (id: string, data: Uint8Array, binary: boolean) => encodeIdFrame(WS_MESSAGE_FRAME, id, data, binary)

export type DecodedDaemonFrame =
  | { kind: 'terminal.data'; id: string; data: Uint8Array }
  | { kind: 'http.data'; id: string; data: Uint8Array }
  | { kind: 'ws.message'; id: string; data: Uint8Array; binary: boolean }

/** Decodes any binary frame sent over the daemon WebSocket, or null if unrecognized. */
export const decodeDaemonFrame = (frame: Uint8Array): DecodedDaemonFrame | null => {
  const kind = frame[0]
  if (kind !== TERMINAL_DATA_FRAME && kind !== HTTP_DATA_FRAME && kind !== WS_MESSAGE_FRAME) return null
  const offset = kind === WS_MESSAGE_FRAME ? 3 : 2
  if (frame.length < offset || frame.length > MAX_MESSAGE_BYTES || (kind === WS_MESSAGE_FRAME && frame[1]! > 1)) return null
  const length = frame[offset - 1]!
  if (!length || length > MAX_FRAME_ID || frame.length < offset + length) return null
  let id = ''
  for (let index = 0; index < length; index++) id += String.fromCharCode(frame[offset + index]!)
  if (!isDaemonFrameId(id)) return null
  const data = frame.subarray(offset + length)
  if (kind === WS_MESSAGE_FRAME) return { kind: 'ws.message', id, data, binary: frame[1] === 1 }
  return { kind: kind === HTTP_DATA_FRAME ? 'http.data' : 'terminal.data', id, data }
}

/** A terminal binary frame from the daemon, or null if it isn't one. */
export const decodeTerminalData = (frame: Uint8Array): { id: string; data: Uint8Array } | null => {
  const decoded = decodeDaemonFrame(frame)
  return decoded?.kind === 'terminal.data' ? { id: decoded.id, data: decoded.data } : null
}

/*
 * Terminals straight from the daemon. Core's path (browser ⇄ core ⇄ daemon)
 * crosses the world twice for a sandbox far from core; where the provider
 * gives a public URL for a port, the browser also connects to the daemon
 * itself, on DAEMON_TERMINAL_PORT, and the shell's bytes go that way. Core
 * still opens the shell and carries everything else (resize, exit, close).
 *
 * Core offers it ({ type: 'direct', url, ticket } on its terminal socket);
 * the browser connects to `url` and sends { type: 'auth', ticket }, a ticket
 * core signed with the sandbox's daemon token (only core and that daemon know
 * it) naming the shell. The daemon answers { type: 'ready' }, and tells core
 * (`terminal.direct`) after all the output core has had: core sends the
 * browser { type: 'switched' } after all of it too, so the browser draws
 * core's stream up to there, then the daemon's. Keystrokes typed meanwhile wait.
 *
 * Browser → daemon: { type: 'auth', ticket, flow? }, { type: 'input', data }, { type: 'ack', bytes }
 * Daemon → browser: binary output, { type: 'ready' }, { type: 'reset' } (a flood skipped ahead:
 * what follows is the shell's recent output). It closes when the shell ends.
 * If it drops, the browser tells core { type: 'direct-off' } and core takes over again.
 */
export const DAEMON_TERMINAL_PORT = 47680
/** The path the daemon serves terminals at. */
export const DAEMON_TERMINAL_PATH = '/terminal'
/**
 * Where the daemon serves the desktop's stream straight to the browser, on the
 * same port: `/desktop/<token>`, a WebSocket whose bytes are the desktop
 * server's own. Core asks for the token (`desktop.link`); the viewer page and
 * everything else still come through core, as does the stream where the
 * provider has no URL for the port or the browser can't reach it.
 */
export const DAEMON_DESKTOP_PATH = '/desktop'
/**
 * On that port too: a WebSocket that says back what it's sent, to time the way
 * to the sandbox. The browser opens it straight, and through core
 * (`<desktop link>/echo`), and shows the desktop by the quicker of the two.
 * Older daemons don't have it.
 */
export const DAEMON_ECHO_PATH = `${DAEMON_DESKTOP_PATH}/echo`

/** What a person does, among the messages the desktop's viewer sends: keys (4, 255), the mouse (5, 188) and the clipboard (6). */
const DESKTOP_INPUT = [4, 5, 6, 188, 255]
/** How often use of a desktop is passed on, at most. */
export const DESKTOP_ACTIVE_EVERY_MS = 10_000
/**
 * Whether a message from the desktop's viewer is someone using it. The rest
 * comes with nobody there: the viewer asks for the picture, and says it's
 * still open every few seconds.
 */
export const isDesktopInput = (message: Uint8Array) => DESKTOP_INPUT.includes(message[0]!)
