import {
  InvalidStateError,
  LuxorSandbox,
  PauseFailedError,
  QuotaExceededError,
  ResumeWaitTimeoutError,
  SessionTerminatedError,
  WaitReadyFailedError,
  type Session,
} from '@luxorai/sandbox'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { luxorProvider } from '../src/sandbox/providers/luxor.js'

const credentials = { apiKey: 'lx_test' }
const input = { sandboxId: 'ABC', timeoutMs: 600_000, pauseWhenIdle: false, labels: {} }

afterEach(() => vi.restoreAllMocks())

test('a terminated sandbox is reported as missing during exec and gone during state refresh', async () => {
  vi.spyOn(LuxorSandbox.prototype, 'get').mockRejectedValue(new SessionTerminatedError('Session terminated'))
  await expect(luxorProvider.exec(credentials, 'box', { command: 'true', timeoutMs: 1_000 })).rejects.toMatchObject({
    kind: 'not_found',
  })
  await expect(luxorProvider.getState(credentials, 'box')).resolves.toBe('TERMINATED')
})

test('concurrent CPU quota does not look like a rejected machine size', async () => {
  const create = vi.spyOn(LuxorSandbox.prototype, 'create')
  create.mockRejectedValueOnce(new QuotaExceededError('Concurrent vCPU quota exceeded'))
  const concurrency = await luxorProvider.create(credentials, input).catch((error: unknown) => error)
  expect(concurrency).toMatchObject({ kind: 'quota_exceeded', message: expect.stringContaining('concurrency limit') })
  expect((concurrency as Error).cause).toBeUndefined()

  const sizeError = new QuotaExceededError('Requested memory exceeds the per-sandbox plan limit')
  create.mockRejectedValueOnce(sizeError)
  await expect(luxorProvider.create(credentials, input)).rejects.toMatchObject({ kind: 'quota_exceeded', cause: sizeError })
})

test('cleans up a session admitted before the SDK readiness wait failed', async () => {
  const closeIfOpen = vi.fn().mockResolvedValue(undefined)
  const session = { closeIfOpen } as unknown as Session
  vi.spyOn(LuxorSandbox.prototype, 'create').mockRejectedValue(new WaitReadyFailedError('Still starting', session))

  await expect(luxorProvider.create(credentials, input)).rejects.toMatchObject({ kind: 'timeout' })
  expect(closeIfOpen).toHaveBeenCalledOnce()
})

test.each(['PAUSED', 'RESUMING'])('waits for a %s sandbox to resume before extending its deadline', async (state) => {
  const resume = vi.fn().mockRejectedValue(new ResumeWaitTimeoutError('Resume still in progress'))
  const waitResumed = vi.fn(async () => void (session.state = 'RUNNING'))
  const extend = vi.fn().mockResolvedValue(undefined)
  const session = { state, resume, waitResumed, refresh: vi.fn(), timeoutAt: new Date(0), extend }
  vi.spyOn(LuxorSandbox.prototype, 'get').mockResolvedValue(session as unknown as Session)

  await luxorProvider.keepAwake!(credentials, 'box', 60_000)
  expect(resume).toHaveBeenCalledTimes(state === 'PAUSED' ? 1 : 0)
  expect(waitResumed).toHaveBeenCalledOnce()
  expect(waitResumed).toHaveBeenCalledBefore(extend)
})

/** A session in `state` whose pause under way ends in `then`. */
const pausingSession = (state: string, then: string) => {
  const session = {
    state,
    timeoutAt: new Date(0),
    pause: vi.fn().mockResolvedValue(undefined),
    refresh: vi.fn(),
    extend: vi.fn().mockResolvedValue(undefined),
    resume: vi.fn(async () => {
      // As Luxor answers it.
      if (session.state !== 'PAUSED') throw new Error(`cannot resume session in current state ${session.state}`)
      session.state = 'RUNNING'
    }),
    waitPaused: vi.fn(async () => {
      session.state = then
      if (then === 'RUNNING') throw new PauseFailedError('pause failed: session reverted to RUNNING')
    }),
  }
  vi.spyOn(LuxorSandbox.prototype, 'get').mockResolvedValue(session as unknown as Session)
  return session
}

test.each([
  ['resumes it once the pause is over', 'PAUSED', 1],
  ['keeps it up when the pause fails', 'RUNNING', 0],
])('waking a sandbox that’s still pausing %s', async (_, then, resumes) => {
  const session = pausingSession('PAUSING', then)
  await expect(luxorProvider.keepAwake!(credentials, 'box', 60_000)).resolves.toBe(true)
  expect(session.resume).toHaveBeenCalledTimes(resumes)
  expect(session.extend).toHaveBeenCalledOnce()
})

test('keeping a running sandbox awake says it was up', async () => {
  pausingSession('RUNNING', 'RUNNING')
  await expect(luxorProvider.keepAwake!(credentials, 'box', 60_000)).resolves.toBe(false)
})

test('a pause from elsewhere that lands while the deadline is moved is undone', async () => {
  const session = pausingSession('RUNNING', 'PAUSED')
  // Luxor extends it all the same.
  session.extend.mockImplementationOnce(async () => void (session.state = 'PAUSING'))
  await expect(luxorProvider.keepAwake!(credentials, 'box', 60_000)).resolves.toBe(true)
  expect(session.state).toBe('RUNNING')
  expect(session.extend).toHaveBeenCalledTimes(2)
})

test.each(['TERMINATING', 'TERMINATED'])('one that’s %s is missing to whoever wakes or pauses it', async (state) => {
  const session = pausingSession(state, state)
  // What it was given last is still ahead, so nothing needs extending.
  session.timeoutAt = new Date(Date.now() + 3_600_000)
  await expect(luxorProvider.keepAwake!(credentials, 'box', 60_000)).rejects.toMatchObject({ kind: 'not_found' })
  await expect(luxorProvider.pause!(credentials, 'box')).rejects.toMatchObject({ kind: 'not_found' })
  expect(session.pause).not.toHaveBeenCalled()
})

describe('waking a sandbox that was shut down from inside', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())
  const notSaved = () => Promise.reject(new InvalidStateError('pause snapshot is not ready'))

  test('waits until Luxor has saved its disk', async () => {
    const session = pausingSession('USER_SHUTDOWN', 'PAUSED')
    session.resume.mockImplementationOnce(() => Promise.reject(new InvalidStateError('session has no pause snapshot')))
    session.resume.mockImplementationOnce(notSaved)
    session.resume.mockImplementationOnce(async () => void (session.state = 'RUNNING'))
    const woken = luxorProvider.keepAwake!(credentials, 'box', 60_000)
    await vi.advanceTimersByTimeAsync(10_000)
    await expect(woken).resolves.toBe(true)
    expect(session.resume).toHaveBeenCalledTimes(3)
  })

  test('gives up after a while, and at once on any other refusal', async () => {
    const session = pausingSession('USER_SHUTDOWN', 'PAUSED')
    session.resume.mockImplementation(notSaved)
    const woken = expect(luxorProvider.keepAwake!(credentials, 'box', 60_000)).rejects.toMatchObject({ kind: 'unavailable' })
    await vi.advanceTimersByTimeAsync(2 * 60_000)
    await woken
    session.resume.mockReset().mockRejectedValue(new InvalidStateError('no'))
    await expect(luxorProvider.keepAwake!(credentials, 'box', 60_000)).rejects.toThrow('no')
    expect(session.resume).toHaveBeenCalledOnce()
  })
})

test.each([
  ['PAUSED', 0],
  ['PAUSING', 1],
])('pausing a sandbox that’s already %s succeeds', async (state, waits) => {
  const session = pausingSession(state, 'PAUSED')
  await luxorProvider.pause!(credentials, 'box')
  expect(session.waitPaused).toHaveBeenCalledTimes(waits)
  expect(session.pause).not.toHaveBeenCalled()
})

test('says how long a paused sandbox is kept, and nothing for one that is up', async () => {
  const from = new Date('2027-01-01T00:00:00Z')
  const until = new Date('2027-01-08T00:00:00Z')
  const get = vi.spyOn(LuxorSandbox.prototype, 'get')
  get.mockResolvedValueOnce({ state: 'PAUSED', pausedAt: from, pauseExpiresAt: until } as unknown as Session)
  await expect(luxorProvider.pausedFor!(credentials, 'box')).resolves.toEqual({ from, until })
  get.mockResolvedValueOnce({ state: 'RUNNING' } as unknown as Session)
  await expect(luxorProvider.pausedFor!(credentials, 'box')).resolves.toBeNull()
})
