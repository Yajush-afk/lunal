import { randomUUID } from 'node:crypto'
import { ProviderError, sizeOptions, type Credentials, type MachineSize, type SandboxProvider, type SandboxState } from '../types.js'
import { classifyHttp, ProviderHttpError, restClient, waitFor } from '../rest.js'
import { MAX_OUTPUT_BYTES, truncateOutput, withProviderErrors } from '../util.js'

const ID = 'promigence'
const API = 'https://api.promigence.ai/v1'
// The account's hard session limit cannot be extended indefinitely. Advertising
// a fixed lifetime makes Lunal save tasks before expiry through its existing sweeper.
const LIFETIME_MS = 60 * 60_000
const READY_MS = 5 * 60_000
const ENV_PATH = '/tmp/.lunal-promigence-env'
const TIERS: Record<MachineSize, { tier: string; cpus: number; memoryGB: number }> = {
  xsmall: { tier: 'small', cpus: 2, memoryGB: 4 },
  small: { tier: 'small-6', cpus: 2, memoryGB: 6 },
  medium: { tier: 'medium', cpus: 4, memoryGB: 16 },
  large: { tier: 'large', cpus: 8, memoryGB: 32 },
  xlarge: { tier: '2xlarge', cpus: 32, memoryGB: 64 },
}

interface Sandbox {
  sandbox_id: string
  state: string
  pause_reason?: string
  egress?: { cut: boolean }
}

const ACCOUNT_CODES = new Set([
  'setup_required',
  'credit_unclaimed',
  'cap_exceeded',
  'cap_paused',
  'credits_paused',
  'concurrency_limit',
  'tier_over_plan',
  'storage_limit_reached',
  'credits_exhausted',
  'key_spend_cap_reached',
])
const NETWORK_CODES = new Set(['egress_cap_reached', 'project_cap_reached'])
const call = <T>(fn: () => Promise<T>) =>
  withProviderErrors(
    ID,
    (error) => {
      const code = (error as ProviderHttpError)?.code
      if (code && NETWORK_CODES.has(code)) return 'network_limited'
      if (code && ACCOUNT_CODES.has(code)) return 'quota_exceeded'
      if ((error as ProviderHttpError)?.status === 403 && code) return 'invalid_request'
      return classifyHttp(error)
    },
    fn,
  )
const headers = (credentials: Credentials) => ({ Authorization: `Bearer ${credentials.apiKey}` })
const api = (credentials: Credentials) => restClient(API, headers(credentials))
const once = (credentials: Credentials) => restClient(API, { ...headers(credentials), 'Idempotency-Key': `lunal-${randomUUID()}` })
const pathOf = (id: string) => `/sandboxes/${encodeURIComponent(id)}`
const gone = (error: unknown) => error instanceof ProviderHttpError && [404, 410].includes(error.status)
const stateOf = (state: string): SandboxState => {
  if (state === 'ready' || state === 'running') return 'RUNNING'
  if (state === 'paused') return 'STOPPED'
  if (state === 'ended') return 'TERMINATED'
  return 'STARTING'
}
const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`

/** File contents stay out of exec argv, which the provider records. */
const writeFile = async (credentials: Credentials, id: string, path: string, contents: string) => {
  const body = new FormData()
  body.set('path', path)
  body.set('mode', '600')
  body.set('file', new Blob([contents]), 'script')
  const response = await fetch(`${API}${pathOf(id)}/files`, {
    method: 'PUT',
    headers: { ...headers(credentials), 'Idempotency-Key': randomUUID() },
    body,
    signal: AbortSignal.timeout(60_000),
  })
  if (!response.ok) {
    const text = await response.text()
    let detail: { code?: string; message?: string } = {}
    try {
      detail = JSON.parse(text).error ?? {}
    } catch {
      /* Use the response text below. */
    }
    throw new ProviderHttpError(response.status, detail.message ?? text.slice(0, 300), detail.code)
  }
}

const ensureRunning = async (credentials: Credentials, id: string) => {
  const sandbox = await api(credentials)<Sandbox>('GET', pathOf(id))
  if (sandbox.egress?.cut)
    throw new ProviderError(
      'network_limited',
      'Promigence has disabled outbound networking for this account. Restore its network allowance before continuing.',
      ID,
    )
  if (sandbox.state === 'paused') {
    if (sandbox.pause_reason === 'spend_cap' || sandbox.pause_reason === 'credits_exhausted') {
      throw new ProviderError('quota_exceeded', 'Restore the Promigence credits or spend allowance before resuming this sandbox.', ID)
    }
    await once(credentials)('POST', `${pathOf(id)}/resume`, { body: {}, timeoutMs: READY_MS })
  }
  if (sandbox.state === 'ended') throw new ProviderHttpError(404, 'This Promigence sandbox has ended.', 'not_found')
}

const destroy = async (credentials: Credentials, id: string) => {
  try {
    await once(credentials)('DELETE', pathOf(id))
  } catch (error) {
    if (!gone(error)) throw error
  }
}

export const promigenceProvider: SandboxProvider = {
  info: {
    id: ID,
    name: 'Promigence',
    description: 'Isolated Linux sandboxes with saved environments and fixed session lifetimes.',
    website: 'https://www.promigence.ai',
    keysUrl: 'https://console.promigence.ai',
    fields: [
      {
        key: 'apiKey',
        label: 'API key',
        secret: true,
        required: true,
        help: 'Use a full-access project key. Finish account setup and claim your credits first. Task recovery across session expiry requires Lunal backups.',
      },
    ],
    primaryField: 'apiKey',
    templateLabel: 'Snapshot',
    defaultTemplate: 'promigence/base',
    capabilities: { portsAtCreate: false, pauseWhenIdle: false, snapshots: true },
    maxLifetimeMs: LIFETIME_MS,
    sizes: sizeOptions((id) => TIERS[id]),
  },
  verify: (credentials) => call(() => api(credentials)('GET', '/me').then(() => {})),
  sizeLimits: (credentials) =>
    call(async () => {
      const pricing = await api(credentials)<{ tiers: { name: string; available: boolean; vcpus: number; mem_gib: number }[] }>(
        'GET',
        '/pricing',
      )
      return {
        maxCpus: null,
        maxMemoryGB: null,
        allowed: pricing.tiers.filter((tier) => tier.available).map((tier) => ({ cpus: tier.vcpus, memoryGB: tier.mem_gib })),
      }
    }),
  create: (credentials, input) =>
    call(async () => {
      if (input.timeoutMs > LIFETIME_MS)
        throw new ProviderError('invalid_request', 'Promigence sessions in Lunal support at most one hour per sandbox.', ID)
      const run = await once(credentials)<{ run_id: string; sandboxes: Sandbox[] }>('POST', '/runs', {
        body: {
          snapshot: input.snapshot || input.template || 'promigence/base',
          count: 1,
          tier: TIERS[input.size ?? 'small'].tier,
          timeout_ms: input.timeoutMs,
          labels: input.labels,
          secrets: [],
          preemptible: false,
          capture: 'off',
          network: 'egress',
        },
        query: { wait_ms: '1000' },
        timeoutMs: READY_MS,
      }).catch((error: unknown) => {
        if (error instanceof ProviderHttpError && error.code === 'concurrency_limit') {
          throw new ProviderError(
            'quota_exceeded',
            'The Promigence account has reached its concurrency limit. Retry when another sandbox stops.',
            ID,
          )
        }
        throw error
      })
      const sandbox = run.sandboxes[0]
      try {
        if (!sandbox) throw new Error('Promigence returned no sandbox for this run.')
        await waitFor(async () => {
          const current = await api(credentials)<Sandbox>('GET', pathOf(sandbox.sandbox_id))
          if (current.state === 'ended' || current.state === 'paused')
            throw new Error('Promigence stopped the sandbox before it was ready.')
          return stateOf(current.state) === 'RUNNING'
        }, READY_MS)
        const exports = Object.entries(input.env ?? {})
          .filter(([key]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(key))
          .map(([key, value]) => `[ -n "\${${key}+x}" ] || export ${key}=${quote(value)}`)
          .join('\n')
        // Always replace it: a clone may contain the source sandbox's variables.
        await writeFile(credentials, sandbox.sandbox_id, ENV_PATH, exports)
        return { externalId: sandbox.sandbox_id, state: 'RUNNING' as const }
      } catch (error) {
        await once(credentials)('POST', `/runs/${encodeURIComponent(run.run_id)}/cancel`).catch(() => {})
        if (sandbox) await destroy(credentials, sandbox.sandbox_id).catch(() => {})
        throw error
      }
    }),
  getState: (credentials, id) =>
    call(async () => {
      try {
        return stateOf((await api(credentials)<Sandbox>('GET', pathOf(id))).state)
      } catch (error) {
        if (gone(error)) return 'TERMINATED'
        throw error
      }
    }),
  exec: (credentials, id, input) =>
    call(async () => {
      await ensureRunning(credentials, id)
      const path = `/tmp/lunal-${randomUUID()}.sh`
      await writeFile(credentials, id, path, `rm -f "$0"\n[ ! -f ${ENV_PATH} ] || . ${ENV_PATH}\n${input.command}`)
      try {
        const result = await once(credentials)<{
          exit_code: number | null
          stdout?: string
          stderr?: string
          timed_out?: boolean
          reason?: string
        }>('POST', `${pathOf(id)}/execs`, {
          body: {
            argv: ['sh', path],
            cwd: input.cwd,
            env: input.env,
            timeout_ms: input.timeoutMs,
            max_output_bytes: MAX_OUTPUT_BYTES,
            terminal: false,
            kill_on_exit: false,
            secrets: [],
          },
          timeoutMs: input.timeoutMs + 30_000,
        })
        if (result.timed_out || result.reason === 'timeout')
          throw Object.assign(new Error('The command ran out of time.'), { name: 'TimeoutError' })
        return {
          exitCode: result.exit_code ?? -1,
          stdout: truncateOutput(result.stdout ?? ''),
          stderr: truncateOutput(result.stderr ?? ''),
        }
      } finally {
        await once(credentials)('DELETE', `${pathOf(id)}/files`, { body: { path } }).catch(() => {})
      }
    }),
  snapshot: (credentials, id) =>
    call(async () => {
      await ensureRunning(credentials, id)
      const saved = await once(credentials)<{ snapshot_id: string }>('POST', `${pathOf(id)}/snapshot`, { body: {}, timeoutMs: 10 * 60_000 })
      return saved.snapshot_id
    }),
  deleteSnapshot: (credentials, id) =>
    call(async () => {
      try {
        await once(credentials)('DELETE', `/snapshots/${encodeURIComponent(id)}`)
      } catch (error) {
        if (!gone(error)) throw error
      }
    }),
  destroy: (credentials, id) => call(() => destroy(credentials, id)),
}
