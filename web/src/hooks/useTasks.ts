import {
  keepPreviousData,
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
  type QueryClient,
  type QueryKey,
} from '@tanstack/react-query'
import { useCallback, useMemo } from 'react'
import type { AccessMode, RequestReply, RunState, SlackMessageContext } from '@lunal/shared'
import { retryWhileWaking, wakingRetryDelay } from '@/lib/waking'
import api from '@/lib/api'
import { showInThreadFilter } from '@/lib/threadFilter'
import { forgetLayout, type ServerLayout } from '@/lib/taskLayout'
import type { Sandbox } from '@/hooks/useProviders'
import type { AttachmentInfo, AttachmentPayload } from '@/components/tasks/Attachments'

export type TaskStatus = 'IDLE' | 'RUNNING' | 'FAILED'

export interface TaskSummary {
  id: string
  title: string
  status: TaskStatus
  repoFullName: string
  /** What it runs on and with (absent on one made here a moment ago until the server sends it). */
  environmentId?: string | null
  agentCredentialId?: string
  /** Every agent key its chats use, each once. */
  agentCredentialIds?: string[]
  /** Its sandbox's work branch and folder, once cloned. */
  branch?: string | null
  workPath?: string | null
  sandboxCredentialId?: string
  model?: string | null
  archived: boolean
  pinned: boolean
  /** The agent is still naming the task: its title is about to change. */
  naming?: boolean
  createdAt: string
  updatedAt: string
}

export type AgentStep =
  | { type: 'text'; text: string }
  | { type: 'tool'; id: string; name: string; summary: string; status: 'running' | 'done' | 'error' }

export interface TaskMessage {
  id: string
  /** The chat (tab) it belongs to. */
  chatId: string
  role: 'USER' | 'AGENT'
  status: 'RUNNING' | 'DONE' | 'FAILED'
  content: string
  slackContext?: SlackMessageContext
  /** What a running reply is doing right now. */
  phase: string | null
  output: string | null
  /** What the agent did, from before runs. */
  steps: AgentStep[] | null
  /** The agent's run: saved a few times a second while it runs, streamed live to the active reply. */
  run: RunState | null
  error: string | null
  durationMs: number | null
  /** Files sent with a prompt. */
  attachments?: AttachmentInfo[]
  createdAt: string
}

/** One conversation with the agent in a task: a tab. Chats share the task's sandbox and can run at once. */
export interface TaskChat {
  id: string
  /** 0 for the first chat, then counting up: shown as "Claude Code", "Claude Code 1"… */
  number: number
  /** Written by the agent from the chat's first message; null until then. */
  title: string | null
  status: TaskStatus
  /** The agent key it runs with. Null = the task's. */
  agentCredentialId: string | null
  /** Its model and effort. Null = the task's. */
  model: string | null
  effort: string | null
  createdAt: string
}

export interface Task extends TaskSummary {
  slackOrigin?: { url: string; connected: boolean } | null
  baseBranch: string | null
  sandboxCredentialId: string
  agentCredentialId: string
  model: string | null
  sandbox: Sandbox | null
  /** The sandbox was deleted for being unused; the next message restores its saved workspace. */
  hasSnapshot: boolean
  /** Oldest first. */
  environmentId: string | null
  size: string | null
  effort: string | null
  /** What its page had open last (absent on one made here a moment ago). */
  layout?: ServerLayout | null
  chats: TaskChat[]
  messages: TaskMessage[]
}

export interface PullRequestResult {
  url: string
  number: number
  created: boolean
  commits: number
}

export const TASKS_KEY = ['tasks'] as const
const taskKey = (id: string) => ['task', id] as const
/** Changes to a task in flight: polls wait for them, so they don't undo the optimistic state. */
const taskMutationKey = (id: string) => ['task-change', id] as const

// Creating a task only records it; the run happens in the background.
const SLOW = { timeout: 60_000 }
// Commit + push + PR.
const GIT = { timeout: 300_000 }

/**
 * The task list. With a limit, pinned and running tasks all come back and the limit counts only the
 * rest: ask for one more than you show to know whether there are more. With environments, only
 * the tasks in them.
 */
export const useTasks = (archived = false, limit?: number, environmentIds: string[] = []) => {
  const queryClient = useQueryClient()
  const environments = environmentIds.join(',')
  return useQuery({
    queryKey: [...TASKS_KEY, archived, limit ?? 'all', environments],
    queryFn: async () => {
      const list = (await api.get('/tasks', { params: { archived: String(archived), limit, environments: environments || undefined } }))
        .data.data as TaskSummary[]
      return archived ? list : withCreating(queryClient, list)
    },
    // Optimistic changes put a task in every cached list, and the last list stands in while another
    // filter's loads: narrowed here too.
    select: (list) => (environments ? list.filter((t) => t.environmentId && environments.split(',').includes(t.environmentId)) : list),
    // Showing more keeps the rows already there while the longer list loads.
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    // While a task runs, or its agent is still naming it. After a failed load, until the server is back.
    refetchInterval: (query) =>
      query.state.data?.some((t) => t.status === 'RUNNING' || t.naming) ? 4000 : query.state.status === 'error' ? 10_000 : false,
  })
}

export const useTask = (id: string | undefined) => {
  const queryClient = useQueryClient()
  return useQuery({
    queryKey: taskKey(id ?? ''),
    queryFn: async () => {
      const cached = queryClient.getQueryData<Task>(taskKey(id ?? ''))
      if (cached && (queryClient.isMutating({ mutationKey: taskMutationKey(id ?? '') }) || isCreating(queryClient, id ?? ''))) return cached
      const task = (await api.get(`/tasks/${id}`)).data.data as Task
      // Keep the sidebar's status dot in step with what this page sees.
      queryClient.setQueriesData<TaskSummary[]>({ queryKey: TASKS_KEY }, (list) =>
        list?.map((t) => (t.id === task.id ? { ...t, status: task.status, title: task.title, naming: task.naming } : t)),
      )
      return task
    },
    enabled: !!id,
    staleTime: 0,
    // Back on the tab: the task as it is now, at once (the app turns this off elsewhere).
    refetchOnWindowFocus: 'always',
    // Quick while a sandbox gets ready; an agent at work streams live, so then just now and then.
    refetchInterval: (query) => {
      const task = query.state.data
      if (task?.naming && task.status !== 'RUNNING') return 3000
      if (task?.status !== 'RUNNING') return false
      const settingUp = task.messages.some((m) => m.status === 'RUNNING' && !m.run)
      return settingUp ? 1000 : 10_000
    },
  })
}

/**
 * A run just ended: its reply shows finished at once (from the run as streamed,
 * even if the chat was left meanwhile), then the task is fetched again for the
 * saved result.
 */
export const useRefreshTask = (taskId: string) => {
  const queryClient = useQueryClient()
  return useCallback(
    (finished?: { messageId: string; run: RunState } | null) => {
      if (finished && finished.run.status !== 'running') {
        const failed = finished.run.status === 'failed'
        queryClient.setQueryData<Task>(taskKey(taskId), (task) => {
          const reply = task?.messages.find((m) => m.id === finished.messageId)
          if (!task || !reply || reply.status !== 'RUNNING') return task
          const chats = task.chats.map((c) => (c.id === reply.chatId ? { ...c, status: (failed ? 'FAILED' : 'IDLE') as TaskStatus } : c))
          return {
            ...task,
            status: chats.some((c) => c.status === 'RUNNING')
              ? 'RUNNING'
              : task.status === 'RUNNING'
                ? failed
                  ? 'FAILED'
                  : 'IDLE'
                : task.status,
            chats,
            messages: task.messages.map((m) =>
              m.id === reply.id ? { ...m, status: failed ? 'FAILED' : 'DONE', phase: null, run: finished.run } : m,
            ),
          }
        })
      }
      void queryClient.invalidateQueries({ queryKey: taskKey(taskId) })
    },
    [queryClient, taskId],
  )
}

/** Answers what the agent is waiting on in a chat. */
export const useReplyToAgent = (taskId: string) =>
  useMutation({
    mutationFn: async (input: { chatId: string; runId?: string; requestId: string; reply: RequestReply }) =>
      api.post(`/tasks/${taskId}/chats/${input.chatId}/reply`, { requestId: input.requestId, runId: input.runId, reply: input.reply }),
  })

/*
 * Optimistic updates: renaming, pinning, archiving, deleting and closing a chat
 * show at once, and are undone if the server refuses.
 */

type Snapshot = [QueryKey, unknown][]

/** Stops refetches that would overwrite the optimistic change, and keeps what was there. */
const snapshot = async (queryClient: QueryClient, taskId: string): Promise<Snapshot> => {
  await Promise.all([queryClient.cancelQueries({ queryKey: TASKS_KEY }), queryClient.cancelQueries({ queryKey: taskKey(taskId) })])
  return [...queryClient.getQueriesData({ queryKey: TASKS_KEY }), [taskKey(taskId), queryClient.getQueryData(taskKey(taskId))]]
}

/*
 * Changes made in a burst (closing four tabs fast, say): each answer is the
 * whole task as it was when that change was done, so an early one would bring
 * back tabs closed after it, until their own answers came. While other
 * changes to the task are on their way, an answer is held back and the
 * optimistic copy, which has them all, stays. The last one to land is shown,
 * and the task is read again once it has settled, in case two crossed on the
 * server.
 */

/** Tasks with an answer held back while other changes to them were on their way. */
const heldBack = new Set<string>()

/** Whether changes to the task other than the one finishing (still counted) are on their way. */
const othersPending = (queryClient: QueryClient, taskId: string) => queryClient.isMutating({ mutationKey: taskMutationKey(taskId) }) > 1

/** The last of a burst landed: the task read again once it has settled (until then, a read gives the cached copy). */
const settleBurst = (queryClient: QueryClient, taskId: string) => {
  if (heldBack.delete(taskId)) setTimeout(() => void queryClient.invalidateQueries({ queryKey: taskKey(taskId) }))
}

/** A change the server refused is undone, unless others are on their way: the earlier copy would undo theirs too. */
const restore = (queryClient: QueryClient, taskId: string, saved: Snapshot | undefined) => {
  if (othersPending(queryClient, taskId)) return void heldBack.add(taskId)
  saved?.forEach(([key, data]) => queryClient.setQueryData(key, data))
  settleBurst(queryClient, taskId)
}

/** Puts a task where the server would list it: pinned ones first (newest pin last), then most recent. */
const placeTask = (list: TaskSummary[], task: TaskSummary) => {
  const rest = list.filter((t) => t.id !== task.id)
  const index = task.pinned ? rest.filter((t) => t.pinned).length : rest.findIndex((t) => !t.pinned && t.updatedAt < task.updatedAt)
  const at = index < 0 ? rest.length : index
  return [...rest.slice(0, at), task, ...rest.slice(at)]
}

const useStoreTask = () => {
  const queryClient = useQueryClient()
  return (task: Task) => {
    if (othersPending(queryClient, task.id)) return void heldBack.add(task.id)
    queryClient.setQueryData(taskKey(task.id), task)
    void queryClient.invalidateQueries({ queryKey: TASKS_KEY })
    settleBurst(queryClient, task.id)
  }
}

/** A task id made here, like the server's: the page can open before the task is saved. */
export const newTaskId = () => `c${crypto.randomUUID().replaceAll('-', '').slice(0, 24)}`

/** A chat id made here, the same way: a new tab has its id for good from the start. */
export const newChatId = newTaskId

const CREATE_KEY = ['task-create'] as const

/**
 * The list as the server has it, plus the tasks still being created: a list fetched before the
 * server has one (the optimistic task's "running" makes the list poll) would drop it for a moment.
 */
const withCreating = (queryClient: QueryClient, list: TaskSummary[]) => {
  let out = list
  for (const mutation of queryClient.getMutationCache().findAll({ mutationKey: CREATE_KEY, status: 'pending' })) {
    const id = (mutation.state.variables as { id?: string } | undefined)?.id
    const task = id && !out.some((t) => t.id === id) ? queryClient.getQueryData<Task>(taskKey(id)) : undefined
    if (!task) continue
    const {
      title,
      status,
      repoFullName,
      environmentId,
      agentCredentialId,
      sandboxCredentialId,
      model,
      archived,
      pinned,
      createdAt,
      updatedAt,
    } = task
    out = placeTask(out, {
      id: task.id,
      title,
      status,
      repoFullName,
      environmentId,
      agentCredentialId,
      sandboxCredentialId,
      model,
      archived,
      pinned,
      createdAt,
      updatedAt,
    })
  }
  return out
}

/** Whether the task is still being created: its page shows the optimistic copy until then. */
const isCreating = (queryClient: QueryClient, id: string) =>
  queryClient.isMutating({ mutationKey: CREATE_KEY, predicate: (m) => (m.state.variables as { id?: string } | undefined)?.id === id }) > 0

export const useCreateTask = () => {
  const queryClient = useQueryClient()
  const store = useStoreTask()
  return useMutation({
    mutationKey: CREATE_KEY,
    mutationFn: async (input: {
      /** From newTaskId(). */
      id: string
      environmentId: string
      branch?: string
      size?: string
      /** macos or windows; Linux when left out. */
      os?: string
      effort?: string
      prompt: string
      sandboxCredentialId?: string
      agentCredentialId?: string
      model?: string
      access?: AccessMode
      attachments?: AttachmentPayload[]
      /** Shown on the prompt until the server's copy arrives; not sent. */
      attachmentInfo?: AttachmentInfo[]
      /** For the optimistic copy; not sent. */
      repoFullName?: string
    }) => {
      const { attachmentInfo: _shown, repoFullName: _repo, ...body } = input
      return (await api.post('/tasks', body, SLOW)).data.data as Task
    },
    // The task, the prompt and a "Starting" reply show at once; the server's copy replaces them.
    // Synchronous, so the copy is in place before the page navigates to it.
    onMutate: (input) => {
      const now = new Date().toISOString()
      const chatId = `pending-chat-${input.id}`
      const line = input.prompt.split('\n')[0]!.trim()
      const summary: TaskSummary = {
        id: input.id,
        title: line.length > 80 ? `${line.slice(0, 79)}…` : line,
        status: 'RUNNING',
        repoFullName: input.repoFullName ?? '',
        environmentId: input.environmentId,
        agentCredentialId: input.agentCredentialId,
        sandboxCredentialId: input.sandboxCredentialId,
        model: input.model ?? null,
        archived: false,
        pinned: false,
        createdAt: now,
        updatedAt: now,
      }
      const message = { chatId, phase: null, output: null, steps: null, run: null, error: null, durationMs: null, createdAt: now }
      queryClient.setQueryData<Task>(taskKey(input.id), {
        ...summary,
        baseBranch: input.branch ?? null,
        sandboxCredentialId: input.sandboxCredentialId ?? '',
        agentCredentialId: input.agentCredentialId ?? '',
        model: input.model ?? null,
        effort: input.effort ?? null,
        sandbox: null,
        hasSnapshot: false,
        environmentId: input.environmentId,
        size: input.size ?? null,
        chats: [
          {
            id: chatId,
            number: 0,
            title: null,
            status: 'RUNNING',
            agentCredentialId: null,
            model: null,
            effort: null,
            createdAt: now,
          },
        ],
        messages: [
          {
            ...message,
            id: `pending-prompt-${input.id}`,
            role: 'USER',
            status: 'DONE',
            content: input.prompt,
            attachments: input.attachmentInfo,
          },
          { ...message, id: `pending-reply-${input.id}`, role: 'AGENT', status: 'RUNNING', content: '', phase: 'Starting' },
        ],
      })
      showInThreadFilter(input.environmentId)
      void queryClient.cancelQueries({ queryKey: TASKS_KEY })
      queryClient.setQueriesData<TaskSummary[]>({ queryKey: [...TASKS_KEY, false] }, (list) => (list ? placeTask(list, summary) : list))
    },
    onError: (_error, input) => {
      queryClient.removeQueries({ queryKey: taskKey(input.id), exact: true })
      queryClient.setQueriesData<TaskSummary[]>({ queryKey: TASKS_KEY }, (list) => list?.filter((t) => t.id !== input.id))
    },
    onSuccess: store,
  })
}

export const useSendMessage = (taskId: string) => {
  const queryClient = useQueryClient()
  const store = useStoreTask()
  return useMutation({
    mutationKey: taskMutationKey(taskId),
    mutationFn: async (input: {
      prompt: string
      model?: string
      effort?: string
      chatId?: string
      access?: AccessMode
      agentCredentialId?: string
      attachments?: AttachmentPayload[]
      /** Files already sent in this task to send again (an edited message keeps its pictures). */
      reuseAttachments?: string[]
      /** Shown on the prompt until the server's copy arrives; not sent. */
      attachmentInfo?: AttachmentInfo[]
      /** For a message to a running chat: picked here, so its step in the run can be found. */
      steerId?: string
      /** With steerId: the agent drops what it's doing for it, instead of getting to it at its next step. */
      now?: boolean
    }) => {
      const { attachmentInfo: _shown, ...body } = input
      // Sent in a tab the server is still making: it goes once the tab is there.
      if (input.chatId) await opening.get(input.chatId)
      const sent = (await api.post(`/tasks/${taskId}/messages`, body, SLOW)).data as { data: Task; steered?: boolean }
      // steered: it went to the running agent, and shows in its run (else it started a run of its own).
      return { task: sent.data, steered: sent.steered === true }
    },
    // The prompt and a reply show at once ("Thinking" in a chat the agent already has, else
    // "Starting"); the server's copies replace them.
    onMutate: async (input) => {
      const saved = await snapshot(queryClient, taskId)
      const now = new Date().toISOString()
      queryClient.setQueryData<Task>(taskKey(taskId), (task) => {
        if (!task) return task
        const chatId = input.chatId ?? task.chats[0]?.id ?? ''
        const message = { chatId, output: null, steps: null, run: null, error: null, durationMs: null, createdAt: now }
        // The chat is still running: the message steers its run, where it shows (the page shows it meanwhile).
        if (task.chats.find((c) => c.id === chatId)?.status === 'RUNNING') return task
        const followUp = task.messages.some((m) => m.chatId === chatId && m.role === 'AGENT' && m.run !== null)
        return {
          ...task,
          status: 'RUNNING',
          chats: task.chats.map((c) => (c.id === chatId ? { ...c, status: 'RUNNING' } : c)),
          messages: [
            ...task.messages,
            {
              ...message,
              id: `pending-prompt-${now}`,
              role: 'USER',
              status: 'DONE',
              content: input.prompt,
              phase: null,
              attachments: input.attachmentInfo,
            },
            {
              ...message,
              id: `pending-reply-${now}`,
              role: 'AGENT',
              status: 'RUNNING',
              content: '',
              phase: followUp ? 'Thinking' : 'Starting',
            },
          ],
        }
      })
      queryClient.setQueriesData<TaskSummary[]>({ queryKey: TASKS_KEY }, (list) =>
        list?.map((t) => (t.id === taskId ? { ...t, status: 'RUNNING' } : t)),
      )
      return saved
    },
    onError: (_error, _input, saved) => restore(queryClient, taskId, saved),
    onSuccess: (sent) => store(sent.task),
  })
}

/** A new task's first tab, before the server has made the task; it can't take messages yet. */
export const isPendingChat = (chatId: string | undefined) => !!chatId?.startsWith('pending-')

const newChatKey = (taskId: string) => [...taskMutationKey(taskId), 'new-chat'] as const

/** New tabs the server is still making, by id: a prompt sent in one shows at once, and goes once it's made. */
const opening = new Map<string, Promise<unknown>>()

/** Tabs opened in the task that the server hasn't made yet: they can't take messages or close yet. */
export const useNewChats = (taskId: string) =>
  useMutationState({
    filters: { mutationKey: newChatKey(taskId), status: 'pending' },
    select: (mutation) => mutation.state.variables as string,
  })

/**
 * Opens a new chat (tab) in the task, under an id from newChatId: the tab
 * shows at once and keeps that id, so nothing moves when the server answers.
 */
export const useCreateChat = (taskId: string) => {
  const queryClient = useQueryClient()
  const store = useStoreTask()
  return useMutation({
    mutationKey: newChatKey(taskId),
    mutationFn: (chatId: string) => {
      const made = api.post(`/tasks/${taskId}/chats`, { id: chatId }).then((response) => response.data.data as Task)
      opening.set(chatId, made)
      return made.finally(() => opening.delete(chatId))
    },
    onMutate: async (chatId) => {
      const saved = await snapshot(queryClient, taskId)
      queryClient.setQueryData<Task>(taskKey(taskId), (task) =>
        task
          ? {
              ...task,
              chats: [
                ...task.chats,
                {
                  id: chatId,
                  number: Math.max(-1, ...task.chats.map((c) => c.number)) + 1,
                  title: null,
                  status: 'IDLE',
                  agentCredentialId: null,
                  model: null,
                  effort: null,
                  createdAt: new Date().toISOString(),
                },
              ],
            }
          : task,
      )
      return saved
    },
    onError: (_error, _chatId, saved) => restore(queryClient, taskId, saved),
    onSuccess: store,
  })
}

/** Closes a chat; its messages are deleted. */
export const useCloseChat = (taskId: string) => {
  const queryClient = useQueryClient()
  const store = useStoreTask()
  return useMutation({
    mutationKey: taskMutationKey(taskId),
    mutationFn: async (chatId: string) => (await api.delete(`/tasks/${taskId}/chats/${chatId}`)).data.data as Task,
    onMutate: async (chatId) => {
      const saved = await snapshot(queryClient, taskId)
      queryClient.setQueryData<Task>(taskKey(taskId), (task) =>
        task
          ? { ...task, chats: task.chats.filter((c) => c.id !== chatId), messages: task.messages.filter((m) => m.chatId !== chatId) }
          : task,
      )
      return saved
    },
    onError: (_error, _chatId, saved) => restore(queryClient, taskId, saved),
    onSuccess: store,
  })
}

export const useUpdateTask = (taskId: string) => {
  const queryClient = useQueryClient()
  const store = useStoreTask()
  return useMutation({
    mutationKey: taskMutationKey(taskId),
    mutationFn: async (input: { title?: string; archived?: boolean; pinned?: boolean }) =>
      (await api.patch(`/tasks/${taskId}`, input)).data.data as Task,
    onMutate: async (input) => {
      const saved = await snapshot(queryClient, taskId)
      const apply = <T extends TaskSummary>(task: T): T => ({
        ...task,
        ...(input.title !== undefined && { title: input.title }),
        ...(input.pinned !== undefined && { pinned: input.pinned }),
        ...(input.archived !== undefined && { archived: input.archived }),
      })
      const before = queryClient
        .getQueriesData<TaskSummary[]>({ queryKey: TASKS_KEY })
        .flatMap(([, list]) => list ?? [])
        .find((t) => t.id === taskId)
      if (before) {
        const after = apply(before)
        // Each list (active, archived) holds the task only if it belongs there now.
        for (const [key, list] of queryClient.getQueriesData<TaskSummary[]>({ queryKey: TASKS_KEY })) {
          if (!list) continue
          const archivedList = key[1] === true
          queryClient.setQueryData<TaskSummary[]>(
            key,
            after.archived === archivedList ? placeTask(list, after) : list.filter((t) => t.id !== taskId),
          )
        }
      }
      queryClient.setQueryData<Task>(taskKey(taskId), (task) => (task ? apply(task) : task))
      return saved
    },
    onError: (_error, _input, saved) => restore(queryClient, taskId, saved),
    onSuccess: store,
  })
}

export const useDeleteTask = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (taskId: string) => {
      await api.delete(`/tasks/${taskId}`, SLOW)
    },
    onMutate: async (taskId) => {
      const saved = await snapshot(queryClient, taskId)
      queryClient.setQueriesData<TaskSummary[]>({ queryKey: TASKS_KEY }, (list) => list?.filter((t) => t.id !== taskId))
      return saved
    },
    onError: (_error, taskId, saved) => restore(queryClient, taskId, saved),
    onSuccess: (_, taskId) => {
      forgetLayout(taskId)
      queryClient.removeQueries({ queryKey: taskKey(taskId) })
      void queryClient.invalidateQueries({ queryKey: TASKS_KEY })
    },
  })
}

/** Stops the chat's run. The task refreshes as the run ends. */
/** Stops the chat's run. It shows as stopped at once; the server ends it there and then too. */
export const useStopRun = (taskId: string) => {
  const queryClient = useQueryClient()
  const store = useStoreTask()
  return useMutation({
    mutationKey: taskMutationKey(taskId),
    mutationFn: async (chatId: string) => (await api.post(`/tasks/${taskId}/stop`, { chatId })).data.data as Task,
    onMutate: async (chatId) => {
      const saved = await snapshot(queryClient, taskId)
      queryClient.setQueryData<Task>(taskKey(taskId), (task) => {
        if (!task) return task
        const chats = task.chats.map((c) => (c.id === chatId && c.status === 'RUNNING' ? { ...c, status: 'IDLE' as const } : c))
        return {
          ...task,
          status: chats.some((c) => c.status === 'RUNNING') ? task.status : 'IDLE',
          chats,
          messages: task.messages.map((m) =>
            m.chatId === chatId && m.role === 'AGENT' && m.status === 'RUNNING' ? { ...m, status: 'DONE' as const, phase: null } : m,
          ),
        }
      })
      return saved
    },
    onError: (_error, _chatId, saved) => restore(queryClient, taskId, saved),
    onSuccess: store,
  })
}

export const useOpenTaskPullRequest = (taskId: string) => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async () => (await api.post(`/tasks/${taskId}/pull-request`, undefined, GIT)).data.data as PullRequestResult,
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: taskKey(taskId) }),
  })
}

export interface FileEntry {
  name: string
  path: string
  type: 'dir' | 'file' | 'symlink'
  size: number
}

export interface DirListing {
  path: string
  entries: FileEntry[]
  truncated: boolean
  /** Every path git reports as changed, repo-relative. Status is git's porcelain code (M, A, D, ??). */
  changed: { status: string; path: string }[]
}

export type FileKind = 'text' | 'image' | 'pdf' | 'video' | 'audio' | 'binary'

export interface FileContent {
  path: string
  size: number
  kind: FileKind
  mime: string | null
  tooLarge: boolean
  /** Text files (and SVG). */
  content: string | null
  /** Images, PDFs, media and other binaries. */
  base64: string | null
}

export const taskFilesKey = (taskId: string) => ['task-files', taskId] as const

const taskDirQuery = (taskId: string, path: string) => ({
  queryKey: [...taskFilesKey(taskId), 'dir', path],
  queryFn: async () => (await api.get(`/tasks/${taskId}/files`, { params: { path } })).data.data as DirListing,
  staleTime: 15_000,
  retry: retryWhileWaking,
  retryDelay: wakingRetryDelay,
})

export const useTaskDir = (taskId: string, path: string, enabled = true) => useQuery({ ...taskDirQuery(taskId, path), enabled })

/** Loads a folder ahead of time (a fresh copy is left alone), so opening it is instant. */
export const usePrefetchTaskDir = (taskId: string) => {
  const queryClient = useQueryClient()
  return useCallback((path: string) => void queryClient.prefetchQuery(taskDirQuery(taskId, path)), [queryClient, taskId])
}

/** The task repo's changed files (path → git status) and the root listing they come from. */
export const useTaskChanges = (task: Task) => {
  const root = useTaskDir(task.id, '', !!task.sandbox?.workPath)
  const changes = useMemo(() => new Map<string, string>((root.data?.changed ?? []).map((c) => [c.path, c.status])), [root.data?.changed])
  return { changes, root }
}

export const useTaskFile = (taskId: string, path: string | null) =>
  useQuery({
    queryKey: [...taskFilesKey(taskId), 'file', path],
    queryFn: async () => (await api.get(`/tasks/${taskId}/files/content`, { params: { path } })).data.data as FileContent,
    enabled: path !== null,
    staleTime: 15_000,
    retry: retryWhileWaking,
    retryDelay: wakingRetryDelay,
  })

export const useSaveTaskFile = (taskId: string) => {
  const queryClient = useQueryClient()
  const fileKey = (path: string) => [...taskFilesKey(taskId), 'file', path]
  return useMutation({
    // Saved at once in the cache (so the editor is clean), put back if the write fails.
    onMutate: async (input: { path: string; content: string }) => {
      await queryClient.cancelQueries({ queryKey: fileKey(input.path) })
      const previous = queryClient.getQueryData<FileContent>(fileKey(input.path))
      queryClient.setQueryData<FileContent>(fileKey(input.path), (file) => (file ? { ...file, content: input.content } : file))
      return previous
    },
    onError: (_error, input, previous) => queryClient.setQueryData(fileKey(input.path), previous),
    mutationFn: async (input: { path: string; content: string }) =>
      (await api.put(`/tasks/${taskId}/files/content`, input, SLOW)).data.data as { path: string; size: number },
    onSuccess: (saved, input) => {
      // Show the saved text right away instead of refetching it.
      queryClient.setQueryData<FileContent>([...taskFilesKey(taskId), 'file', input.path], (file) =>
        file ? { ...file, content: input.content, size: saved.size } : file,
      )
      // Folder listings carry git's change markers.
      void queryClient.invalidateQueries({ queryKey: [...taskFilesKey(taskId), 'dir'] })
    },
  })
}

export interface GitCommit {
  hash: string
  short: string
  subject: string
  author: string
  /** Unix seconds. */
  time: number
  /** Branches and tags pointing at it: "HEAD -> main", "origin/main", "tag: v1". */
  refs: string[]
}

export interface GitRepoState {
  fullName: string
  /** Its folder relative to the files root; "" when the root is the repo. */
  folder: string
  branch: string
  upstream: string | null
  /** Commits not pushed yet. */
  ahead: number
  behind: number
  branches: string[]
  remoteBranches: string[]
  tags: string[]
  /** Newest first: index 0 is stash@{0}. */
  stashes: string[]
  remotes: string[]
  /** A merge or rebase waiting to be finished or aborted. */
  inProgress: 'merge' | 'rebase' | null
  commits: GitCommit[]
}

export const taskGitKey = (taskId: string) => ['task-git', taskId] as const

/** Source control: each repo's branch, unpushed commits and recent history. */
export const useTaskGit = (task: Task) =>
  useQuery({
    queryKey: taskGitKey(task.id),
    queryFn: async () => (await api.get(`/tasks/${task.id}/git`, SLOW)).data.data as { repos: GitRepoState[] },
    enabled: !!task.sandbox?.workPath,
    staleTime: 10_000,
  })

/** A file as git has it (the last commit, or staged), for the diff view. */
export interface GitFileVersion {
  exists: boolean
  content: string | null
  binary: boolean
  tooLarge: boolean
}

export const useGitFile = (taskId: string, path: string, ref: 'HEAD' | 'index', enabled = true) =>
  useQuery({
    queryKey: [...taskGitKey(taskId), 'file', ref, path],
    queryFn: async () => (await api.get(`/tasks/${taskId}/git/file`, { params: { path, ref } })).data.data as GitFileVersion,
    enabled,
    staleTime: 10_000,
    retry: retryWhileWaking,
    retryDelay: wakingRetryDelay,
  })

/** Git actions refresh the changes and the history. */
const useGitAction = <T, R = unknown>(taskId: string, action: 'run' | 'stage' | 'discard') => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (input: T) => (await api.post(`/tasks/${taskId}/git/${action}`, input, SLOW)).data.data as R,
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: taskGitKey(taskId) })
      void queryClient.invalidateQueries({ queryKey: [...taskFilesKey(taskId), 'dir'] })
      // Discarding, pulling, stashing and checking out change files on disk.
      void queryClient.invalidateQueries({ queryKey: [...taskFilesKey(taskId), 'file'] })
    },
  })
}

/** A git operation, as core's /git/run takes it. */
export type GitOperation =
  | { op: 'commit'; message: string; amend?: boolean; then?: 'none' | 'push' | 'sync' }
  | { op: 'undoCommit' | 'sync' | 'fetch' | 'abort' | 'stageAll' | 'unstageAll' | 'discardAll' | 'stashClear' | 'pushTags' }
  | { op: 'pull'; rebase?: boolean }
  | { op: 'push'; force?: boolean }
  | { op: 'checkout' | 'merge' | 'rebase'; ref: string }
  | { op: 'createBranch'; name: string; from?: string }
  | { op: 'renameBranch' | 'deleteTag' | 'removeRemote'; name: string }
  | { op: 'deleteBranch'; name: string; force?: boolean }
  | { op: 'stash'; message?: string; untracked?: boolean; staged?: boolean }
  | { op: 'stashApply'; index: number; pop?: boolean }
  | { op: 'stashDrop'; index: number }
  | { op: 'createTag'; name: string; message?: string }
  | { op: 'addRemote'; name: string; url: string }

export const useGitRun = (taskId: string) => useGitAction<{ repo: string; operation: GitOperation }, { output: string }>(taskId, 'run')
export const useGitStage = (taskId: string) => useGitAction<{ repo: string; paths: string[]; stage: boolean }>(taskId, 'stage')
export const useGitDiscard = (taskId: string) => useGitAction<{ repo: string; paths: string[] }>(taskId, 'discard')

/** What Search in Files looks for: its toggles and include/exclude globs. */
export interface SearchParams {
  query: string
  regex: boolean
  matchCase: boolean
  wholeWord: boolean
  include: string
  exclude: string
}

export interface SearchMatch {
  line: number
  column: number
  text: string
  /** [start, end) of each match in `text`. */
  ranges: [number, number][]
}

export interface SearchResults {
  files: { path: string; matches: SearchMatch[] }[]
  count: number
  truncated: boolean
}

export interface ReplaceResult {
  files: number
  replaced: number
  /** Only sent when one or more files failed. */
  changed?: string[]
  failed?: string[]
}

export const useFileSearch = (taskId: string, params: SearchParams | null) =>
  useQuery({
    queryKey: [...taskFilesKey(taskId), 'search', params],
    queryFn: async () => (await api.get(`/tasks/${taskId}/files/search`, { params, ...SLOW })).data.data as SearchResults,
    enabled: !!params?.query,
    staleTime: 5_000,
    retry: retryWhileWaking,
    retryDelay: wakingRetryDelay,
    placeholderData: (previous) => previous,
  })

export const useReplaceInFiles = (taskId: string) => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationKey: [...taskFilesKey(taskId), 'replace'],
    mutationFn: async (input: SearchParams & { replace: string; paths: string[] }) =>
      (await api.post(`/tasks/${taskId}/files/replace`, input, SLOW)).data.data as ReplaceResult,
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: taskFilesKey(taskId) })
      void queryClient.invalidateQueries({ queryKey: taskGitKey(taskId) })
    },
  })
}

/** Every file's path, for Go to File. */
export const fileIndexQuery = (taskId: string) => ({
  queryKey: [...taskFilesKey(taskId), 'index'],
  queryFn: async () => (await api.get(`/tasks/${taskId}/files/index`, SLOW)).data.data as { paths: string[]; truncated: boolean },
  staleTime: 30_000,
})

/** The explorer's changes: new files and folders, renames, deletes. Everything about the files refreshes after. */
export const useExplorerActions = (taskId: string) => {
  const queryClient = useQueryClient()
  const settle = () => {
    void queryClient.invalidateQueries({ queryKey: taskFilesKey(taskId) })
    void queryClient.invalidateQueries({ queryKey: taskGitKey(taskId) })
  }
  const create = useMutation({
    mutationFn: async (input: { path: string; kind: 'file' | 'dir' }) =>
      (await api.post(`/tasks/${taskId}/files/create`, input, SLOW)).data.data as { path: string },
    onSettled: settle,
  })
  const rename = useMutation({
    mutationFn: async (input: { from: string; to: string }) =>
      (await api.post(`/tasks/${taskId}/files/rename`, input, SLOW)).data.data as { path: string },
    onSettled: settle,
  })
  const remove = useMutation({
    mutationFn: async (input: { paths: string[] }) =>
      (await api.post(`/tasks/${taskId}/files/delete`, input, SLOW)).data.data as { paths: string[] },
    onSettled: settle,
  })
  const refresh = useCallback(() => void queryClient.invalidateQueries({ queryKey: taskFilesKey(taskId) }), [queryClient, taskId])
  return { create, rename, remove, refresh }
}

/** Why a thread came up in a search: the message it was found by. */
export interface ThreadSearchMatch {
  messageId: string
  chatId: string
  source: 'user' | 'agent'
  snippet: string
  hits: number
}

export interface ThreadSearchResult {
  task: TaskSummary
  /** Null when its title matched. */
  match: ThreadSearchMatch | null
}

/** The words a thread search looks for: every one must appear, in any order and case. */
export const searchWords = (query: string) => [...new Set(query.toLowerCase().split(/\s+/).filter(Boolean))].slice(0, 8)

/** Threads whose title or messages have every word of `query` (two characters or more), from the server. */
export const useThreadSearch = (query: string) => {
  const q = query.trim()
  return useQuery({
    queryKey: ['task-search', q],
    queryFn: async ({ signal }) => (await api.get('/tasks/search', { params: { q }, signal })).data.data as ThreadSearchResult[],
    enabled: q.length >= 2,
    staleTime: 30_000,
  })
}
