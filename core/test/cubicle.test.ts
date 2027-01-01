import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { cubicleProvider } from '../src/sandbox/providers/cubicle.ts'

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const credentials = { apiKey: 'cbk_key' }
const box = (state: string, more: object = {}) => ({ id: 'box', state, failure: null, memorySaved: false, ...more })
const done = (more: object = {}) => ({ id: 'c1', state: 'complete', exitCode: 0, failure: null, stdout: '', stderr: '', ...more })
const refused = (status: number, code: string) => Response.json({ error: { code, message: `No: ${code}` } }, { status })

type Answer = object | Response | string
interface Sent {
  call: string
  body?: Record<string, unknown>
  key: string | null
}

/** Cubicle's API: each request's answers in turn, the last one staying. */
const cubicle = (answers: Record<string, Answer[]>) => {
  const sent: Sent[] = []
  vi.stubGlobal('fetch', async (input: URL | string, init: RequestInit = {}) => {
    const url = new URL(String(input))
    const call = `${init.method ?? 'GET'} ${url.pathname.replace('/v1', '')}${url.search}`
    sent.push({
      call,
      key: new Headers(init.headers).get('Idempotency-Key'),
      ...(init.body ? { body: JSON.parse(String(init.body)) } : {}),
    })
    const left = answers[call]
    if (!left?.length) throw new Error(`Unexpected request: ${call}`)
    const answer = left.length > 1 ? left.shift()! : left[0]!
    if (answer instanceof Response) return answer.clone()
    return typeof answer === 'string' ? new Response(answer) : Response.json(answer)
  })
  return sent
}

/** The result, or the error, with the waits skipped. */
const settle = async <T>(promise: Promise<T>) => {
  const result = promise.catch((error: Error) => error)
  await vi.runAllTimersAsync()
  return result
}
const calls = (sent: Sent[]) => sent.map(({ call }) => call)

const input = { sandboxId: 'ABC', timeoutMs: 600_000, pauseWhenIdle: true, labels: { 'lunal-sandbox-id': 'ABC' } }

describe('Cubicle errors', () => {
  test.each([
    [401, 'unauthenticated', 'auth'],
    [403, 'insufficient_scope', 'auth'],
    // None of these may mark the user's key as rejected.
    [403, 'plan_required', 'quota_exceeded'],
    [403, 'quota_exceeded', 'quota_exceeded'],
    [403, 'org_suspended', 'quota_exceeded'],
    [403, 'blocked', 'rate_limited'],
    [402, 'billing_required', 'quota_exceeded'],
  ])('%i %s is %s', async (status, code, kind) => {
    cubicle({ 'POST /boxes': [refused(status, code)] })
    expect(await settle(cubicleProvider.create(credentials, input))).toMatchObject({ kind })
  })

  test('a key that only reads is refused when it’s added', async () => {
    cubicle({ 'GET /me': [{ orgs: [], apiKey: { orgId: 'o', scope: 'read' } }] })
    expect(await settle(cubicleProvider.verify(credentials))).toMatchObject({ kind: 'auth' })
  })
})

test('sizes the plan doesn’t have are locked, and an unknown plan locks none', async () => {
  cubicle({
    'GET /me': [{ orgs: [{ id: 'o', quotas: { allowedBoxSizes: ['small', 'default'] } }], apiKey: { orgId: 'o', scope: 'write' } }],
  })
  expect(await settle(cubicleProvider.sizeLimits!(credentials))).toMatchObject({
    allowed: [
      { cpus: 2, memoryGB: 4 },
      { cpus: 4, memoryGB: 8 },
    ],
  })
  cubicle({ 'GET /me': [refused(500, 'internal')] })
  expect(await settle(cubicleProvider.sizeLimits!(credentials))).toEqual({ maxCpus: null, maxMemoryGB: null })
})

describe('Cubicle create', () => {
  test('a cross-host snapshot clone can take longer than five minutes', async () => {
    const sent = cubicle({
      'POST /boxes': [box('creating')],
      'GET /boxes/box': [...Array.from({ length: 360 }, () => box('creating')), box('running')],
      'POST /boxes/box/commands': [done()],
    })
    expect(await settle(cubicleProvider.create(credentials, { ...input, snapshot: 'saved' }))).toEqual({
      externalId: 'box',
      state: 'RUNNING',
    })
    expect(calls(sent)).not.toContain('DELETE /boxes/box')
  })

  test('tries again while there’s no room, without making two', async () => {
    const sent = cubicle({ 'POST /boxes': [refused(503, 'capacity'), box('running')] })
    expect(await settle(cubicleProvider.create(credentials, input))).toEqual({ externalId: 'box', state: 'RUNNING' })
    expect(sent[0]!.body).toMatchObject({ name: 'lunal-abc', size: 'default', baseImage: 'debian-desktop', pauseOnIdleSeconds: 600 })
    expect(sent[1]!.key).toBe(sent[0]!.key)
  })

  test('gives up when it stays full', async () => {
    cubicle({ 'POST /boxes': [refused(503, 'capacity')] })
    expect(await settle(cubicleProvider.create(credentials, input))).toMatchObject({ kind: 'unavailable' })
  })

  test('one that fails to start isn’t left behind', async () => {
    const sent = cubicle({
      'POST /boxes': [box('starting')],
      'GET /boxes/box': [box('failed', { failure: 'no boot' })],
      'DELETE /boxes/box': [new Response(null, { status: 204 })],
    })
    expect(await settle(cubicleProvider.create(credentials, input))).toMatchObject({ message: 'no boot' })
    expect(calls(sent)).toContain('DELETE /boxes/box')
  })

  test('variables go in a file, never on a command line, and the daemon’s own win', async () => {
    const sent = cubicle({ 'POST /boxes': [box('running')], 'POST /boxes/box/commands': [done()] })
    await settle(cubicleProvider.create(credentials, { ...input, env: { SECRET: "it's", LUNAL_URL: 'mine', 'not-a-name': 'x' } }))
    const [write] = sent.filter(({ call }) => call.endsWith('/commands'))
    expect(write!.body!.stdin).toBe(`export SECRET='it'\\''s'\n[ -n "\${LUNAL_URL+x}" ] || export LUNAL_URL='mine'\n`)
    for (const { body } of sent) expect(JSON.stringify(body!.argv ?? '')).not.toContain("it's")
  })

  test('long variables go in parts that fit a request', async () => {
    const sent = cubicle({ 'POST /boxes': [box('running')], 'POST /boxes/box/commands': [done()] })
    const value = '😀'.repeat(15_000)
    await settle(cubicleProvider.create(credentials, { ...input, env: { LONG: value } }))
    const parts = sent.flatMap(({ body }) => (typeof body!.stdin === 'string' && String(body!.argv).includes('cat >') ? [body!.stdin] : []))
    expect(parts.join('')).toBe(`export LONG='${value}'\n`)
    for (const { body } of sent) expect(Buffer.byteLength(JSON.stringify(body))).toBeLessThan(64 * 1024)
  })
})

describe('Cubicle state', () => {
  test.each([
    ['running', 'RUNNING'],
    ['unknown', 'RUNNING'],
    ['paused', 'STOPPED'],
    // It starts again: in error, Lunal would throw the work away.
    ['failed', 'STOPPED'],
    ['restoring', 'STARTING'],
    ['deleting', 'TERMINATED'],
  ])('%s is %s', async (state, expected) => {
    cubicle({ 'GET /boxes/box': [box(state)] })
    expect(await settle(cubicleProvider.getState(credentials, 'box'))).toBe(expected)
  })

  test('one that’s gone is ended, and deleting it works', async () => {
    cubicle({ 'GET /boxes/box': [refused(404, 'not_found')], 'DELETE /boxes/box': [refused(404, 'not_found')] })
    expect(await settle(cubicleProvider.getState(credentials, 'box'))).toBe('TERMINATED')
    expect(await settle(cubicleProvider.destroy(credentials, 'box'))).toBeUndefined()
  })
})

describe('Cubicle exec', () => {
  const exec = (timeoutMs: number) => cubicleProvider.exec(credentials, 'box', { command: 'echo 1', env: { A: 'b' }, timeoutMs })

  test('command credentials stay out of history while multiline scripts still run', async () => {
    const sent = cubicle({ 'POST /boxes/box/commands': [done()] })
    const command = "cat <<'END'\ncredential-in-script\nEND\nexit 3"
    await settle(cubicleProvider.exec(credentials, 'box', { command, timeoutMs: 15_000 }))
    const body = sent[0]!.body!
    expect(JSON.stringify(body.argv)).not.toContain('credential-in-script')
    expect(body.stdin).toContain(command)
    try {
      execFileSync('bash', (body.argv as string[]).slice(1), { input: body.stdin as string, encoding: 'utf8' })
      throw new Error('Expected the script to exit with status 3')
    } catch (error) {
      expect(error).toMatchObject({ status: 3, stdout: 'credential-in-script\n' })
    }
  })

  test('a short one is one request', async () => {
    const sent = cubicle({ 'POST /boxes/box/commands': [done({ stdout: '1\n', exitCode: 3 })] })
    expect(await settle(exec(15_000))).toEqual({ exitCode: 3, stdout: '1\n', stderr: '' })
    expect(sent).toHaveLength(1)
    expect(sent[0]!.body).toMatchObject({ wake: true, wait: true, env: { A: 'b' }, timeoutSeconds: 15 })
  })

  test('a long one is followed to its end, and its output stays text', async () => {
    const sent = cubicle({
      'POST /boxes/box/commands': [{ id: 'c1', state: 'pending' }],
      'GET /boxes/box/commands/c1/stdout?follow=true': ['1'],
      'GET /boxes/box/commands/c1': [
        { id: 'c1', state: 'running' },
        { id: 'c1', state: 'complete', exitCode: 0 },
      ],
      'GET /boxes/box/commands/c1/stdout?follow=false': ['1'],
      'GET /boxes/box/commands/c1/stderr?follow=false': ['2'],
    })
    expect(await settle(exec(240_000))).toEqual({ exitCode: 0, stdout: '1', stderr: '2' })
    expect(sent[0]!.body).not.toHaveProperty('wait')
  })

  test('one that ran out of time says so', async () => {
    cubicle({ 'POST /boxes/box/commands': [done({ state: 'timeout', exitCode: null })] })
    expect(await settle(exec(15_000))).toMatchObject({ kind: 'timeout' })
  })
})

describe('Cubicle keepAwake', () => {
  const keepAwake = (ms = 1_800_000) => cubicleProvider.keepAwake!(credentials, 'box', ms)

  test('starts the idle time over, then sets it', async () => {
    const sent = cubicle({ 'POST /boxes/box/commands': [done()], 'PATCH /boxes/box': [box('running')] })
    await settle(keepAwake())
    expect(calls(sent)).toEqual(['POST /boxes/box/commands', 'PATCH /boxes/box'])
    expect(sent[1]!.body).toEqual({ pauseOnIdleSeconds: 1800 })
    await settle(keepAwake(5_000))
    expect(sent.at(-1)!.body).toEqual({ pauseOnIdleSeconds: 60 })
  })

  test('one caught pausing is resumed', async () => {
    const sent = cubicle({
      'POST /boxes/box/commands': [refused(409, 'conflict'), done()],
      'GET /boxes/box': [box('pausing'), box('paused', { memorySaved: true })],
      'POST /boxes/box/start': [refused(503, 'capacity'), box('running')],
      'PATCH /boxes/box': [box('running')],
    })
    expect(await settle(keepAwake())).toBeUndefined()
    expect(calls(sent)).not.toContain('POST /boxes/box/pause')
  })

  test('one whose memory can’t be resumed starts from its disk', async () => {
    const sent = cubicle({
      'POST /boxes/box/commands': [refused(409, 'conflict'), done()],
      'GET /boxes/box': [box('paused', { memorySaved: true }), box('failed', { memorySaved: true })],
      'POST /boxes/box/start': [box('failed', { memorySaved: true }), box('running')],
      'POST /boxes/box/pause': [box('paused')],
      'PATCH /boxes/box': [box('running')],
    })
    expect(await settle(keepAwake())).toBeUndefined()
    expect(sent.find(({ call }) => call.endsWith('/pause'))!.body).toMatchObject({ includeMemory: false })
  })
})

describe('Cubicle snapshot', () => {
  const snapshot = () => cubicleProvider.snapshot!(credentials, 'box', 'Lunal Env_1')
  const upTo = (snapshots: object[]) => ({
    'GET /boxes/box': [box('running'), box('paused')],
    'POST /boxes/box/pause': [box('paused')],
    'POST /boxes/box/snapshots': [{ id: 's1', state: 'pending' }],
    'GET /snapshots/s1': snapshots,
    'DELETE /snapshots/s1': [new Response(null, { status: 204 })],
  })

  test('is saved shut down, and waited for', async () => {
    const sent = cubicle(
      upTo([
        { id: 's1', state: 'pending' },
        { id: 's1', state: 'complete' },
      ]),
    )
    expect(await settle(snapshot())).toBe('s1')
    expect(sent.find(({ call }) => call.endsWith('/pause'))!.body).toMatchObject({ includeMemory: false })
    expect(sent.find(({ call }) => call.endsWith('/snapshots'))!.body).toMatchObject({ name: 'lunal-env_1', includeMemory: false })
  })

  test('one woken meanwhile is shut down again', async () => {
    const sent = cubicle({
      ...upTo([{ id: 's1', state: 'complete' }]),
      'GET /boxes/box': [box('running'), box('running'), box('paused')],
    })
    expect(await settle(snapshot())).toBe('s1')
    expect(calls(sent).filter((call) => call.endsWith('/pause'))).toHaveLength(2)
  })

  test('one that fails isn’t left behind', async () => {
    const sent = cubicle(upTo([{ id: 's1', state: 'failed', failure: 'disk' }]))
    expect(await settle(snapshot())).toMatchObject({ message: 'disk' })
    expect(calls(sent)).toContain('DELETE /snapshots/s1')
  })
})

test('the daemon’s port is opened once', async () => {
  const open = { port: 47680, url: 'https://p.cubiclebox.example', public: true }
  const sent = cubicle({ 'GET /boxes/box/previews': [{ items: [] }, { items: [open] }], 'POST /boxes/box/previews': [open] })
  expect(await settle(cubicleProvider.getBrowserUrl!(credentials, 'box', 47680))).toEqual({ url: open.url })
  expect(await settle(cubicleProvider.getBrowserUrl!(credentials, 'box', 47680))).toEqual({ url: open.url })
  expect(calls(sent).filter((call) => call.startsWith('POST'))).toHaveLength(1)
})
