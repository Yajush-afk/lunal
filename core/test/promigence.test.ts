import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { promigenceProvider } from '../src/sandbox/providers/promigence.js'

const credentials = { apiKey: 'test' }
const input = { sandboxId: 'box', timeoutMs: 3_600_000, pauseWhenIdle: true, labels: { task: 'test' } }
const ready = { sandbox_id: 'box', state: 'ready' }
type Sent = { method: string; path: string; body: unknown; key: string | null }

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const mockApi = (answers: Record<string, unknown>) => {
  const sent: Sent[] = []
  vi.stubGlobal('fetch', async (input: URL | string, init: RequestInit = {}) => {
    const url = new URL(String(input))
    const method = init.method ?? 'GET'
    const path = url.pathname.replace('/v1', '')
    const key = `${method} ${path}`
    sent.push({
      method,
      path,
      body: init.body instanceof FormData ? init.body : init.body ? JSON.parse(String(init.body)) : undefined,
      key: new Headers(init.headers).get('Idempotency-Key'),
    })
    if (!(key in answers)) throw new Error(`Unexpected request ${key}`)
    const answer = answers[key]
    return answer instanceof Response ? answer.clone() : Response.json(answer)
  })
  return sent
}
const refusal = (status: number, code: string, message = code) => Response.json({ error: { code, message } }, { status })
const settle = async <T>(promise: Promise<T>) => {
  const result = promise.catch((error: Error) => error)
  await vi.runAllTimersAsync()
  return result
}

test.each([
  [401, 'auth', 'auth'],
  [403, 'setup_required', 'quota_exceeded'],
  [403, 'tier_over_plan', 'quota_exceeded'],
  [403, 'egress_cap_reached', 'network_limited'],
  [403, 'project_cap_reached', 'network_limited'],
  [403, 'forbidden', 'invalid_request'],
  [402, 'credits_paused', 'quota_exceeded'],
])('classifies %s %s without invalidating an account-limited key', async (status, code, kind) => {
  mockApi({ 'GET /me': refusal(status as number, code as string) })
  await expect(promigenceProvider.verify(credentials)).rejects.toMatchObject({ kind })
})

test('publishes a fixed lifetime so the existing expiry saver can preserve tasks', () => {
  expect(promigenceProvider.info.maxLifetimeMs).toBe(3_600_000)
  expect(promigenceProvider.info.capabilities.pauseWhenIdle).toBe(false)
  expect(promigenceProvider.keepAwake).toBeUndefined()
})

test('creates a dedicated non-preemptible sandbox with private environment contents', async () => {
  const sent = mockApi({ 'POST /runs': { run_id: 'run', sandboxes: [ready] }, 'GET /sandboxes/box': ready, 'PUT /sandboxes/box/files': {} })
  expect(await settle(promigenceProvider.create(credentials, { ...input, env: { SECRET: "it's private", INVALID_KEY$: 'no' } }))).toEqual({
    externalId: 'box',
    state: 'RUNNING',
  })
  expect(sent[0]!.body).toMatchObject({ count: 1, timeout_ms: 3_600_000, preemptible: false, secrets: [], capture: 'off' })
  expect(sent[0]!.key).toBeTruthy()
  expect(JSON.stringify(sent[0]!.body)).not.toContain('private')
  const form = sent[2]!.body as FormData
  expect(form.get('mode')).toBe('600')
  expect(await (form.get('file') as Blob).text()).toContain("export SECRET='it'\\''s private'")
  expect(await (form.get('file') as Blob).text()).not.toContain('INVALID_KEY$')
})

test('replaces inherited environment contents when restoring a snapshot', async () => {
  const sent = mockApi({ 'POST /runs': { run_id: 'run', sandboxes: [ready] }, 'GET /sandboxes/box': ready, 'PUT /sandboxes/box/files': {} })
  await settle(promigenceProvider.create(credentials, { ...input, snapshot: 'saved' }))
  expect(sent[0]!.body).toMatchObject({ snapshot: 'saved' })
  expect(await ((sent[2]!.body as FormData).get('file') as Blob).text()).toBe('')
})

test('cancels queued starts and deletes the sandbox after readiness timeout', async () => {
  const sent = mockApi({
    'POST /runs': { run_id: 'run', sandboxes: [{ sandbox_id: 'box', state: 'queued' }] },
    'GET /sandboxes/box': { state: 'queued' },
    'POST /runs/run/cancel': {},
    'DELETE /sandboxes/box': {},
  })
  expect(await settle(promigenceProvider.create(credentials, input))).toMatchObject({ kind: 'timeout' })
  expect(sent.slice(-2).map((request) => request.path)).toEqual(['/runs/run/cancel', '/sandboxes/box'])
})

test('concurrency failures do not reach shared size rejection with CPU quota text', async () => {
  mockApi({ 'POST /runs': refusal(409, 'concurrency_limit', 'Concurrent memory quota exceeded') })
  const error = await settle(promigenceProvider.create(credentials, input))
  expect(error).toMatchObject({ kind: 'quota_exceeded' })
  expect((error as Error).cause).toBeUndefined()
})

test('shows only resources available to the account', async () => {
  mockApi({
    'GET /pricing': {
      tiers: [
        { name: 'small', available: true, vcpus: 2, mem_gib: 4 },
        { name: 'large', available: false, vcpus: 8, mem_gib: 32 },
      ],
    },
  })
  expect(await promigenceProvider.sizeLimits!(credentials)).toEqual({
    maxCpus: null,
    maxMemoryGB: null,
    allowed: [{ cpus: 2, memoryGB: 4 }],
  })
})

test('resumes before exec and keeps credentials out of recorded command arguments', async () => {
  const sent = mockApi({
    'GET /sandboxes/box': { ...ready, state: 'paused' },
    'POST /sandboxes/box/resume': {},
    'PUT /sandboxes/box/files': {},
    'POST /sandboxes/box/execs': { exit_code: 7, stdout: '1', stderr: 'failure' },
    'DELETE /sandboxes/box/files': {},
  })
  expect(
    await promigenceProvider.exec(credentials, 'box', { command: 'echo secret-credential', env: { A: 'b' }, timeoutMs: 1000 }),
  ).toEqual({ exitCode: 7, stdout: '1', stderr: 'failure' })
  const command = sent.find((request) => request.path.endsWith('/execs'))!
  expect(JSON.stringify(command.body)).not.toContain('secret-credential')
  expect(command.body).toMatchObject({ terminal: false, kill_on_exit: false, env: { A: 'b' } })
  const upload = sent.find((request) => request.method === 'PUT')!.body as FormData
  expect(await (upload.get('file') as Blob).text()).toContain('echo secret-credential')
  expect(sent.at(-1)!.method).toBe('DELETE')
})

test('reports provider command timeouts', async () => {
  mockApi({
    'GET /sandboxes/box': ready,
    'PUT /sandboxes/box/files': {},
    'POST /sandboxes/box/execs': { exit_code: null, timed_out: true },
    'DELETE /sandboxes/box/files': {},
  })
  await expect(promigenceProvider.exec(credentials, 'box', { command: 'sleep 100', timeoutMs: 1000 })).rejects.toMatchObject({
    kind: 'timeout',
  })
})

test('detects an egress cutoff before attempting to start the daemon', async () => {
  const sent = mockApi({ 'GET /sandboxes/box': { ...ready, egress: { cut: true } } })
  await expect(promigenceProvider.exec(credentials, 'box', { command: 'true', timeoutMs: 1000 })).rejects.toMatchObject({
    kind: 'network_limited',
  })
  expect(sent).toHaveLength(1)
})

test.each(['spend_cap', 'credits_exhausted'])('leaves a %s pause for the account owner to resolve', async (pause_reason) => {
  const sent = mockApi({ 'GET /sandboxes/box': { ...ready, state: 'paused', pause_reason } })
  await expect(promigenceProvider.exec(credentials, 'box', { command: 'true', timeoutMs: 1000 })).rejects.toMatchObject({
    kind: 'quota_exceeded',
  })
  expect(sent).toHaveLength(1)
})

test('missing sandboxes and already deleted resources are handled idempotently', async () => {
  mockApi({
    'GET /sandboxes/box': refusal(404, 'not_found'),
    'DELETE /sandboxes/box': refusal(410, 'gone'),
    'DELETE /snapshots/saved': refusal(404, 'not_found'),
  })
  await expect(promigenceProvider.getState(credentials, 'box')).resolves.toBe('TERMINATED')
  await expect(promigenceProvider.destroy(credentials, 'box')).resolves.toBeUndefined()
  await expect(promigenceProvider.deleteSnapshot!(credentials, 'saved')).resolves.toBeUndefined()
})

test('uses the forkable snapshot ID without forcing secret capture', async () => {
  const sent = mockApi({ 'GET /sandboxes/box': ready, 'POST /sandboxes/box/snapshot': { snapshot_id: 'saved', still_running: false } })
  await expect(promigenceProvider.snapshot!(credentials, 'box', 'name')).resolves.toBe('saved')
  expect(sent.at(-1)!.body).toEqual({})
})
