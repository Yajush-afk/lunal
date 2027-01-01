import { randomUUID } from 'node:crypto'
import {
  ProviderError,
  sizeOptions,
  type Credentials,
  type ExecInput,
  type ExecResult,
  type MachineSize,
  type ProviderErrorKind,
  type SandboxProvider,
  type SandboxState,
} from '../types.js'
import { classifyHttp, ProviderHttpError, restClient, waitFor } from '../rest.js'
import { truncateOutput, withProviderErrors } from '../util.js'

/*
 * Cubicle: KVM virtual machines ("Boxes", Debian with Docker inside) in
 * Europe that pause with their memory. Its HTTP API directly. Its idle timer
 * doesn't see what goes through the daemon, so keepAwake restarts it. A Box
 * takes no variables of its own: they're in a file each command reads. The
 * daemon is installed at start.
 */

const ID = 'cubicle'
const API = 'https://api.cubicle.sh/v1'
const IMAGE = 'debian-desktop'
const READY_TIMEOUT_MS = 5 * 60_000
/** Cross-host snapshot clones download their disk before they can start. */
const CLONE_TIMEOUT_MS = 15 * 60_000
/** How long a start is tried again while Cubicle has no room for it. */
const CAPACITY_TIMEOUT_MS = 60_000
/** How long a call waits for another one on the same Box to end. */
const BUSY_TIMEOUT_MS = 2 * 60_000
const SNAPSHOT_TIMEOUT_MS = 10 * 60_000
/** With `wait`, Cubicle answers once it's done, or after this long. */
const WAIT_MS = 60_000
/** The shortest idle time it takes. */
const MIN_IDLE_S = 60
/** The longest command it waits for in one request. */
const MAX_WAIT_EXEC_S = 60
/** The sandbox's variables, as exports. */
const ENV_FILE = '$HOME/.lunal/env'
/** A request holds 64 KiB, and a character takes up to 6 bytes of it. */
const ENV_CHUNK = /[\s\S]{1,10000}/gu

type BoxSize = 'small' | 'default' | 'large' | 'xlarge'

const MACHINES: Record<BoxSize, { cpus: number; memoryGB: number }> = {
  small: { cpus: 2, memoryGB: 4 },
  default: { cpus: 4, memoryGB: 8 },
  large: { cpus: 8, memoryGB: 16 },
  xlarge: { cpus: 16, memoryGB: 32 },
}

/** Cubicle's sizes have 2 GB per CPU: each of Lunal's gets the one with its memory. */
const SIZES: Record<MachineSize, BoxSize | undefined> = {
  xsmall: 'small',
  small: 'default',
  medium: 'large',
  large: 'xlarge',
  xlarge: undefined,
}

interface Box {
  id: string
  state: 'creating' | 'starting' | 'running' | 'pausing' | 'paused' | 'restoring' | 'deleting' | 'failed' | 'unknown'
  failure: string | null
  memorySaved: boolean
}

interface Command {
  id: string
  state: 'pending' | 'running' | 'complete' | 'timeout' | 'cancelled' | 'failed'
  exitCode: number | null
  failure: string | null
  /** Only from a request that waited; null when it's too long or not text. */
  stdout?: string | null
  stderr?: string | null
}

interface Snapshot {
  id: string
  state: 'pending' | 'complete' | 'failed'
  failure: string | null
}

interface Preview {
  port: number
  url: string
  public: boolean
}

interface Me {
  orgs: { id: string; quotas?: { allowedBoxSizes?: BoxSize[] } }[]
  apiKey?: { orgId: string; scope: string }
}

/** Codes Cubicle answers with 403 that are about the plan or the account, not the key. */
const PLAN_CODES = new Set(['plan_required', 'quota_exceeded', 'box_create_disabled', 'org_suspended'])

/** By Cubicle's error code first: many of its 403s aren't a bad key. */
const classify = (error: unknown): ProviderErrorKind | undefined => {
  const code = (error as { code?: string })?.code
  if (code && PLAN_CODES.has(code)) return 'quota_exceeded'
  // Too many bad requests from this server's address.
  if (code === 'blocked') return 'rate_limited'
  // Something else is going on with the Box: a later try works.
  if (code === 'conflict') return 'unavailable'
  return classifyHttp(error)
}

const call = <T>(fn: () => Promise<T>) => withProviderErrors(ID, classify, fn)

const auth = (credentials: Credentials) => ({ Authorization: `Bearer ${credentials.apiKey}` })

const api = (credentials: Credentials) => restClient(API, auth(credentials))

/** For calls that make something: sent again, they don't make a second one. */
const once = (credentials: Credentials) => restClient(API, { ...auth(credentials), 'Idempotency-Key': `lunal-${randomUUID()}` })

const boxPath = (id: string) => `/boxes/${encodeURIComponent(id)}`

const snapshotPath = (id: string) => `/snapshots/${encodeURIComponent(id)}`

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const timedOut = (message: string) => Object.assign(new Error(message), { name: 'TimeoutError' })

const isGone = (error: unknown) => error instanceof ProviderHttpError && error.status === 404

/** A snapshot, a recovery or another change is going on with the Box. */
const isBusy = (error: unknown) => error instanceof ProviderHttpError && error.status === 409

/** No server has room for the Box right now. */
const isFull = (error: unknown) => error instanceof ProviderHttpError && (error.code === 'capacity' || error.code === 'overloaded')

/** A failed Box keeps its disk and starts again, so it's only stopped: Lunal would give up on one in error. */
const toState = (state: Box['state']): SandboxState => {
  switch (state) {
    case 'running':
    // Cubicle can't tell right now: the next use finds out.
    case 'unknown':
      return 'RUNNING'
    case 'pausing':
    case 'paused':
    case 'failed':
      return 'STOPPED'
    case 'deleting':
      return 'TERMINATED'
    default:
      return 'STARTING'
  }
}

const getBox = (credentials: Credentials, id: string) => api(credentials)<Box>('GET', boxPath(id))

/** Tries again while Cubicle is busy with the Box, or has no room for it. */
const whenFree = async <T>(fn: () => Promise<T>): Promise<T> => {
  const began = Date.now()
  for (;;) {
    try {
      return await fn()
    } catch (error) {
      const patience = isBusy(error) ? BUSY_TIMEOUT_MS : isFull(error) ? CAPACITY_TIMEOUT_MS : 0
      if (Date.now() - began >= patience) throw error
      await sleep(isFull(error) ? 5_000 : 1_000)
    }
  }
}

const pauseBox = (credentials: Credentials, id: string, includeMemory: boolean) =>
  whenFree(() =>
    api(credentials)<Box>('POST', `${boxPath(id)}/pause`, { body: { includeMemory, wait: true }, timeoutMs: WAIT_MS + 15_000 }),
  )

/**
 * Brings a Box up, whatever it's doing. When its saved memory can't be
 * resumed, it starts from its disk: the files are all there, and Lunal starts
 * the daemon again.
 */
const ensureRunning = async (credentials: Credentials, id: string) => {
  const deadline = Date.now() + READY_TIMEOUT_MS
  let starts = 0
  while (Date.now() < deadline) {
    const box = await getBox(credentials, id)
    if (box.state === 'running') return
    if (box.state === 'deleting') throw new ProviderHttpError(404, 'This Box was deleted.', 'not_found')
    if (box.state === 'paused' || box.state === 'failed') {
      if (starts >= 2) throw new Error(box.failure || "Cubicle couldn't start the Box.")
      if (starts === 1 && box.memorySaved) await pauseBox(credentials, id, false)
      starts++
      const started = await whenFree(() =>
        api(credentials)<Box>('POST', `${boxPath(id)}/start`, { body: { wait: true }, timeoutMs: WAIT_MS + 15_000 }),
      )
      if (started.state === 'running') return
      continue
    }
    await sleep(500)
  }
  throw timedOut('The Box took too long to start.')
}

/** What a command wrote, as text whatever it looks like (restClient would read "1" as a number). */
const readOutput = async (credentials: Credentials, command: string, stream: 'stdout' | 'stderr', follow: boolean, timeoutMs: number) => {
  const response = await fetch(`${API}${command}/${stream}?follow=${follow}`, {
    headers: auth(credentials),
    signal: AbortSignal.timeout(timeoutMs),
  })
  const text = await response.text()
  if (!response.ok) throw new ProviderHttpError(response.status, text.trim().slice(0, 300) || `HTTP ${response.status}`)
  return text
}

const isDone = (command: Command) => command.state !== 'pending' && command.state !== 'running'

const run = async (credentials: Credentials, id: string, input: ExecInput & { stdin?: string }): Promise<ExecResult> => {
  const timeoutSeconds = Math.max(1, Math.ceil(input.timeoutMs / 1000))
  const wait = timeoutSeconds <= MAX_WAIT_EXEC_S
  const script = `[ -f "${ENV_FILE}" ] && . "${ENV_FILE}"\n${input.command}`
  const post = once(credentials)
  const send = () =>
    post<Command>('POST', `${boxPath(id)}/commands`, {
      body: {
        // Command history retains argv. Normal callers may embed credentials in
        // their scripts, so send those on stdin, which Cubicle scrubs instead.
        // Internal env-file writes already use stdin for their private contents.
        argv: ['bash', '-c', input.stdin === undefined ? 'eval "$(cat)"' : script],
        cwd: input.cwd,
        env: input.env,
        stdin: input.stdin ?? script,
        timeoutSeconds,
        wake: true,
        ...(wait && { wait: true }),
      },
      // It may be woken first.
      timeoutMs: WAIT_MS + (wait ? input.timeoutMs + 30_000 : 0) + 15_000,
    })
  let command: Command
  try {
    command = await send()
  } catch (error) {
    // Pausing as it came, recovering, or no room to wake it.
    if (!isBusy(error) && !isFull(error)) throw error
    await ensureRunning(credentials, id)
    command = await whenFree(send)
  }

  const path = `${boxPath(id)}/commands/${encodeURIComponent(command.id)}`
  if (!isDone(command)) {
    // Its output ends when it does. Should that drop, asking now and then finds out too.
    await readOutput(credentials, path, 'stdout', true, input.timeoutMs + 15_000).catch(() => {})
    await waitFor(
      async () => {
        command = await api(credentials)<Command>('GET', path)
        return isDone(command)
      },
      input.timeoutMs + 30_000,
      250,
    )
  }
  if (command.state === 'timeout') throw timedOut('The command ran out of time.')
  if (command.state !== 'complete') throw new Error(command.failure || `The command was ${command.state}.`)
  const [stdout, stderr] = await Promise.all(
    (['stdout', 'stderr'] as const).map(async (stream) => command[stream] ?? (await readOutput(credentials, path, stream, false, 60_000))),
  )
  return { exitCode: command.exitCode ?? -1, stdout: truncateOutput(stdout!), stderr: truncateOutput(stderr!) }
}

/** A single-quoted shell word. */
const shellQuote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`

/** Saves the sandbox's variables where each command finds them, going in on stdin: Cubicle keeps commands for a week, not that. */
const writeEnv = async (credentials: Credentials, id: string, env: Record<string, string>) => {
  const lines = Object.entries(env)
    .filter(([name]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name))
    .map(([name, value]) => {
      const line = `export ${name}=${shellQuote(value)}\n`
      // The daemon's own come with the command that starts it, and win.
      return /^(LUNAL_.*|RESTART|IS_SANDBOX)$/.test(name) ? `[ -n "\${${name}+x}" ] || ${line}` : line
    })
    .join('')
  for (const [i, stdin] of (lines.match(ENV_CHUNK) ?? []).entries()) {
    const command = `umask 077; mkdir -p "$HOME/.lunal" && cat ${i ? '>>' : '>'} "${ENV_FILE}.new"`
    const result = await run(credentials, id, { command, stdin, timeoutMs: 30_000 })
    if (result.exitCode !== 0) throw new Error(`Couldn't set the sandbox's variables: ${result.stderr.trim().slice(-300)}`)
  }
  // Whole or not at all: a half-written one would break every command.
  const command = lines ? `mv -f "${ENV_FILE}.new" "${ENV_FILE}"` : `rm -f "${ENV_FILE}"`
  const result = await run(credentials, id, { command, timeoutMs: 30_000 })
  if (result.exitCode !== 0) throw new Error(`Couldn't set the sandbox's variables: ${result.stderr.trim().slice(-300)}`)
}

const removeBox = async (credentials: Credentials, id: string) => {
  try {
    await whenFree(() => api(credentials)('DELETE', boxPath(id)))
  } catch (error) {
    if (!isGone(error)) throw error
  }
}

const removeSnapshot = async (credentials: Credentials, id: string) => {
  try {
    await whenFree(() => api(credentials)('DELETE', snapshotPath(id)))
  } catch (error) {
    if (!isGone(error)) throw error
  }
}

const getMe = (credentials: Credentials) => api(credentials)<Me>('GET', '/me', { timeoutMs: 10_000 })

export const cubicleProvider: SandboxProvider = {
  info: {
    id: ID,
    name: 'Cubicle',
    description: 'KVM virtual machines in Europe with Docker inside that pause with their memory when idle and resume on use.',
    website: 'https://cubicle.sh',
    keysUrl: 'https://app.cubicle.sh',
    fields: [
      {
        key: 'apiKey',
        label: 'API key',
        secret: true,
        required: true,
        placeholder: 'cbk_…',
        help: 'With write access. Cubicle needs a payment method before it starts sandboxes, and has no spending cap.',
      },
    ],
    primaryField: 'apiKey',
    templateLabel: 'Base image',
    defaultTemplate: IMAGE,
    capabilities: { portsAtCreate: false, pauseWhenIdle: true, snapshots: true },
    sizes: sizeOptions((id) => (SIZES[id] ? MACHINES[SIZES[id]] : 'Not on Cubicle')),
  },

  verify: (credentials) =>
    call(async () => {
      const { apiKey } = await getMe(credentials)
      if (apiKey?.scope === 'read') {
        throw new ProviderError('auth', "This key can only read, so it can't start sandboxes. Make one with write access.", ID)
      }
    }),

  // Pay as you go has the two small sizes, Pro one more.
  sizeLimits: async (credentials) => {
    const unknown = { maxCpus: null, maxMemoryGB: null }
    try {
      const { orgs, apiKey } = await getMe(credentials)
      const org = orgs.find(({ id }) => id === apiKey?.orgId) ?? orgs[0]
      const allowed = (org?.quotas?.allowedBoxSizes ?? []).map((size) => MACHINES[size]).filter(Boolean)
      return allowed.length ? { ...unknown, allowed } : unknown
    } catch {
      return unknown
    }
  },

  create: (credentials, input) =>
    call(async () => {
      const post = once(credentials)
      let box = await whenFree(() =>
        post<Box>('POST', '/boxes', {
          body: {
            name: `lunal-${input.sandboxId.toLowerCase()}`,
            labels: input.labels,
            // A snapshot keeps the size it was saved at.
            ...(input.snapshot
              ? { snapshotId: input.snapshot, includeMemory: false }
              : { baseImage: input.template || IMAGE, size: SIZES[input.size ?? 'small'] ?? 'default' }),
            // One with a fixed lifetime pauses at its end too: nothing's billed if Lunal never comes back for it.
            pauseOnIdleSeconds: Math.max(MIN_IDLE_S, Math.ceil(input.timeoutMs / 1000)),
            wait: true,
          },
          timeoutMs: WAIT_MS + 15_000,
        }),
      )
      try {
        await waitFor(
          async () => {
            if (box.state === 'running') return true
            if (box.state === 'failed') throw new Error(box.failure || "Cubicle couldn't start the Box.")
            box = await getBox(credentials, box.id)
            return box.state === 'running'
          },
          input.snapshot ? CLONE_TIMEOUT_MS : READY_TIMEOUT_MS,
        )
        // Also without any: a snapshot may bring another sandbox's.
        if (input.snapshot || Object.keys(input.env ?? {}).length) await writeEnv(credentials, box.id, input.env ?? {})
      } catch (error) {
        // The caller never learns its id, so it would be left behind.
        await removeBox(credentials, box.id).catch(() => {})
        throw error
      }
      return { externalId: box.id, state: 'RUNNING' as const }
    }),

  getState: (credentials, externalId) =>
    call(async () => {
      try {
        return toState((await getBox(credentials, externalId)).state)
      } catch (error) {
        if (isGone(error)) return 'TERMINATED'
        throw error
      }
    }),

  // One that's paused wakes on it.
  exec: (credentials, externalId, input) => call(() => run(credentials, externalId, input)),

  // Asking for a port that's open keeps its URL.
  getBrowserUrl: (credentials, externalId, port) =>
    call(async () => {
      const path = `${boxPath(externalId)}/previews`
      const { items } = await api(credentials)<{ items: Preview[] }>('GET', path)
      const open = items.find((preview) => preview.port === port && preview.public)
      const { url } = open ?? (await api(credentials)<Preview>('POST', path, { body: { port, public: true } }))
      return { url }
    }),

  // A command wakes it and starts its idle time over, so the new time counts from now. In this order: a shorter
  // time set first could be up already.
  keepAwake: (credentials, externalId, timeoutMs) =>
    call(async () => {
      await run(credentials, externalId, { command: 'true', timeoutMs: 15_000 })
      await whenFree(() =>
        api(credentials)('PATCH', boxPath(externalId), {
          body: { pauseOnIdleSeconds: Math.max(MIN_IDLE_S, Math.ceil(timeoutMs / 1000)) },
        }),
      )
    }),

  // Saved shut down, so databases and the like are saved whole.
  snapshot: (credentials, externalId, name) =>
    call(async () => {
      await ensureRunning(credentials, externalId)
      await pauseBox(credentials, externalId, false)
      await waitFor(async () => {
        const box = await getBox(credentials, externalId)
        if (box.state === 'failed') throw new Error(box.failure || "Cubicle couldn't stop the Box.")
        // A keepAwake already on its way woke it again.
        if (box.state === 'running') await pauseBox(credentials, externalId, false)
        return box.state === 'paused'
      }, READY_TIMEOUT_MS)
      const post = once(credentials)
      let snapshot = await whenFree(() =>
        post<Snapshot>('POST', `${boxPath(externalId)}/snapshots`, {
          body: {
            // 1-63 of lowercase letters, digits, '.', '_' or '-', from a letter or digit.
            name:
              name
                .toLowerCase()
                .replace(/[^a-z0-9._-]+/g, '-')
                .replace(/^[^a-z0-9]+/, '')
                .slice(0, 63) || 'lunal',
            includeMemory: false,
            wait: true,
          },
          timeoutMs: WAIT_MS + 15_000,
        }),
      )
      try {
        await waitFor(
          async () => {
            if (snapshot.state === 'pending') snapshot = await api(credentials)<Snapshot>('GET', snapshotPath(snapshot.id))
            if (snapshot.state === 'failed') throw new Error(snapshot.failure || "Cubicle couldn't save the Box.")
            return snapshot.state === 'complete'
          },
          SNAPSHOT_TIMEOUT_MS,
          2_000,
        )
      } catch (error) {
        // The caller never learns its id, so it would be left behind.
        await removeSnapshot(credentials, snapshot.id).catch(() => {})
        throw error
      }
      return snapshot.id
    }),

  deleteSnapshot: (credentials, snapshotId) => call(() => removeSnapshot(credentials, snapshotId)),

  destroy: (credentials, externalId) => call(() => removeBox(credentials, externalId)),
}
