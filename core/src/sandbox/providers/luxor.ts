import {
  CommandTimeoutError,
  InvalidArgumentError,
  InvalidAuthTokenError,
  InvalidResourceConfigError,
  InvalidStateError,
  LuxorSandbox,
  MissingAuthTokenError,
  PauseFailedError,
  PermissionDeniedError,
  QuotaExceededError,
  RateLimitedError,
  ResumeWaitTimeoutError,
  SessionNotFoundError,
  SessionTerminatedError,
  SnapshotNotFoundError,
  UnauthorizedError,
  UnavailableError,
  CapacityUnavailableError,
  WaitReadyFailedError,
  stderrText,
  stdoutText,
  type Session,
  type SessionState,
} from '@luxorai/sandbox'
import { ProviderError, sizeOptions, type Credentials, type SandboxProvider, type SandboxState } from '../types.js'
import { truncateOutput, withProviderErrors } from '../util.js'

/*
 * Luxor (formerly Tenki): Ubuntu 24.04 microVMs with passwordless sudo,
 * billed per second. What to know (from Luxor's docs):
 * - Sizes are free-form (1-16 vCPU / 64 GB on Starter, 32 / 128 on Growth), so
 *   every Lunal size fits; the account's own cap shows up as a create error.
 * - A sandbox has a fixed lifetime (30 minutes unless told, 24 hours at most
 *   at create; `extend` adds up to 24 hours per call). It never pauses for
 *   inactivity: at its deadline one that was used is paused, one that wasn't is
 *   terminated. Lunal pauses idle ones itself and extends live ones.
 * - Pausing keeps disk and memory but closes connections. /tmp is cleared by a
 *   snapshot; Luxor's docs disagree on whether a pause clears it too.
 * - A paused one is deleted once the workspace's pause retention is over (7 days
 *   unless Luxor changed it; asking for more is a create error). Each pause
 *   starts it over, so Lunal renews it (`pausedFor`).
 * - A workspace that never bought credits gets a restricted network, and the
 *   daemon can't reach Lunal from it: create is refused (see below).
 * - A container image (`template`) needs linux/amd64 and /bin/sh; the first
 *   create for an image and size is prepared (up to an hour) before it starts.
 */

const ID = 'luxor'
const DAY_MS = 24 * 60 * 60 * 1000

/**
 * Runs the command through bash as a login shell on Luxor's own image (its
 * Node and tools are put on PATH by the login profile). A container image
 * (marked by /etc/luxor/image-runtime.json) often has no bash, and a login
 * shell would reset its PATH, so it gets plain `sh -c`.
 */
const RUNNER = 'if [ ! -e /etc/luxor/image-runtime.json ] && command -v bash >/dev/null 2>&1; then exec bash -lc "$1"; fi; exec sh -c "$1"'

const isGone = (error: unknown) => error instanceof SessionNotFoundError || error instanceof SessionTerminatedError

const classify = (error: unknown) => {
  if (
    error instanceof UnauthorizedError ||
    error instanceof InvalidAuthTokenError ||
    error instanceof MissingAuthTokenError ||
    error instanceof PermissionDeniedError
  )
    return 'auth'
  if (isGone(error) || error instanceof SnapshotNotFoundError) return 'not_found'
  if (error instanceof RateLimitedError) return 'rate_limited'
  if (error instanceof QuotaExceededError) return 'quota_exceeded'
  if (error instanceof CommandTimeoutError || error instanceof ResumeWaitTimeoutError) return 'timeout'
  if (error instanceof InvalidArgumentError || error instanceof InvalidResourceConfigError) return 'invalid_request'
  if (error instanceof UnavailableError || error instanceof CapacityUnavailableError) return 'unavailable'
  return undefined
}

/** Runs `fn` with a client for this key, closed afterwards. */
const call = <T>(credentials: Credentials, fn: (client: InstanceType<typeof LuxorSandbox>) => Promise<T>) =>
  withProviderErrors(ID, classify, async () => {
    const client = new LuxorSandbox({ apiKey: credentials.apiKey })
    try {
      return await fn(client)
    } finally {
      client.close()
    }
  })

/** A failed wait can still leave a sandbox in the account, without an ID in Lunal. */
const handleCreateFailure = async (error: unknown): Promise<never> => {
  if (error instanceof WaitReadyFailedError) {
    await error.session.closeIfOpen().catch(() => {})
    throw new ProviderError('timeout', 'Luxor took too long to start the sandbox.', ID, error)
  }
  if (error instanceof QuotaExceededError && /\bconcurren(?:t|cy)\b|\bmax_concurrent_\w+/i.test(error.message)) {
    // Shared size detection reads the original error text if we pass it as a cause.
    throw new ProviderError(
      'quota_exceeded',
      'Your Luxor workspace has reached its concurrency limit. Try again when another sandbox stops.',
      ID,
    )
  }
  throw error
}

const toState = (state: SessionState): SandboxState => {
  switch (state) {
    case 'RUNNING':
      return 'RUNNING'
    case 'PAUSING':
    case 'PAUSED':
    case 'RESUMING':
    case 'USER_SHUTDOWN':
      return 'STOPPED'
    case 'TERMINATING':
    case 'TERMINATED':
      return 'TERMINATED'
    default:
      return 'STARTING'
  }
}

/** The sandbox's session. Luxor still knows one that has ended, but refuses anything done with it: that's as good as not found. */
const findSession = async (client: InstanceType<typeof LuxorSandbox>, externalId: string) => {
  const session = await client.get(externalId)
  if (toState(session.state) === 'TERMINATED') throw new SessionTerminatedError(`Session ${externalId} has ended.`)
  return session
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** One shut down from inside can't be resumed until Luxor has saved its disk, which takes most of a minute. */
const SHUTDOWN_SAVE_MS = 90_000
const SHUTDOWN_RETRY_MS = 2_000

const resume = async (session: Session) => {
  const deadline = Date.now() + SHUTDOWN_SAVE_MS
  for (;;) {
    try {
      return await session.resume()
    } catch (error) {
      // The SDK's wait ended, but the original resume can still complete.
      if (error instanceof ResumeWaitTimeoutError) return session.waitResumed()
      if (!(error instanceof InvalidStateError && /pause snapshot/i.test(error.message))) throw error
      if (Date.now() >= deadline) {
        throw new ProviderError(
          'unavailable',
          'Luxor is still saving this sandbox after it was shut down. Try again in a minute.',
          ID,
          error,
        )
      }
      await sleep(SHUTDOWN_RETRY_MS)
    }
  }
}

/** Brings a stopped sandbox back up, once whatever it's in the middle of is over. */
const wake = async (session: Session) => {
  // Luxor refuses to resume one that's still pausing. A pause that fails leaves it running.
  if (session.state === 'PAUSING') {
    await session.waitPaused().catch((error: unknown) => {
      if (!(error instanceof PauseFailedError)) throw error
    })
  }
  if (session.state === 'PAUSED' || session.state === 'USER_SHUTDOWN') {
    await resume(session)
    await session.refresh()
  } else if (session.state === 'RESUMING') {
    await session.waitResumed()
  }
}

/** Lunal's tags: lowercased, at most 32 characters each, at most 20. */
const tagsOf = (labels: Record<string, string>) =>
  Object.entries(labels)
    .map(([key, value]) =>
      `${key}-${value}`
        .toLowerCase()
        .replace(/[^a-z0-9_.-]/g, '-')
        .slice(0, 32),
    )
    .slice(0, 20)

export const luxorProvider: SandboxProvider = {
  info: {
    id: ID,
    name: 'Luxor',
    description: 'Ubuntu microVMs with sudo, billed per second, that pause with their memory and resume.',
    website: 'https://luxor.ai',
    keysUrl: 'https://app.luxor.ai',
    fields: [{ key: 'apiKey', label: 'API key', secret: true, required: true, placeholder: 'lx_...' }],
    primaryField: 'apiKey',
    templateLabel: 'Container image',
    defaultTemplate: '',
    capabilities: { portsAtCreate: false, pauseWhenIdle: false, snapshots: true },
    // 1–16 vCPU and up to 64 GB: every size fits exactly.
    sizes: sizeOptions(),
  },

  verify: (credentials) =>
    call(credentials, async (client) => {
      await client.list()
    }),

  create: (credentials, input) =>
    call(credentials, async (client) => {
      const size = sizeOptions().find((option) => option.id === (input.size ?? 'xsmall'))!
      const session = await client
        .create({
          name: `lunal-${input.sandboxId.toLowerCase()}`,
          cpuCores: size.cpus,
          memoryMb: size.memoryGB * 1024,
          // A snapshot brings its own disk; an image has to fit, and coding agents clone and install.
          ...(input.snapshot ? {} : { diskSizeGb: 20 }),
          env: input.env,
          metadata: input.labels,
          tags: tagsOf(input.labels),
          maxDurationMs: Math.min(input.timeoutMs, DAY_MS),
          ...(input.snapshot ? { snapshotId: input.snapshot } : input.template ? { containerImage: input.template } : {}),
        })
        .catch(handleCreateFailure)
      // Workspaces without bought credits only reach an allowlist; the daemon can't dial Lunal from there.
      if (session.networkMode === 'RESTRICTED') {
        await session.closeIfOpen().catch(() => {})
        throw new ProviderError(
          'network_limited',
          'Luxor limits the internet of sandboxes in a workspace that has never bought credits, so Lunal can’t connect to them. Buy credits in Luxor’s Billing tab, then start a new sandbox.',
          ID,
        )
      }
      return { externalId: session.id, state: toState(session.state) }
    }),

  getState: (credentials, externalId) =>
    call(credentials, async (client) => {
      try {
        return toState((await client.get(externalId)).state)
      } catch (error) {
        if (isGone(error)) return 'TERMINATED'
        throw error
      }
    }),

  exec: (credentials, externalId, input) =>
    call(credentials, async (client) => {
      const session = await client.get(externalId)
      const result = await session.exec('sh', {
        args: ['-c', RUNNER, 'lunal', input.command],
        cwd: input.cwd,
        env: input.env,
        timeoutMs: input.timeoutMs,
      })
      if (result.status === 'TIMED_OUT') throw Object.assign(new Error('The command ran out of time.'), { name: 'TimeoutError' })
      return { exitCode: result.exitCode, stdout: truncateOutput(stdoutText(result)), stderr: truncateOutput(stderrText(result)) }
    }),

  // Resumes a paused sandbox, and extends its deadline to `timeoutMs` from now if it's sooner (a day at most per call).
  keepAwake: (credentials, externalId, timeoutMs) =>
    call(credentials, async (client) => {
      const session = await findSession(client, externalId)
      let resumed = false
      // Again when a pause from elsewhere lands meanwhile: Luxor extends a paused one too, so only its state tells.
      for (let tries = 0; tries < 3; tries++) {
        if (toState(session.state) === 'STOPPED') {
          resumed = true
          await wake(session)
        }
        const missing = Date.now() + timeoutMs - session.timeoutAt.getTime()
        if (missing > 0) await session.extend(Math.min(missing, DAY_MS))
        if (toState(session.state) !== 'STOPPED') return resumed
      }
      throw new ProviderError('unavailable', 'This sandbox is paused again each time Lunal wakes it. Try again.', ID)
    }),

  pause: (credentials, externalId) =>
    call(credentials, async (client) => {
      const session = await findSession(client, externalId)
      if (session.state === 'PAUSED' || session.state === 'USER_SHUTDOWN') return
      if (session.state === 'PAUSING') await session.waitPaused()
      else await session.pause()
    }),

  // Also set for one its own user shut down, which Luxor keeps like a paused one.
  pausedFor: (credentials, externalId) =>
    call(credentials, async (client) => {
      const { pausedAt, pauseExpiresAt } = await client.get(externalId)
      return pausedAt && pauseExpiresAt ? { from: pausedAt, until: pauseExpiresAt } : null
    }),

  snapshot: (credentials, externalId, name) => call(credentials, async (client) => (await client.createSnapshot(externalId, { name })).id),

  deleteSnapshot: (credentials, snapshotId) =>
    call(credentials, async (client) => {
      try {
        await client.deleteSnapshot(snapshotId)
      } catch (error) {
        if (!(error instanceof SnapshotNotFoundError)) throw error
      }
    }),

  destroy: (credentials, externalId) =>
    call(credentials, async (client) => {
      try {
        await (await client.get(externalId)).closeIfOpen()
      } catch (error) {
        if (!isGone(error)) throw error
      }
    }),
}
