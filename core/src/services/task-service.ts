import { type AccessMode, type PromptPart, type RequestReply, type SlackMessageContext } from '@lunal/shared'
import {
  Prisma,
  type Sandbox,
  type Task,
  type TaskAttachment,
  type TaskChat,
  type TaskLayout,
  type TaskMessage,
  type TaskStatus,
} from '../generated/prisma/client.js'
import { isProduction } from '../config/env.js'
import { errorReason } from '../lib/error-reason.js'
import { badRequest, conflict, HttpError, notFoundError } from '../lib/http-error.js'
import { newId } from '../lib/id.js'
import { prisma } from '../lib/prisma.js'
import { promptWithSlackContext } from '../lib/slack-context-prompt.js'
import { timeEnd, timeMark, timeStart } from '../lib/timing.js'
import { requireLicense, type LicenseFields } from './billing-service.js'
import type { MachineSize, SandboxOs } from '../sandbox/types.js'
import {
  chatHistory,
  closeAwaiting,
  dropHeldSteers,
  installAgentAhead,
  liveRunForChat,
  replyToAgent,
  resumeAgentRun,
  startAgentRun,
  steerChat,
  stopAgentRun,
  titleFromAgent,
  warmAgent,
} from './agent-run-service.js'
import { agentSetup, getCredential } from './credential-service.js'
import { callDaemon, daemonStatus } from './daemon-gateway.js'
import { callSandbox, ensureDaemon } from './daemon-service.js'
import { environmentRepos, getEnvironment } from './environment-service.js'
import { refreshSavedMachine } from './environment-snapshots.js'
import type { RepoRef } from './github-service.js'
import { notifyRunEnded } from './push-service.js'
import { sandboxRepos } from './repo-service.js'
import {
  environmentScriptsDone,
  runEnvironmentScripts,
  scriptsSettled,
  scriptsUnderWay,
  SETUP_NOTE,
  startEnvironmentScripts,
} from './script-service.js'
import { ensureGitLogin, freshenGitLogin } from './git-login.js'
import { checkSandboxKey, destroySandbox, refreshSandbox, toSandboxDto } from './sandbox-service.js'
import { deleteTaskSnapshots, restoreSnapshot, snapshotsEnabled } from './snapshot-service.js'
import { refreshSlackThreadCard } from './slack-thread-card.js'
import { envFilesCurrent, updateEnvFiles } from './sandbox-vars.js'
import { cloneWork, startSandbox, writeEnvFiles } from './start-sandbox.js'
import { takeWarm, warmUp } from './warm-sandboxes.js'
import { toLayoutDto } from './task-layout.js'
import { reopenTerminals, runStartScripts } from './terminal-resume.js'
import { contentTypeFor } from '../lib/media-type.js'

/*
 * A task is work with an agent on one or more repos, in one sandbox. It holds
 * one or more chats (tabs), each its own conversation.
 *
 * Each message gets the task's sandbox ready in the background: a live
 * sandbox (made, or replaced if the provider discarded it), its daemon
 * connected, the repos cloned. The reply shows each step as its phase. Then
 * the agent runs on the prompt (agent-run-service), and the reply fills in
 * with what it does. A task is RUNNING while any of its chats is. A message
 * sent while its chat runs steers that run instead of starting another.
 */

const TITLE_LENGTH = 80

const titleFrom = (prompt: string) => {
  const line = prompt.trim().split('\n')[0]!.trim()
  return line.length > TITLE_LENGTH ? `${line.slice(0, TITLE_LENGTH - 1)}…` : line
}

type TaskWithSandbox = Task & { sandbox: Sandbox | null }

/** Tasks whose agent is still thinking of a title: the UI keeps checking until it lands. */
const naming = new Set<string>()

/** Every agent key the task's chats run with (a chat without its own runs with the task's), each once. */
const agentKeysOf = (task: Task & { chats?: { agentCredentialId: string | null }[] }) => [
  ...new Set([task.agentCredentialId, ...(task.chats ?? []).map((chat) => chat.agentCredentialId ?? task.agentCredentialId)]),
]

type SummarySandbox = { repos: unknown; repoPath: string | null } | null

/** The work branch of a task's sandbox (its first repo's), for the sidebar's hover card. */
const workBranchOf = (sandbox: SummarySandbox | undefined) => {
  const repos = Array.isArray(sandbox?.repos) ? (sandbox.repos as { branch?: unknown }[]) : []
  return typeof repos[0]?.branch === 'string' ? repos[0].branch : null
}

export const toTaskSummary = (task: Task & { chats?: { agentCredentialId: string | null }[]; sandbox?: SummarySandbox }) => ({
  id: task.id,
  title: task.title,
  naming: naming.has(task.id),
  status: task.status,
  repoFullName: task.repoFullName,
  /** What it runs on and with: the sidebar row shows them. */
  environmentId: task.environmentId,
  agentCredentialId: task.agentCredentialId,
  /** All the agents its chats use: the sidebar shows each one's logo. */
  agentCredentialIds: agentKeysOf(task),
  /** Its sandbox's work branch and folder, once cloned (the sidebar's hover card). */
  branch: workBranchOf(task.sandbox),
  workPath: task.sandbox?.repoPath ?? null,
  sandboxCredentialId: task.sandboxCredentialId,
  model: task.model,
  archived: task.archivedAt !== null,
  pinned: task.pinnedAt !== null,
  createdAt: task.createdAt,
  updatedAt: task.updatedAt,
})

type AttachmentInfo = Pick<TaskAttachment, 'id' | 'name' | 'mime' | 'size'>

const toMessageDto = (message: TaskMessage & { attachments?: AttachmentInfo[] }) => ({
  id: message.id,
  chatId: message.chatId,
  role: message.role,
  status: message.status,
  content: message.content,
  ...(message.slackContext && { slackContext: message.slackContext as unknown as SlackMessageContext }),
  phase: message.phase,
  output: message.output,
  steps: message.steps ?? null,
  run: message.run ?? null,
  error: message.error,
  durationMs: message.durationMs,
  attachments: (message.attachments ?? []).map((file) => ({ id: file.id, name: file.name, mime: file.mime, size: file.size })),
  createdAt: message.createdAt,
})

const toChatDto = (chat: TaskChat) => ({
  id: chat.id,
  number: chat.number,
  title: chat.title,
  status: chat.status,
  agentCredentialId: chat.agentCredentialId,
  model: chat.model,
  effort: chat.effort,
  createdAt: chat.createdAt,
})

/** The repos a task works in, in order: none for an empty project. Older tasks have just the one, by its name. */
export const taskRepos = (task: Pick<Task, 'repos' | 'repoFullName' | 'baseBranch'>): RepoRef[] => {
  if (Array.isArray(task.repos) && task.repos.length) return task.repos as unknown as RepoRef[]
  return task.repoFullName ? [{ fullName: task.repoFullName, baseBranch: task.baseBranch }] : []
}

export const toTaskDto = (
  task: TaskWithSandbox & {
    layout?: TaskLayout | null
    chats: TaskChat[]
    messages: (TaskMessage & { attachments?: AttachmentInfo[] })[]
    slackBinding?: {
      channelId: string
      activeThreadTs: string | null
      sourceUrl: string | null
      installation: { slackTeamId: string }
    } | null
  },
) => ({
  ...toTaskSummary(task),
  baseBranch: task.baseBranch,
  repos: taskRepos(task),
  sandboxCredentialId: task.sandboxCredentialId,
  agentCredentialId: task.agentCredentialId,
  model: task.model,
  effort: task.effort,
  environmentId: task.environmentId,
  size: task.size,
  os: (task.os ?? 'linux') as SandboxOs,
  sandbox: task.sandbox ? toSandboxDto(task.sandbox) : null,
  /** What its page had open. */
  layout: toLayoutDto(task.layout),
  slackOrigin: task.slackBinding
    ? {
        url:
          task.slackBinding.sourceUrl ??
          `https://slack.com/app_redirect?team=${task.slackBinding.installation.slackTeamId}&channel=${task.slackBinding.channelId}`,
        connected: task.slackBinding.activeThreadTs !== null,
      }
    : null,
  chats: task.chats.map(toChatDto),
  messages: task.messages.map(toMessageDto),
})

/**
 * Pinned first (in the order they were pinned), then most recent. With a limit, pinned and running
 * tasks all come back and the limit counts only the rest, so a page never hides one of them. With
 * environments, only the tasks that run in one of them.
 */
export const listTasks = async (userId: string, options: { archived: boolean; limit?: number; environmentIds?: string[] }) => {
  const where = {
    userId,
    archivedAt: options.archived ? { not: null } : null,
    ...(options.environmentIds?.length && { environmentId: { in: options.environmentIds } }),
  }
  const orderBy = [{ pinnedAt: { sort: 'asc' as const, nulls: 'last' as const } }, { updatedAt: 'desc' as const }]
  const include = { chats: { select: { agentCredentialId: true } }, sandbox: { select: { repos: true, repoPath: true } } }
  if (!options.limit) return prisma.task.findMany({ where, orderBy, include, take: 200 })
  const always = { OR: [{ pinnedAt: { not: null } }, { status: 'RUNNING' as const }] }
  const [kept, rest] = await Promise.all([
    prisma.task.findMany({ where: { ...where, ...always }, orderBy, include, take: 200 }),
    prisma.task.findMany({ where: { ...where, NOT: always }, orderBy, include, take: options.limit }),
  ])
  return [...kept, ...rest]
}

const findTask = async (userId: string, id: string) => {
  const task = await prisma.task.findFirst({ where: { id, userId } })
  if (!task) throw notFoundError('Task not found.')
  return task
}

const ATTACHMENT_INFO = { id: true, name: true, mime: true, size: true } as const

/** A file sent with one of the user's prompts: its type and bytes. */
export const getAttachment = async (userId: string, taskId: string, attachmentId: string) => {
  const file = await prisma.taskAttachment.findFirst({
    where: { id: attachmentId, message: { taskId, task: { userId } } },
    select: { name: true, mime: true, data: true },
  })
  if (!file) throw notFoundError('File not found.')
  return file
}

/** What a task is read with: its sandbox, chats and messages (with their files' details). */
const TASK_INCLUDE = {
  sandbox: true,
  layout: true,
  slackBinding: {
    select: { channelId: true, activeThreadTs: true, sourceUrl: true, installation: { select: { slackTeamId: true } } },
  },
  chats: { orderBy: { number: 'asc' } },
  messages: { orderBy: { createdAt: 'asc' }, include: { attachments: { select: ATTACHMENT_INFO, orderBy: { createdAt: 'asc' } } } },
} satisfies Prisma.TaskInclude

export const getTask = async (userId: string, id: string) => {
  const task = await prisma.task.findFirst({ where: { id, userId }, include: TASK_INCLUDE })
  if (!task) throw notFoundError('Task not found.')
  return task
}

/** First valid credential of a kind, for when the client doesn't pick one. */
const defaultCredential = async (userId: string, kind: 'SANDBOX' | 'AGENT') => {
  const credential = await prisma.providerCredential.findFirst({
    where: { userId, kind, status: 'VALID' },
    orderBy: { createdAt: 'asc' },
  })
  if (!credential) {
    throw conflict(
      kind === 'SANDBOX' ? 'no_sandbox_provider' : 'no_agent',
      kind === 'SANDBOX' ? 'Connect a sandbox provider first.' : 'Connect a coding agent first.',
    )
  }
  return credential.id
}

/** A file sent with a prompt. */
export interface PromptAttachment {
  name: string
  mime: string
  base64: string
}

/** Pictures the agents take as pictures; anything else goes into the sandbox as a file. */
const AGENT_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

/** Where a prompt's other files are put in the sandbox: outside the repos, so git never sees them. */
const uploadDir = (messageId: string) => `/tmp/lunal-uploads/${messageId}`

/** A file name that's safe as one path segment. */
const safeName = (name: string) =>
  name
    .replace(/[/\\\0]/g, '_')
    .replace(/^\.+/, '_')
    .slice(0, 200) || 'file'

/** A file sent before, to send again. One stored before mimes were checked goes as plain bytes. */
export const reusedAttachment = (file: { name: string; mime: string; data: Uint8Array }): PromptAttachment => ({
  name: file.name,
  mime: contentTypeFor(file.mime),
  base64: Buffer.from(file.data).toString('base64'),
})

const attachmentRows = (attachments: PromptAttachment[] | undefined) =>
  attachments?.length
    ? {
        attachments: {
          create: attachments.map((file) => {
            const data = Buffer.from(file.base64, 'base64')
            return { name: file.name, mime: file.mime || 'application/octet-stream', size: data.length, data }
          }),
        },
      }
    : {}

export interface CreateTaskRequest {
  /** Where to run: the repo and its setup come from it. Or a bare repo, set up by nothing. */
  environmentId?: string
  repo?: string
  branch?: string
  size?: MachineSize
  os?: SandboxOs
  effort?: string
  prompt: string
  sandboxCredentialId?: string
  agentCredentialId?: string
  model?: string
  access?: AccessMode
  attachments?: PromptAttachment[]
  slackContext?: SlackMessageContext
  /** Picked by the client, so it can open the task's page before this returns. */
  id?: string
}

/** What a new task runs on and in: the picks, checked, with the defaults where there's none. */
const resolvePicks = async (userId: string, input: Omit<CreateTaskRequest, 'prompt'>, user?: LicenseFields) => {
  // The checks don't depend on each other: one wait, not five.
  const [, sandboxCredentialId, agentCredentialId, environment] = await Promise.all([
    requireLicense(userId, user),
    input.sandboxCredentialId
      ? getCredential(userId, input.sandboxCredentialId, 'SANDBOX').then((c) => c.id)
      : defaultCredential(userId, 'SANDBOX'),
    input.agentCredentialId
      ? getCredential(userId, input.agentCredentialId, 'AGENT').then((c) => c.id)
      : defaultCredential(userId, 'AGENT'),
    input.environmentId ? getEnvironment(userId, input.environmentId) : null,
  ])
  const repos: RepoRef[] = environment
    ? environmentRepos(environment)
    : input.repo
      ? [{ fullName: input.repo, baseBranch: input.branch || null }]
      : []
  // A branch given with an environment applies to its first repo.
  if (environment && input.branch && repos[0]) repos[0] = { ...repos[0], baseBranch: input.branch }
  return { sandboxCredentialId, agentCredentialId, environment, repos }
}

/**
 * Someone is typing a new task with these picks: its sandbox is got ready
 * meanwhile (warm-sandboxes.ts), unless they've turned that off. Whether it is.
 */
export const prepareTask = async (
  userId: string,
  input: Omit<CreateTaskRequest, 'prompt'>,
  user: LicenseFields & { prepareAhead: boolean },
) => {
  if (!user.prepareAhead) return false
  const { sandboxCredentialId, agentCredentialId, environment, repos } = await resolvePicks(userId, input, user)
  if (!environment) return false
  const picks = { credentialId: sandboxCredentialId, size: input.size ?? null, os: input.os ?? null, environment, repos }
  return warmUp(userId, picks, agentCredentialId)
}

export const createTask = async (
  userId: string,
  input: CreateTaskRequest,
  user?: LicenseFields,
  options?: {
    preflight?: (repos: RepoRef[]) => Promise<void>
    bind?: (tx: Prisma.TransactionClient, taskId: string, chatId: string) => Promise<void>
  },
) => {
  const arrived = Date.now()
  const { sandboxCredentialId, agentCredentialId, environment, repos } = await resolvePicks(userId, input, user)
  // An environment without repos: the task starts in an empty project.
  if (!repos.length && !environment) throw badRequest('no_environment', 'Pick an environment.')
  // Now, not when its sandbox starts: an OS the provider doesn't run, or an account that can't run Lunal's
  // sandboxes (Daytona's lower tiers), would only fail later, in the background, after a VM was made.
  await checkSandboxKey(userId, sandboxCredentialId, input.os)
  await options?.preflight?.(repos)

  // The task, its first chat, the prompt and the "Starting" reply, written at once and already running.
  const taskId = input.id ?? newId()
  const chatId = newId()
  const promptId = newId()
  const replyId = newId()
  const now = Date.now()
  const insert = (db: Pick<Prisma.TransactionClient, 'task'>) =>
    db.task.create({
      data: {
        id: taskId,
        userId,
        title: titleFrom(input.prompt),
        status: 'RUNNING',
        repoFullName: repos[0]?.fullName ?? '',
        baseBranch: repos[0]?.baseBranch ?? null,
        repos: repos as unknown as Prisma.InputJsonValue,
        environmentId: environment?.id ?? null,
        size: input.size ?? null,
        os: input.os && input.os !== 'linux' ? input.os : null,
        sandboxCredentialId,
        agentCredentialId,
        model: input.model || null,
        effort: input.effort || null,
        chats: {
          create: {
            id: chatId,
            number: 0,
            status: 'RUNNING',
            messages: {
              create: [
                // The reply a millisecond later, so the two always list in order.
                {
                  id: promptId,
                  taskId,
                  role: 'USER',
                  content: input.prompt,
                  ...(input.slackContext && { slackContext: { ...input.slackContext } }),
                  createdAt: new Date(now),
                  ...attachmentRows(input.attachments),
                },
                { id: replyId, taskId, role: 'AGENT', status: 'RUNNING', phase: 'Starting', createdAt: new Date(now + 1) },
              ],
            },
          },
        },
      },
      include: TASK_INCLUDE,
    })
  const bind = options?.bind
  const task = await (
    bind
      ? prisma.$transaction(async (tx) => {
          const created = await insert(tx)
          await bind(tx, taskId, chatId)
          return created
        })
      : insert(prisma)
  ).catch((error: unknown) => {
    if ((error as { code?: string })?.code === 'P2002') throw conflict('task_exists', 'That task already exists.')
    throw error
  })
  timeStart(replyId, arrived)
  timeMark(replyId, 'saved')
  void runSetup(
    userId,
    taskId,
    chatId,
    replyId,
    { id: promptId, content: input.prompt, slackContext: input.slackContext },
    input.access ?? 'full',
  )
  return task
}

/** The chat's status, if it's the user's: RUNNING while its agent works or is being readied. */
export const chatStatus = async (userId: string, taskId: string, chatId: string) => {
  const chat = await prisma.taskChat.findFirst({ where: { id: chatId, taskId, task: { userId } }, select: { status: true } })
  if (!chat) throw notFoundError('Chat not found.')
  return chat.status
}

const findChat = async (taskId: string, chatId?: string) => {
  const chat = await prisma.taskChat.findFirst({
    where: { taskId, ...(chatId && { id: chatId }) },
    orderBy: { number: 'asc' },
  })
  if (!chat) throw notFoundError('Chat not found.')
  return chat
}

export const sendMessage = async (
  userId: string,
  taskId: string,
  input: {
    prompt: string
    model?: string
    effort?: string
    chatId?: string
    access?: AccessMode
    agentCredentialId?: string
    attachments?: PromptAttachment[]
    slackContext?: SlackMessageContext
    /** Files already sent in this task to send again (an edited message keeps its pictures). */
    reuseAttachments?: string[]
    /** Picked by the client for a message that steers a running chat, so it can find it in the run. */
    steerId?: string
    /** Sent to a running chat: cuts short what its agent is doing, instead of waiting for its next step. */
    now?: boolean
  },
  user?: LicenseFields,
) => {
  const arrived = Date.now()
  // Together, one wait. Without a chat, the task's first one.
  const [, task, chat] = await Promise.all([requireLicense(userId, user), findTask(userId, taskId), findChat(taskId, input.chatId)])
  if (task.archivedAt) throw conflict('task_archived', 'Unarchive this task to continue it.')
  // A chat picks its harness with its first message. After that only its key (account) can change, for the same agent.
  let agentCredentialId = chat.agentCredentialId
  let keepSession = true
  const currentId = chat.agentCredentialId ?? task.agentCredentialId
  if (input.agentCredentialId && input.agentCredentialId !== currentId) {
    const [next, current, started] = await Promise.all([
      getCredential(userId, input.agentCredentialId, 'AGENT'),
      prisma.providerCredential.findFirst({ where: { id: currentId, userId } }),
      prisma.taskMessage.count({ where: { chatId: chat.id } }),
    ])
    if (started) {
      if (current && current.provider !== next.provider)
        throw conflict('harness_fixed', 'This chat already runs with another agent. Open a new chat to switch.')
      if (chat.status === 'RUNNING') throw conflict('chat_running', 'Wait for the agent to finish before switching accounts.')
      // A key that's a login keeps the agent's sessions in its own folder, out of the other key's sight: the
      // agent starts a new session then, and gets the conversation so far with the prompt (runSetup).
      keepSession = !!current && !agentSetup(current).login && !agentSetup(next).login
    }
    agentCredentialId = input.agentCredentialId
  }
  // The model and effort are the chat's; the task's follow its own harness, as the default for new chats.
  const ownHarness = !agentCredentialId || agentCredentialId === task.agentCredentialId
  // Only what's different is written: mostly nothing, and then nothing's waited for.
  const picked = (now: { model: string | null; effort: string | null }) => ({
    ...(input.model !== undefined && (input.model || null) !== now.model && { model: input.model || null }),
    ...(input.effort !== undefined && (input.effort || null) !== now.effort && { effort: input.effort || null }),
  })
  const chatKey = ownHarness ? null : agentCredentialId
  const chatChanges = {
    ...(chatKey !== chat.agentCredentialId && { agentCredentialId: chatKey }),
    ...(!keepSession && { agentSessionId: null }),
    ...picked(chat),
  }
  const taskChanges = ownHarness ? picked(task) : {}
  const [reused] = await Promise.all([
    input.reuseAttachments?.length
      ? prisma.taskAttachment.findMany({
          where: { id: { in: input.reuseAttachments }, message: { taskId, task: { userId } } },
          orderBy: { createdAt: 'asc' },
          select: { name: true, mime: true, data: true },
        })
      : [],
    Object.keys(chatChanges).length ? prisma.taskChat.update({ where: { id: chat.id }, data: chatChanges }) : null,
    Object.keys(taskChanges).length ? prisma.task.update({ where: { id: taskId }, data: taskChanges }) : null,
  ])
  const files = [...reused.map(reusedAttachment), ...(input.attachments ?? [])]
  if (files.length > 10) throw badRequest('too_many_files', 'Up to 10 files at a time.')
  const steered = await startRun(userId, taskId, chat.id, {
    prompt: input.prompt,
    slackContext: input.slackContext,
    access: input.access ?? 'full',
    attachments: files.length ? files : undefined,
    steerId: input.steerId,
    now: input.now,
    known: keepSession && !!chat.agentSessionId,
    arrived,
  })
  // A new run just moved its task to the top of the list; a steer does too.
  const current = steered
    ? await prisma.task.update({ where: { id: taskId }, data: { updatedAt: new Date() }, include: TASK_INCLUDE })
    : await getTask(userId, taskId)
  return { task: current, steered }
}

/**
 * The task is RUNNING while any of its chats is; otherwise it takes the status
 * the chat that just finished ended with. One statement, so two chats ending
 * at once can't leave it RUNNING.
 */
const settleTask = (taskId: string, ended: TaskStatus) =>
  prisma.$executeRaw`
    UPDATE "Task" SET "status" = CASE
      WHEN EXISTS (SELECT 1 FROM "TaskChat" WHERE "taskId" = ${taskId} AND "status" = 'RUNNING') THEN 'RUNNING'::"TaskStatus"
      ELSE ${ended}::"TaskStatus" END
    WHERE "id" = ${taskId}`

/** A message on its way to a chat's agent. */
interface Sending {
  prompt: string
  slackContext?: SlackMessageContext
  access: AccessMode
  attachments?: PromptAttachment[]
  steerId?: string
  now?: boolean
  /** The agent has the chat already: it just thinks, where a first message starts things. */
  known: boolean
  /** When it reached this server. */
  arrived: number
}

/**
 * Claims the chat, records the prompt and a placeholder reply, and gets the
 * sandbox ready in the background. While the chat is still running, the
 * prompt steers that run instead: the agent takes it in as it works. A run
 * that ended as it came takes it as a new run, as if it had been idle.
 * Whether it steered.
 */
const startRun = async (userId: string, taskId: string, chatId: string, sending: Sending): Promise<boolean> => {
  const { steerId = crypto.randomUUID() } = sending
  // Its agent is at work, as far as this server sees: straight to it, with nothing to look up first.
  const live = liveRunForChat(chatId)
  if (live?.started && !live.ended && (await steerRun(userId, chatId, live.messageId, steerId, sending)) !== 'ended') return true
  for (let attempt = 0; ; attempt++) {
    const { count } = await prisma.taskChat.updateMany({
      where: { id: chatId, taskId, task: { userId }, status: { not: 'RUNNING' } },
      data: { status: 'RUNNING' },
    })
    if (count) {
      await beginRun(userId, taskId, chatId, sending)
      return false
    }
    // The chat is running: its reply takes the prompt in. (Not there yet for a moment, while it's written.)
    const reply = await prisma.taskMessage.findFirst({
      where: { chatId, role: 'AGENT', status: 'RUNNING' },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    })
    if (reply && (await steerRun(userId, chatId, reply.id, steerId, sending)) !== 'ended') return true
    if (attempt >= 100) throw conflict('chat_running', 'The agent is finishing up. Send it again in a moment.')
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

/** Gives the chat's running reply the user's message. Its files are kept on the reply, and shown in its run. */
const steerRun = async (
  userId: string,
  chatId: string,
  replyId: string,
  steerId: string,
  { prompt, attachments, now, slackContext }: Sending,
) => {
  const saved = attachments?.length
    ? await prisma.$transaction(
        attachments.map((file) => {
          const data = Buffer.from(file.base64, 'base64')
          return prisma.taskAttachment.create({
            data: { messageId: replyId, name: file.name, mime: file.mime || 'application/octet-stream', size: data.length, data },
            select: { id: true, name: true, mime: true, size: true },
          })
        }),
      )
    : []
  const forget = () => (saved.length ? prisma.taskAttachment.deleteMany({ where: { id: { in: saved.map((file) => file.id) } } }) : null)
  const outcome = await steerChat(chatId, replyId, {
    steerId,
    now,
    shown: { text: prompt, ...(saved.length && { files: saved }), ...(slackContext && { slackContext }) },
    parts: async (sandboxId): Promise<PromptPart[]> => {
      const { images, paths } = saved.length
        ? await promptFiles(userId, sandboxId, { id: { in: saved.map((file) => file.id) } }, steerId)
        : { images: [], paths: [] }
      const framed = promptWithSlackContext(prompt, slackContext)
      const text = paths.length ? `${framed}\n\nAttached files:\n${paths.map((path) => `- ${path}`).join('\n')}` : framed
      return [{ kind: 'text', text }, ...images.map((image) => ({ kind: 'image' as const, ...image }))]
    },
  }).catch(async (error: unknown) => {
    await forget()
    throw error
  })
  // Not taken: its files go with the new run's prompt instead.
  if (outcome === 'ended') await forget()
  return outcome
}

/**
 * For a chat already claimed (RUNNING): saves the prompt and the placeholder
 * reply, with the run set up meanwhile instead of afterwards. The agent only
 * gets the prompt once it's saved.
 */
const beginRun = async (
  userId: string,
  taskId: string,
  chatId: string,
  { prompt, access, attachments, known, arrived, slackContext }: Sending,
) => {
  const promptId = newId()
  const replyId = newId()
  const phase = known ? 'Thinking' : 'Starting'
  timeStart(replyId, arrived)
  const now = Date.now()
  const saved = Promise.all([
    prisma.taskMessage.create({
      data: {
        id: promptId,
        taskId,
        chatId,
        role: 'USER',
        content: prompt,
        ...(slackContext && { slackContext: { ...slackContext } }),
        createdAt: new Date(now),
        ...attachmentRows(attachments),
      },
      select: { id: true },
    }),
    // A millisecond later, so the two always list in order.
    prisma.taskMessage.create({
      data: { id: replyId, taskId, chatId, role: 'AGENT', status: 'RUNNING', phase, createdAt: new Date(now + 1) },
      select: { id: true },
    }),
    prisma.task.update({ where: { id: taskId }, data: { status: 'RUNNING' }, select: { id: true } }),
  ]).then(() => timeMark(replyId, 'saved'))
  const setup = runSetup(userId, taskId, chatId, replyId, { id: promptId, content: prompt, slackContext }, access, {
    saved,
    phase,
    files: !!attachments?.length,
  })
  await saved.catch(async (error: unknown) => {
    // Without its messages there's no run: the chat is let go, for the next try.
    await setup
    await prisma.taskChat.updateMany({ where: { id: chatId, status: 'RUNNING' }, data: { status: 'FAILED' } }).catch(() => {})
    await settleTask(taskId, 'FAILED').catch(() => {})
    throw error
  })
  refreshSlackThreadCard(taskId, chatId)
}

/** Replies stopped before their agent started: their setup carries on, but nothing more is written or run. */
const stoppedSetups = new Set<string>()

/**
 * Runs `fn` for one task at a time: chats starting together share one sandbox
 * setup instead of each creating a sandbox.
 */
const setupQueue = new Map<string, Promise<unknown>>()
const oneAtATime = <T>(taskId: string, fn: () => Promise<T>): Promise<T> => {
  const previous = setupQueue.get(taskId) ?? Promise.resolve()
  const next = previous.catch(() => {}).then(fn)
  setupQueue.set(taskId, next)
  void next
    .catch(() => {})
    .finally(() => {
      if (setupQueue.get(taskId) === next) setupQueue.delete(taskId)
    })
  return next
}

const setPhase = async (messageId: string, phase: string) => {
  if (stoppedSetups.has(messageId)) return
  await prisma.taskMessage.update({ where: { id: messageId }, data: { phase } })
}

/** The task's live sandbox, made if it has none or the provider discarded the old one. */
/** Says what setup is doing: on the message being answered, or nowhere when nobody's waiting on one. */
type Phase = (phase: string) => Promise<unknown>
interface ReadyOptions {
  /** Notes a setup step as done, for the message's timing line. */
  mark?: (step: string) => void
  /** The agent about to run there: installed beside the rest, not after it. */
  agentCredentialId?: string
}

const ensureSandbox = async (userId: string, task: Task & { sandbox?: Sandbox | null }, phase: Phase): Promise<Sandbox> => {
  if (task.sandboxId) {
    // Its daemon is connected: it's up, without asking the provider (a slow call on every message).
    if (daemonStatus(task.sandboxId).connected) {
      const live = task.sandbox ?? (await prisma.sandbox.findUnique({ where: { id: task.sandboxId } }))
      if (live?.status === 'RUNNING') return live
    }
    const current = await refreshSandbox(userId, task.sandboxId).catch((error: unknown) => {
      // The provider no longer knows it: replace it.
      if (error instanceof HttpError && (error.code === 'sandbox_gone' || error.status === 404)) return null
      throw error
    })
    if (current && (current.status === 'RUNNING' || current.status === 'STOPPED')) return current
  }

  const environment = task.environmentId ? await prisma.environment.findUnique({ where: { id: task.environmentId } }) : null
  // A new task: the one got ready while it was typed, if there is one.
  if (environment && !task.sandboxId && !task.snapshotId) {
    const picks = { credentialId: task.sandboxCredentialId, size: task.size, os: task.os, environment, repos: taskRepos(task) }
    const branchFor = environment.newBranchPerTask ? ((await firstMessage(task.id)) ?? '') : undefined
    const taken = await takeWarm(userId, task.id, picks, phase, branchFor)
    if (taken) return taken
  }

  await phase('Starting sandbox')
  const sandbox = await startSandbox(userId, {
    credentialId: task.sandboxCredentialId,
    size: task.size,
    os: task.os,
    environment,
    repos: taskRepos(task),
    plain: !!task.snapshotId,
  })
  // The saved work (snapshotId) stays until it's restored into this one.
  await prisma.task.update({ where: { id: task.id }, data: { sandboxId: sandbox.id } })
  return sandbox
}

/**
 * Gets the task's repos into a fresh sandbox: its saved work when the last
 * sandbox was deleted unused, so the agent picks up where it left off; else
 * new clones (or an empty project), and the agent starts its sessions over.
 */
const prepareWork = async (userId: string, task: Task, sandbox: Sandbox, phase: Phase) => {
  const ready = await getWorkReady(userId, task, sandbox, phase)
  const environment = task.environmentId ? await prisma.environment.findUnique({ where: { id: task.environmentId } }) : null
  await writeEnvFiles(userId, ready, environment)
  return ready
}

const getWorkReady = async (userId: string, task: Task, sandbox: Sandbox, phase: Phase) => {
  const repos = taskRepos(task)
  if (task.snapshotId && snapshotsEnabled) {
    await phase('Restoring your work')
    try {
      const restored = await restoreSnapshot(userId, task, sandbox.id, task.snapshotId)
      await prisma.$transaction([
        prisma.task.update({ where: { id: task.id }, data: { snapshotId: null } }),
        ...Object.entries(restored.agentSessions).map(([chatId, agentSessionId]) =>
          prisma.taskChat.updateMany({ where: { id: chatId, taskId: task.id }, data: { agentSessionId } }),
        ),
      ])
      return restored.sandbox
    } catch (error) {
      // An empty project is only in its save: starting over would look like it was lost, and the next save would replace it.
      if (!repos.length) {
        console.error('[task] project restore failed', task.id, error instanceof HttpError ? error.message : error)
        throw new HttpError(502, 'restore_failed', 'Couldn’t bring your project back. It’s still saved: send a message to try again.')
      }
      // The save is kept: nothing is lost, and the task carries on from fresh clones.
      console.error('[task] restore failed, cloning instead', task.id, error instanceof HttpError ? error.message : error)
    }
  }
  // A fresh sandbox has none of the agent's sessions.
  await prisma.taskChat.updateMany({ where: { taskId: task.id }, data: { agentSessionId: null } })
  // On the base branch itself, unless its environment gives each task a branch (named from what it was first asked).
  const environment = task.environmentId
    ? await prisma.environment.findUnique({ where: { id: task.environmentId }, select: { newBranchPerTask: true } })
    : null
  return cloneWork(
    userId,
    sandbox,
    repos,
    phase,
    environment?.newBranchPerTask ? { firstMessage: await firstMessage(task.id) } : { onBase: true },
  )
}

/** What the task was first asked, for its branch's name. */
const firstMessage = async (taskId: string) => {
  const first = await prisma.taskMessage.findFirst({
    where: { taskId, role: 'USER' },
    orderBy: { createdAt: 'asc' },
    select: { content: true },
  })
  return first?.content
}

/**
 * The prompt's files, ready for the agent: pictures as pictures, the rest
 * written into the sandbox and named after the prompt's text.
 */
const promptFiles = async (userId: string, sandboxId: string, which: Prisma.TaskAttachmentWhereInput, folder: string) => {
  const files = await prisma.taskAttachment.findMany({ where: which, orderBy: { createdAt: 'asc' } })
  const images: { mime: string; base64: string }[] = []
  const paths: string[] = []
  const taken = new Set<string>()
  for (const file of files) {
    if (AGENT_IMAGE_TYPES.has(file.mime)) {
      images.push({ mime: file.mime, base64: Buffer.from(file.data).toString('base64') })
      continue
    }
    let name = safeName(file.name)
    for (let n = 1; taken.has(name); n++) name = `${n}-${safeName(file.name)}`
    taken.add(name)
    const path = `${uploadDir(folder)}/${name}`
    await callSandbox(userId, sandboxId, 'fs.write', { path, base64: Buffer.from(file.data).toString('base64') }, { timeoutMs: 60_000 })
    paths.push(path)
  }
  return { images, paths }
}

/**
 * The chat's prompts the agent never got: ones whose reply failed before the agent
 * started (no run at all: the sandbox or daemon didn't come up), since the agent last
 * got one. Oldest first. A reply stopped by hand ends DONE, so it isn't one of them.
 */
const missedPrompts = async (chatId: string, before: string) => {
  // The agent got the prompt before its last run: what came earlier is in its session. Only what's after is read.
  const reached = await prisma.taskMessage.findFirst({
    where: { chatId, role: 'AGENT', run: { not: Prisma.DbNull } },
    orderBy: { createdAt: 'desc' },
    select: { createdAt: true },
  })
  const messages = await prisma.taskMessage.findMany({
    where: { chatId, ...(reached && { createdAt: { gt: reached.createdAt } }) },
    orderBy: { createdAt: 'asc' },
    select: { id: true, role: true, status: true, content: true, slackContext: true },
  })
  const missed: { id: string; content: string }[] = []
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i]!
    if (message.id === before) break
    if (message.role === 'AGENT') continue
    // Its reply has no run (every reply since the last run hasn't): it failed before the agent started.
    const reply = messages[i + 1]
    if (reply?.role === 'AGENT' && reply.status === 'FAILED')
      missed.push({
        id: message.id,
        content: promptWithSlackContext(message.content, message.slackContext as unknown as SlackMessageContext | null),
      })
  }
  return missed
}

/**
 * The task's sandbox if it's ready to work in as it is: running, its daemon
 * connected, its work in place, its .env files as the environment has them now
 * and the environment's scripts run. Database
 * reads only. Else null, and readyTaskSandbox does what's missing.
 */
const readySandbox = async (userId: string, taskId: string) => {
  const task = await prisma.task.findFirst({ where: { id: taskId, userId }, select: { sandbox: true, environment: true } })
  const sandbox = task?.sandbox
  if (!sandbox || sandbox.status !== 'RUNNING' || !daemonStatus(sandbox.id).connected || !sandboxRepos(sandbox).length) return null
  return envFilesCurrent(sandbox, task.environment) && environmentScriptsDone(sandbox, task.environment) ? sandbox : null
}

/** Who hears what a task's setup is doing: everyone waiting on it, not only the one it began for. */
const hearing = new Map<string, { phase: string | null; tell: Set<Phase> }>()

/** Joins the task's setup: hears where it is, and what it does next. `phase` tells everyone who joined. */
const hearPhases = (taskId: string, waiting: Phase) => {
  let joined = hearing.get(taskId)
  if (!joined) hearing.set(taskId, (joined = { phase: null, tell: new Set() }))
  const group = joined
  group.tell.add(waiting)
  // Only the one it's for can fail it.
  const tell = (one: Phase, phase: string) => (one === waiting ? one(phase) : one(phase).catch(() => {}))
  if (group.phase) void waiting(group.phase).catch(() => {})
  return {
    phase: async (phase: string) => {
      group.phase = phase
      await Promise.all([...group.tell].map((one) => tell(one, phase)))
    },
    leave: () => {
      group.phase = null
      group.tell.delete(waiting)
      if (!group.tell.size) hearing.delete(taskId)
    },
  }
}

/**
 * Gets the task's sandbox ready to work in: made (or woken) if needed, its
 * work restored or cloned, git signed in, the environment's scripts run, and
 * what was running brought back. What doesn't need something before it goes
 * side by side. One at a time per task.
 */
const readyTaskSandbox = (userId: string, taskId: string, waiting: Phase, { mark = () => {}, agentCredentialId }: ReadyOptions = {}) => {
  const { phase, leave } = hearPhases(taskId, waiting)
  return oneAtATime(taskId, async () => {
    // Read inside the queue: a chat set up just before may have made the sandbox. One query for all three.
    const task = await prisma.task.findFirst({ where: { id: taskId, userId }, include: { sandbox: true, environment: true } })
    if (!task) throw notFoundError('Task not found.')
    const sandbox = await ensureSandbox(userId, task, phase)
    mark('created')
    // Only said when it isn't connected already (a follow-up's sandbox usually is).
    if (!daemonStatus(sandbox.id).connected) await phase('Connecting to the sandbox')
    await ensureDaemon(userId, sandbox.id)
    mark('daemon')
    // Not waited for here: the run waits for what's left of it once the rest is ready.
    if (agentCredentialId) void installAgentAhead(userId, sandbox, agentCredentialId)
    // A sandbox new to the task: its work comes back (or is cloned), and then its terminals.
    const fresh = !sandboxRepos(sandbox).length
    const [ready] = await Promise.all([
      fresh ? prepareWork(userId, task, sandbox, phase) : sandbox,
      // git logs in to GitHub by itself here (for a push from the terminal or by the agent).
      ensureGitLogin(userId, sandbox),
    ])
    mark('repos')
    const environment = task.environment
    // Variables changed since its .env files were written.
    if (!fresh) await updateEnvFiles(userId, ready, environment)
    // The environment's setup and update scripts, unless they've already run here as they are now. Not
    // waited for where the environment has its agent start meanwhile.
    if (environment?.startDuringSetup && agentCredentialId) await startEnvironmentScripts(userId, ready, environment)
    else await runEnvironmentScripts(userId, ready, environment, phase)
    mark('scripts')
    // What was running before: the saved terminals, then the start scripts (dev servers). In the
    // background: the agent doesn't wait for them, and they never fail the run.
    void (async () => {
      await scriptsSettled(ready.id)
      if (fresh) await reopenTerminals(userId, taskId, ready).catch((error: unknown) => console.warn('[task] terminals', taskId, error))
      if (!environmentScriptsDone(ready, environment)) return
      // The setup works: saved for the next task, unless it is already.
      if (sandbox.id !== task.sandboxId && environment) {
        void refreshSavedMachine(
          environment,
          { credentialId: task.sandboxCredentialId, size: task.size, os: task.os },
          agentCredentialId ?? task.agentCredentialId,
        )
      }
      await runStartScripts(userId, taskId, ready, environment).catch((error: unknown) =>
        console.warn('[task] start scripts', taskId, error),
      )
    })()
    return ready
  }).finally(leave)
}

/** Sandboxes being brought back for the panels or a message being typed, by task: one at a time, shared by whoever asks. */
const waking = new Map<string, Promise<Sandbox>>()
/** A wake that failed, kept a minute so the panels asking again get its reason instead of starting another. */
const wakeFailed = new Map<string, { error: unknown; at: number }>()
const WAKE_FAILED_MS = 60_000

/** Brings the task's sandbox back, or joins whoever is. Throws at once if that failed within the last minute. */
const wakeSandbox = (userId: string, taskId: string, agentCredentialId?: string) => {
  const current = waking.get(taskId)
  if (current) return current
  const failed = wakeFailed.get(taskId)
  if (failed && Date.now() - failed.at < WAKE_FAILED_MS) {
    throw failed.error instanceof HttpError
      ? failed.error
      : conflict('sandbox_wake_failed', 'Couldn’t start your sandbox. Send a message to try again.')
  }
  // Queued behind a message's setup that may be bringing it back already: then it's just there.
  const wake = readyTaskSandbox(userId, taskId, async () => {}, { agentCredentialId }).finally(() => waking.delete(taskId))
  waking.set(taskId, wake)
  wake.then(
    () => wakeFailed.delete(taskId),
    (error: unknown) => {
      wakeFailed.set(taskId, { error, at: Date.now() })
      console.warn('[task] wake failed', taskId, error instanceof HttpError ? error.message : error)
    },
  )
  return wake
}

/**
 * Someone is typing a message in one of the task's chats: its sandbox is
 * brought back if it's asleep or gone, and the chat's agent started, for the
 * message to find both up. Unless they've turned getting ready ahead off, or
 * there's nothing to get ready. Whether it is.
 */
export const prepareMessage = async (
  userId: string,
  taskId: string,
  input: { chatId?: string; model?: string; effort?: string; access?: AccessMode; agentCredentialId?: string },
  user: LicenseFields & { prepareAhead: boolean },
) => {
  if (!user.prepareAhead) return false
  const [, task, chat, up] = await Promise.all([
    requireLicense(userId, user),
    findTask(userId, taskId),
    findChat(taskId, input.chatId),
    readySandbox(userId, taskId),
  ])
  if (task.archivedAt || chat.status === 'RUNNING') return false
  // Never had one (its first message failed): the next message makes it.
  if (!task.sandboxId && !task.snapshotId) return false
  // A Mac is billed by the day: only a message starts one.
  if (!up && task.os && task.os !== 'linux') return false

  const agentCredentialId = input.agentCredentialId ?? chat.agentCredentialId ?? task.agentCredentialId
  // Another key for a chat that has begun may mean a new session (sendMessage): left to the message.
  const sameKey = agentCredentialId === (chat.agentCredentialId ?? task.agentCredentialId)
  const ownHarness = agentCredentialId === task.agentCredentialId
  const pick = (typed: string | undefined, own: string | null, tasks: string | null) =>
    typed !== undefined && typed !== '' ? typed : typed === '' ? null : ownHarness ? (own ?? tasks) : own
  const ready = up ? Promise.resolve(up) : wakeSandbox(userId, taskId, agentCredentialId)
  void ready
    .then(async (sandbox) => {
      if (!sameKey && chat.agentSessionId) return
      // Read again after a wake: a replaced sandbox has the session it was saved with, or none.
      const { agentSessionId } = up ? chat : await findChat(taskId, chat.id)
      await warmAgent({
        userId,
        chatId: chat.id,
        sandbox,
        cwd: sandbox.repoPath ?? '/home/user',
        agentCredentialId,
        sessionId: agentSessionId,
        model: pick(input.model, chat.model, task.model),
        effort: pick(input.effort, chat.effort, task.effort),
        access: input.access ?? 'full',
      })
    })
    .catch(() => {})
  return true
}

/**
 * For the file tree, git, the terminal, the desktop and previews: the task's
 * sandbox, brought back if Lunal saved and removed it while idle (or the
 * provider ended it), exactly as a message would, minus the agent. A paused
 * one is left for the caller's own call to wake. Throws for a task that has
 * never had a sandbox: its first message makes one.
 *
 * Bringing one back takes a while: with `wait`, this waits for it; without,
 * it starts it and answers `sandbox_waking` at once, for the browser to ask
 * again shortly.
 */
export const taskSandbox = async (userId: string, taskId: string, options: { wait?: boolean } = {}): Promise<Sandbox> => {
  const task = await prisma.task.findFirst({ where: { id: taskId, userId }, include: { sandbox: true } })
  if (!task) throw notFoundError('Task not found.')
  const sandbox = task.sandbox
  if (sandbox && sandbox.status !== 'TERMINATED' && sandbox.status !== 'ERROR') return sandbox
  if (!task.sandboxId && !task.snapshotId) throw conflict('no_sandbox', 'This task has no sandbox yet. Send a message to start one.')
  const wake = wakeSandbox(userId, taskId)
  if (options.wait) return wake
  wake.catch(() => {})
  throw conflict('sandbox_waking', 'Waking your sandbox…')
}

/**
 * Session and prompt for the sandbox actually used. When setUp() replaced the
 * sandbox, re-read the chat so a restored session or the history fallback is
 * decided from the replacement, not from what the chat had before setUp().
 */
export const prepareSend = async (input: {
  used: Sandbox
  quick: Sandbox | null
  chat: TaskChat
  taskId: string
  chatId: string
  messageId: string
  promptMessage: { id: string; content: string; slackContext?: SlackMessageContext }
  missed: { id: string; content: string }[]
}) => {
  const { used, quick, chat, taskId, chatId, messageId, promptMessage, missed } = input
  const sessionId = used === quick ? chat.agentSessionId : (await findChat(taskId, chatId)).agentSessionId
  // No session for a chat that has talked before (its account changed, or its work
  // was cloned afresh): the agent starts a new one, with the conversation so far as text.
  const earlier = sessionId ? undefined : await chatHistory(chatId, [messageId, promptMessage.id, ...missed.map((message) => message.id)])
  const conversation = earlier
    ? `This chat continues a conversation whose earlier session couldn't come along (the account changed, or the sandbox was replaced). Here it is, for context; carry on from it.\n\n<conversation>\n${earlier}\n</conversation>\n\n`
    : ''
  // Earlier messages that never reached the agent (missed) go with this one, so "try again" knows what to try.
  const prompt = promptWithSlackContext(promptMessage.content, promptMessage.slackContext)
  const asked = missed.length
    ? `${conversation}Earlier messages in this chat didn't reach you (the sandbox failed to start), oldest first:\n\n${missed
        .map((message) => `<earlier-message>\n${message.content}\n</earlier-message>`)
        .join('\n\n')}\n\nThe new message:\n\n${prompt}`
    : conversation
      ? `${conversation}The new message:\n\n${prompt}`
      : prompt
  return { sessionId, asked }
}

const runSetup = async (
  userId: string,
  taskId: string,
  chatId: string,
  messageId: string,
  promptMessage: { id: string; content: string; slackContext?: SlackMessageContext },
  access: AccessMode,
  start: {
    /** The prompt and the reply, still being saved. */
    saved?: Promise<unknown>
    /** What the reply says it's doing now. */
    phase?: string
    /** Whether files came with the prompt. */
    files?: boolean
  } = {},
) => {
  const prompt = promptMessage.content
  const startedAt = Date.now()
  let unsaved = false
  start.saved?.catch(() => (unsaved = true))
  let shown = start.phase
  const say = async (phase: string) => {
    if (phase === shown) return
    shown = phase
    await start.saved
    await setPhase(messageId, phase)
  }
  try {
    // Read together: the model and effort may have changed with this message.
    const [task, chat, missed, ready] = await Promise.all([
      findTask(userId, taskId),
      findChat(taskId, chatId),
      missedPrompts(chatId, promptMessage.id),
      readySandbox(userId, taskId),
    ])
    timeMark(messageId, ready ? 'reads(ready)' : 'reads')
    // A follow-up in a sandbox that's up and set up goes straight to the agent; anything else
    // (or that send failing) gets the sandbox ready first, as a first message does.
    const quick = ready && chat.agentSessionId ? ready : null
    const agentCredentialId = chat.agentCredentialId ?? task.agentCredentialId
    const setUp = () =>
      readyTaskSandbox(userId, taskId, say, {
        mark: (step) => timeMark(messageId, step),
        agentCredentialId,
      })
    const model = chat.agentCredentialId ? chat.model : (chat.model ?? task.model)
    // The task's first message: its title is still the prompt's first line, so let the agent name it.
    const autoTitle = titleFrom(prompt)
    const nameTask = !chat.agentSessionId && task.title === autoTitle
    // A chat's first message names it the same way: the prompt's first line now, the agent's title once it comes.
    const nameChat = !chat.title || (!chat.agentSessionId && chat.title === autoTitle)
    if (!chat.title) void prisma.taskChat.update({ where: { id: chatId }, data: { title: autoTitle } }).catch(() => {})
    const nameIt = nameTask || nameChat
    const send = async (sandbox: Sandbox) => {
      // Git sign-in: noted done (a database read), or done now, before the agent could push. (Setup sees to it itself.)
      const signedIn = sandbox === quick ? freshenGitLogin(userId, sandbox.id) : null
      const { sessionId, asked } = await prepareSend({ used: sandbox, quick, chat, taskId, chatId, messageId, promptMessage, missed })
      const withFiles = [...missed, ...(start.files === false ? [] : [promptMessage])]
      return startAgentRun({
        userId,
        taskId,
        chatId,
        messageId,
        sandbox,
        cwd: sandbox.repoPath ?? '/home/user',
        agentCredentialId,
        sessionId,
        // Saved, and their files written into the sandbox, while the agent is readied.
        message: (async () => {
          await Promise.all([start.saved, signedIn])
          const parts = await Promise.all(withFiles.map((sent) => promptFiles(userId, sandbox.id, { messageId: sent.id }, sent.id)))
          const paths = parts.flatMap((part) => part.paths)
          return {
            prompt: [
              asked,
              ...(paths.length ? [`Attached files:\n${paths.map((path) => `- ${path}`).join('\n')}`] : []),
              ...(scriptsUnderWay(sandbox.id) ? [SETUP_NOTE] : []),
            ].join('\n\n'),
            images: parts.flatMap((part) => part.images),
          }
        })(),
        model,
        effort: chat.agentCredentialId ? chat.effort : (chat.effort ?? task.effort),
        access,
        setPhase: say,
        cancelled: () => stoppedSetups.has(messageId),
        onEnd: (outcome) =>
          endRun(
            taskId,
            chatId,
            messageId,
            startedAt,
            outcome.status === 'DONE'
              ? { status: 'DONE', content: outcome.content }
              : { status: 'FAILED', error: outcome.error ?? 'The agent couldn’t finish.', content: outcome.content },
          ),
      })
    }
    let sandbox: Sandbox
    if (quick) {
      sandbox = quick
      await send(quick).catch(async (error: unknown) => {
        if (unsaved || stoppedSetups.has(messageId) || (error instanceof HttpError && error.code === 'agent_install_failed')) throw error
        console.warn('[task] quick send failed, setting up', taskId, error instanceof Error ? error.message : error)
        sandbox = await setUp()
        await send(sandbox)
      })
    } else {
      sandbox = await setUp()
      timeMark(messageId, 'sandbox')
      await send(sandbox)
    }
    if (nameIt) {
      naming.add(taskId)
      const ask = () =>
        titleFromAgent({ userId, sandboxId: sandbox.id, cwd: sandbox.repoPath ?? '/home/user', agentCredentialId, prompt, model })
      // A second try if the first gives nothing; the prompt's first line stays the title if both do.
      void ask()
        .catch((error: unknown) => {
          console.error('[task] naming', taskId, error)
          return null
        })
        .then((title) => title ?? ask())
        // Only where nobody renamed it meanwhile.
        .then(async (title) => {
          if (!title) return
          if (nameTask) await prisma.task.updateMany({ where: { id: taskId, title: autoTitle }, data: { title } })
          if (nameChat) await prisma.taskChat.updateMany({ where: { id: chatId, title: autoTitle }, data: { title } })
        })
        .catch((error: unknown) => console.error('[task] naming', taskId, error))
        .finally(() => naming.delete(taskId))
    }
  } catch (error) {
    timeEnd(messageId, 'failed')
    // Stopped while it was set up: already ended.
    if (stoppedSetups.has(messageId)) return
    if (!(error instanceof HttpError)) console.error('[task]', taskId, error)
    // Outside production the reason is shown too, so it can be fixed without the logs.
    const message =
      error instanceof HttpError
        ? error.message
        : isProduction
          ? 'Something went wrong. Check the server logs.'
          : `Something went wrong: ${errorReason(error)}`
    await endRun(taskId, chatId, messageId, startedAt, { status: 'FAILED', error: message })
  } finally {
    stoppedSetups.delete(messageId)
  }
}

const endRun = (
  taskId: string,
  chatId: string,
  messageId: string,
  startedAt: number,
  outcome: { status: 'DONE'; content: string } | { status: 'FAILED'; error: string; content?: string },
) =>
  prisma
    .$transaction(async (tx) => {
      const changed = await tx.taskMessage.updateMany({
        where: { id: messageId, status: 'RUNNING' },
        data: { ...outcome, phase: null, durationMs: Date.now() - startedAt },
      })
      if (!changed.count) return null
      await tx.taskChat.update({ where: { id: chatId }, data: { status: outcome.status === 'DONE' ? 'IDLE' : 'FAILED' } })
      return tx.taskMessage.findUniqueOrThrow({ where: { id: messageId } })
    })
    .then(async (message) => {
      dropHeldSteers(messageId)
      if (!message) {
        const chat = await prisma.taskChat.findUnique({ where: { id: chatId }, select: { status: true } })
        if (chat?.status !== 'RUNNING') closeAwaiting(chatId)
        return
      }
      closeAwaiting(chatId)
      void notifyRunEnded(message).catch((error: unknown) => console.warn('[push]', error instanceof Error ? error.message : error))
      await settleTask(taskId, outcome.status === 'DONE' ? 'IDLE' : 'FAILED')
      refreshSlackThreadCard(taskId, chatId)
    })
    .catch(() => {
      // The task or chat may have been deleted meanwhile.
      closeAwaiting(chatId)
      dropHeldSteers(messageId)
    })
/**
 * Called once on boot. Agent runs carry on in their sandboxes: they're picked
 * up again from the daemon. Setups a restart cut short are marked failed.
 */
export const recoverInterruptedRuns = async () => {
  const error = 'Interrupted because the server restarted. Send the message again.'
  const running = await prisma.taskMessage.findMany({
    where: { status: 'RUNNING', role: 'AGENT', run: { not: Prisma.DbNull } },
    include: { task: { select: { userId: true, sandboxId: true } } },
  })
  const resumable = running.filter((message) => message.task.sandboxId)
  await prisma.taskMessage.updateMany({
    where: { status: 'RUNNING', role: 'AGENT', id: { notIn: resumable.map((message) => message.id) } },
    data: { status: 'FAILED', phase: null, error },
  })
  const resumedChats = resumable.map((message) => message.chatId)
  await prisma.taskChat.updateMany({ where: { status: 'RUNNING', id: { notIn: resumedChats } }, data: { status: 'FAILED' } })
  await prisma.task.updateMany({ where: { status: 'RUNNING', chats: { none: { status: 'RUNNING' } } }, data: { status: 'FAILED' } })
  for (const message of resumable) {
    const startedAt = message.createdAt.getTime()
    void resumeAgentRun({
      userId: message.task.userId,
      taskId: message.taskId,
      chatId: message.chatId,
      messageId: message.id,
      sandboxId: message.task.sandboxId!,
      startedAt,
      onEnd: (outcome) =>
        endRun(
          message.taskId,
          message.chatId,
          message.id,
          startedAt,
          outcome.status === 'DONE'
            ? { status: 'DONE', content: outcome.content }
            : { status: 'FAILED', error: outcome.error ?? error, content: outcome.content },
        ),
    }).catch(() => endRun(message.taskId, message.chatId, message.id, startedAt, { status: 'FAILED', error }))
  }
}

/** Stops the chat's agent. A chat still getting its sandbox ready finishes that first. */
export const stopChat = async (userId: string, taskId: string, chatId: string, expectedMessageId?: string) => {
  await findTask(userId, taskId)
  const chat = await findChat(taskId, chatId)
  if (chat.status !== 'RUNNING' && expectedMessageId) throw conflict('slack_run_changed', 'That run has already ended.')
  if (chat.status === 'RUNNING' && !(await stopAgentRun(chat.id, expectedMessageId))) {
    // Still being set up: the reply ends now, and its agent never starts.
    const reply = await prisma.taskMessage.findFirst({
      where: { chatId, role: 'AGENT', status: 'RUNNING' },
      orderBy: { createdAt: 'desc' },
    })
    if (expectedMessageId && reply?.id !== expectedMessageId) throw conflict('slack_run_changed', 'That run has already ended.')
    if (reply && !(expectedMessageId && (await stopAgentRun(chat.id, expectedMessageId)))) {
      stoppedSetups.add(reply.id)
      await endRun(taskId, chatId, reply.id, reply.createdAt.getTime(), { status: 'DONE', content: 'Stopped.' })
    }
  }
  return getTask(userId, taskId)
}

/** Answers what the agent asked in the chat. */
export const answerAgent = async (userId: string, taskId: string, chatId: string, requestId: string, reply: RequestReply) => {
  await findTask(userId, taskId)
  const chat = await findChat(taskId, chatId)
  if (!replyToAgent(chat.id, requestId, reply)) throw conflict('request_gone', 'The agent isn’t waiting for that anymore.')
}

/** Opens a new chat (tab) in the task: a fresh agent session in the same sandbox. */
export const createChat = async (userId: string, taskId: string, chatId?: string) => {
  const task = await findTask(userId, taskId)
  if (task.archivedAt) throw conflict('task_archived', 'Unarchive this task to continue it.')
  // The app names its new tabs (so a tab keeps its id from the start). Asked again, it's there already.
  const made = async () => {
    if (!chatId) return false
    const existing = await prisma.taskChat.findUnique({ where: { id: chatId }, select: { taskId: true } })
    if (existing && existing.taskId !== taskId) throw conflict('chat_exists', 'That chat already exists.')
    return !!existing
  }
  if (await made()) return getTask(userId, taskId)
  // Tabs opened together race for the next number: one that loses takes the one after.
  for (let attempt = 1; ; attempt++) {
    const last = await prisma.taskChat.findFirst({ where: { taskId }, orderBy: { number: 'desc' } })
    try {
      await prisma.taskChat.create({ data: { ...(chatId && { id: chatId }), taskId, number: (last?.number ?? -1) + 1 } })
      break
    } catch (error) {
      if ((error as { code?: string })?.code !== 'P2002' || attempt >= 5) throw error
      if (await made()) break
    }
  }
  return getTask(userId, taskId)
}

/** Closes a chat and deletes its messages. A task keeps at least one. */
export const closeChat = async (userId: string, taskId: string, chatId: string) => {
  await findTask(userId, taskId)
  const chat = await findChat(taskId, chatId)
  if (chat.status === 'RUNNING') throw conflict('chat_running', 'Wait for this chat to finish first.')
  const count = await prisma.taskChat.count({ where: { taskId } })
  if (count <= 1) throw conflict('last_chat', 'A task keeps at least one chat.')
  await prisma.taskChat.delete({ where: { id: chat.id } })
  // Its agent process goes too.
  const task = await findTask(userId, taskId)
  if (task.sandboxId) void callDaemon(task.sandboxId, 'agent.close', { chatId: chat.id }).catch(() => {})
  return getTask(userId, taskId)
}

export const updateTask = async (userId: string, id: string, input: { title?: string; archived?: boolean; pinned?: boolean }) => {
  const task = await findTask(userId, id)
  await prisma.task.update({
    where: { id },
    data: {
      // Renaming, pinning or archiving isn't activity: keep the task's place in the list.
      updatedAt: task.updatedAt,
      ...(input.title !== undefined && { title: input.title }),
      ...(input.archived !== undefined && { archivedAt: input.archived ? new Date() : null }),
      ...(input.pinned !== undefined && { pinnedAt: input.pinned ? new Date() : null }),
    },
  })
  return getTask(userId, id)
}

/** Deletes the task and destroys its sandbox. */
export const deleteTask = async (userId: string, id: string) => {
  const task = await findTask(userId, id)
  if (task.status === 'RUNNING') throw conflict('task_running', 'Wait for the task to finish first.')
  if (task.sandboxId) await destroySandbox(userId, task.sandboxId).catch(() => {})
  await prisma.task.delete({ where: { id } })
  await deleteTaskSnapshots(userId, id).catch((error: unknown) => console.warn('[task] couldn’t delete saved work of', id, error))
}
