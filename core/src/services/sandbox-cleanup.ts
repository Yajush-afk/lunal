import type { Sandbox, Task } from '../generated/prisma/client.js'
import { HttpError } from '../lib/http-error.js'
import { prisma } from '../lib/prisma.js'
import { getProvider, listProviders } from '../sandbox/registry.js'
import type { PausedFor } from '../sandbox/types.js'
import { requireProvider } from './credential-service.js'
import { sandboxRepos } from './repo-service.js'
import {
  ACTIVE_STATUSES,
  destroyOnProvider,
  isSandboxBusy,
  pauseOnProvider,
  providerCall,
  refreshSandbox,
  resolveLive,
  SETTING_LIMITS,
  stillUnused,
} from './sandbox-service.js'
import { pruneSnapshots, snapshotSandbox, snapshotsEnabled } from './snapshot-service.js'
import { sweepSpares } from './spare-sandboxes.js'
import { captureTerminals } from './terminal-resume.js'
import { Prisma } from '../generated/prisma/client.js'

/*
 * Sandboxes that pause when idle: notes the ones the provider has paused, so
 * their status doesn't stay RUNNING, and deletes them once they've gone unused
 * longer than their owner's `sandboxDeleteDays`. With R2 configured, a task's
 * work and agent sessions are saved first and come back with its next
 * message; a sandbox whose save fails is kept and tried again next sweep.
 * Without R2, one with an empty project is kept: the project is nowhere else.
 * Until then a paused one is kept even where its provider deletes those after
 * a time of its own: it's paused again before that.
 */

const MINUTE_MS = 60_000
const DAY_MS = 24 * 60 * MINUTE_MS
const SWEEP_EVERY_MS = 60 * MINUTE_MS
const PAUSE_CHECK_EVERY_MS = MINUTE_MS

/** Asks the provider about sandboxes marked running that have sat idle past their owner's idle timeout. */
export const markPausedSandboxes = async () => {
  const candidates = await prisma.sandbox.findMany({
    where: {
      pauseWhenIdle: true,
      status: 'RUNNING',
      lastActiveAt: { lt: new Date(Date.now() - SETTING_LIMITS.sandboxIdleMinutes.min * MINUTE_MS) },
    },
    select: { id: true, userId: true, lastActiveAt: true, user: { select: { sandboxIdleMinutes: true } } },
    take: 200,
  })

  for (const sandbox of candidates) {
    if (sandbox.lastActiveAt.getTime() > Date.now() - sandbox.user.sandboxIdleMinutes * MINUTE_MS) continue
    if (isSandboxBusy(sandbox.id)) continue
    // Stores whatever the provider says: STOPPED, still RUNNING, or gone.
    await refreshSandbox(sandbox.userId, sandbox.id).catch((error: unknown) =>
      console.warn('[sandbox] state check failed for', sandbox.id, reason(error)),
    )
  }
}

const reason = (error: unknown) => (error instanceof HttpError ? error.message : error)

/**
 * Saves the task's work (where R2 is set up) and deletes the sandbox. Throws
 * when the save fails, keeping the sandbox. Not deleted when a run started
 * meanwhile.
 */
const saveAndDelete = async (sandbox: Sandbox, task: Task | null) => {
  // What its terminals were doing, to open them again with the work.
  const terminals = snapshotsEnabled && task && sandbox.repoPath ? await captureTerminals(sandbox.id) : null
  const snapshotId = snapshotsEnabled && task && sandbox.repoPath ? await snapshotSandbox(sandbox.userId, task, sandbox) : null
  // Used while it saved (a file saved in the editor, a terminal): that would be lost, so it stays.
  if (isSandboxBusy(sandbox.id)) return { deleted: false, saved: false }

  // Claim it only if no run started meanwhile; record the save in the same step.
  const claimed = await prisma.$transaction(async (tx) => {
    const { count } = await tx.sandbox.updateMany({
      where: { id: sandbox.id, status: { in: [...ACTIVE_STATUSES] }, tasks: { none: { status: 'RUNNING' } } },
      data: { status: 'TERMINATED', terminatedAt: new Date() },
    })
    if (count && task && snapshotId) {
      await tx.task.update({ where: { id: task.id }, data: { snapshotId, savedTerminals: terminals ?? Prisma.DbNull } })
    }
    return count > 0
  })
  if (!claimed) return { deleted: false, saved: false }

  // Already marked terminated: a failure here leaves a paused VM on the provider, nothing more.
  await destroyOnProvider(sandbox.userId, sandbox).catch((error: unknown) =>
    console.warn('[sandbox] provider delete failed for', sandbox.id, reason(error)),
  )
  if (task && snapshotId) await pruneSnapshots(sandbox.userId, task.id).catch(() => {})
  return { deleted: true, saved: snapshotId !== null }
}

/**
 * Task sandboxes that don't pause on their own, idle past their owner's idle
 * time: paused by Lunal where the provider can (memory and all), or else
 * their work saved and the sandbox removed, as if it had gone unused; the
 * next message brings it back either way. Without R2 there's nothing to save
 * to, so those run until the provider's own timer ends them.
 */
export const retireIdleSandboxes = async () => {
  const candidates = await prisma.sandbox.findMany({
    where: {
      pauseWhenIdle: false,
      status: 'RUNNING',
      lastActiveAt: { lt: new Date(Date.now() - SETTING_LIMITS.sandboxIdleMinutes.min * MINUTE_MS) },
      tasks: { some: {}, none: { status: 'RUNNING' } },
    },
    include: { user: { select: { sandboxIdleMinutes: true } } },
    take: 100,
  })
  for (const { user, ...sandbox } of candidates) {
    if (sandbox.lastActiveAt.getTime() > Date.now() - user.sandboxIdleMinutes * MINUTE_MS) continue
    if (isSandboxBusy(sandbox.id)) continue
    const provider = requireProvider(sandbox.provider)
    try {
      if (provider.pause) {
        await pauseOnProvider(sandbox.userId, sandbox)
        continue
      }
      if (!snapshotsEnabled || !sandbox.repoPath) continue
      // The ones before it took a while: used since the list was read, it isn't idle any more.
      if (!(await stillUnused(sandbox))) continue
      const task = await prisma.task.findFirst({ where: { sandboxId: sandbox.id } })
      await saveAndDelete(sandbox, task)
    } catch (error) {
      console.warn('[sandbox] idle pause failed, keeping', sandbox.id, reason(error))
      // Lunal's own pause doesn't count as use: if it was used, that was a call that waited for the pause.
      if (provider.pause) continue
      // Trying woke it; that isn't use, so the next pass tries again.
      await prisma.sandbox.update({ where: { id: sandbox.id }, data: { lastActiveAt: sandbox.lastActiveAt } }).catch(() => {})
    }
  }
}

/** How long before a fixed lifetime ends an idle sandbox is saved and retired. */
const EXPIRY_SAVE_IDLE_MS = 20 * MINUTE_MS
/** How long before it ends a busy one is saved anyway (and left running). */
const EXPIRY_SAVE_BUSY_MS = 5 * MINUTE_MS
/** Used this recently (an editor, a terminal), a sandbox counts as busy. */
const RECENT_USE_MS = 3 * MINUTE_MS
/** Busy sandboxes already saved this way: once each. */
const savedBeforeExpiry = new Set<string>()

/**
 * Task sandboxes with a fixed lifetime (Modal's): the provider ends them at
 * `expiresAt` however busy they are, so their work is saved first. Idle in
 * the last 20 minutes, one is saved and retired, as if it had gone unused;
 * still busy 5 minutes before the end, it's saved and left to finish what
 * it can. Either way the next message starts a new sandbox with the work
 * (and the agent's sessions) restored.
 */
export const saveExpiringSandboxes = async () => {
  if (!snapshotsEnabled) return
  const now = Date.now()
  const candidates = await prisma.sandbox.findMany({
    where: {
      status: 'RUNNING',
      expiresAt: { gt: new Date(now), lt: new Date(now + EXPIRY_SAVE_IDLE_MS) },
      repoPath: { not: null },
      tasks: { some: {} },
    },
    take: 100,
  })
  for (const sandbox of candidates) {
    const task = await prisma.task.findFirst({ where: { sandboxId: sandbox.id } })
    const left = sandbox.expiresAt!.getTime() - Date.now()
    const busy = task?.status === 'RUNNING' || isSandboxBusy(sandbox.id) || Date.now() - sandbox.lastActiveAt.getTime() < RECENT_USE_MS
    try {
      if (!busy) {
        await saveAndDelete(sandbox, task)
        continue
      }
      if (left > EXPIRY_SAVE_BUSY_MS || !task || savedBeforeExpiry.has(sandbox.id)) continue
      savedBeforeExpiry.add(sandbox.id)
      const terminals = await captureTerminals(sandbox.id)
      const snapshotId = await snapshotSandbox(sandbox.userId, task, sandbox)
      // Restored into the next sandbox, once this one has ended.
      await prisma.task.update({ where: { id: task.id }, data: { snapshotId, savedTerminals: terminals ?? Prisma.DbNull } })
      await pruneSnapshots(sandbox.userId, task.id).catch(() => {})
      console.log('[sandbox] saved before its lifetime ends', sandbox.id)
    } catch (error) {
      savedBeforeExpiry.delete(sandbox.id)
      console.warn('[sandbox] save before expiry failed', sandbox.id, reason(error))
    }
  }
  // Ended ones needn't be remembered.
  for (const id of savedBeforeExpiry) if (!candidates.some((sandbox) => sandbox.id === id)) savedBeforeExpiry.delete(id)
}

export const deleteStaleSandboxes = async () => {
  const candidates = await prisma.sandbox.findMany({
    where: {
      // Ones that pause on their own, and ones Lunal paused.
      OR: [{ pauseWhenIdle: true }, { status: 'STOPPED' }],
      status: { in: [...ACTIVE_STATUSES] },
      lastActiveAt: { lt: new Date(Date.now() - SETTING_LIMITS.sandboxDeleteDays.min * DAY_MS) },
      tasks: { none: { status: 'RUNNING' } },
    },
    include: { user: { select: { sandboxDeleteDays: true } } },
    take: 200,
  })

  let deleted = 0
  for (const { user, ...sandbox } of candidates) {
    if (sandbox.lastActiveAt.getTime() > Date.now() - user.sandboxDeleteDays * DAY_MS) continue
    if (isSandboxBusy(sandbox.id)) continue
    if (!snapshotsEnabled && sandboxRepos(sandbox).some((repo) => repo.local)) continue
    // Deleting the ones before it took a while: used since the list was read, it stays.
    if (!(await stillUnused(sandbox))) continue
    const task = await prisma.task.findFirst({ where: { sandboxId: sandbox.id } })
    try {
      if ((await saveAndDelete(sandbox, task)).deleted) deleted++
    } catch (error) {
      console.warn('[sandbox] save failed, keeping', sandbox.id, reason(error))
      // Saving woke it; that isn't use, so the next sweep tries again.
      await prisma.sandbox.update({ where: { id: sandbox.id }, data: { lastActiveAt: sandbox.lastActiveAt } })
    }
  }
  if (deleted) console.log(`[sandbox] deleted ${deleted} unused sandbox(es)`)
}

const RENEW_EVERY_MS = 5 * MINUTE_MS
/** How long a renewal keeps it up at least. Should Lunal stop halfway, the provider's own timer pauses it: on Luxor, after what it had left before. */
const RENEW_AWAKE_MS = 2 * MINUTE_MS

/** Halfway to when it's deleted: that leaves days to try again, or for Lunal to be down. */
const renewAt = ({ from, until }: PausedFor) => new Date((from.getTime() + until.getTime()) / 2)

/**
 * Pauses a paused sandbox again if its provider deletes it soon, or else notes
 * when it has to be. Whether it did. One that can't be is tried again by the
 * next pass, which also finds out if it was left up.
 */
const renewPause = async (sandbox: Sandbox) => {
  const { provider, externalId, credentials, context } = await resolveLive(sandbox.userId, sandbox.id, sandbox)
  const paused = await providerCall(context, () => provider.pausedFor!(credentials, externalId))
  if (!paused) {
    // Woken outside Lunal, or by a renewal that didn't finish: marked running, so the idle pass pauses it.
    await refreshSandbox(sandbox.userId, sandbox.id)
    return false
  }
  const pauseRenewAt = renewAt(paused)
  if (pauseRenewAt.getTime() <= Date.now()) return pauseOnProvider(sandbox.userId, sandbox, RENEW_AWAKE_MS)
  await prisma.sandbox.update({ where: { id: sandbox.id }, data: { pauseRenewAt } })
  return false
}

/**
 * Paused sandboxes on a provider that deletes them after a time of its own
 * (Luxor: 7 days), which may come before their owner's `sandboxDeleteDays`, or
 * before their work is saved: paused again ahead of it, memory and all, as
 * often as it takes. The provider is asked about each once per pause or so, not
 * every pass.
 */
export const renewPausedSandboxes = async () => {
  const startedAt = Date.now()
  const candidates = await prisma.sandbox.findMany({
    where: {
      status: 'STOPPED',
      provider: {
        in: listProviders()
          .map(({ id }) => id)
          .filter((id) => getProvider(id)?.pausedFor),
      },
      credential: { status: 'VALID' },
      OR: [{ pauseRenewAt: null }, { pauseRenewAt: { lte: new Date(startedAt) } }],
    },
    orderBy: { pauseRenewAt: { sort: 'asc', nulls: 'first' } },
    take: 500,
  })

  // One at a time per key, so it takes little of an account's limits; a slow one leaves the rest for the next pass.
  let renewed = 0
  const keys = [...new Set(candidates.map((sandbox) => sandbox.credentialId))]
  await Promise.all(
    keys.map(async (key) => {
      for (const sandbox of candidates.filter(({ credentialId }) => credentialId === key)) {
        if (Date.now() - startedAt > RENEW_EVERY_MS) return
        try {
          if (await renewPause(sandbox)) renewed++
        } catch (error) {
          console.warn('[sandbox] pause not renewed', sandbox.id, reason(error))
          // Still due, but behind the others: ones that keep failing slowly would take up every pass.
          await prisma.sandbox
            .updateMany({ where: { id: sandbox.id, status: 'STOPPED' }, data: { pauseRenewAt: new Date() } })
            .catch(() => {})
        }
      }
    }),
  )
  if (renewed) console.log(`[sandbox] renewed ${renewed} paused sandbox(es)`)
}

/** Runs `job` now and then every `everyMs`, never two at once. */
const every = (name: string, everyMs: number, job: () => Promise<void>) => {
  let running = false
  const run = async () => {
    if (running) return
    running = true
    try {
      await job()
    } catch (error) {
      console.error(`[sandbox] ${name} failed`, error)
    } finally {
      running = false
    }
  }
  void run()
  return setInterval(() => void run(), everyMs).unref()
}

/**
 * Checks for paused, idle and soon-to-end sandboxes every minute, renews paused
 * sandboxes in time, and deletes unused ones hourly.
 */
export const startSandboxSweeper = () => {
  every('pause check', PAUSE_CHECK_EVERY_MS, markPausedSandboxes)
  every('idle pass', PAUSE_CHECK_EVERY_MS, retireIdleSandboxes)
  every('expiry pass', PAUSE_CHECK_EVERY_MS, saveExpiringSandboxes)
  every('spares', PAUSE_CHECK_EVERY_MS, sweepSpares)
  every('pause renewal', RENEW_EVERY_MS, renewPausedSandboxes)
  every('sweep', SWEEP_EVERY_MS, deleteStaleSandboxes)
}
