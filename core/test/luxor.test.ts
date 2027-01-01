import {
  LuxorSandbox,
  QuotaExceededError,
  ResumeWaitTimeoutError,
  SessionTerminatedError,
  WaitReadyFailedError,
  type Session,
} from '@luxorai/sandbox'
import { afterEach, expect, test, vi } from 'vitest'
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
  const waitResumed = vi.fn().mockResolvedValue(undefined)
  const extend = vi.fn().mockResolvedValue(undefined)
  const session = { state, resume, waitResumed, refresh: vi.fn(), timeoutAt: new Date(0), extend }
  vi.spyOn(LuxorSandbox.prototype, 'get').mockResolvedValue(session as unknown as Session)

  await luxorProvider.keepAwake!(credentials, 'box', 60_000)
  expect(resume).toHaveBeenCalledTimes(state === 'PAUSED' ? 1 : 0)
  expect(waitResumed).toHaveBeenCalledOnce()
  expect(waitResumed).toHaveBeenCalledBefore(extend)
})
