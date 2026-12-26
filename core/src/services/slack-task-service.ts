import type { SlackAuthorizationVersions } from '@lunal/shared'
import { Prisma } from '../generated/prisma/client.js'
import { HttpError, conflict } from '../lib/http-error.js'
import { prisma } from '../lib/prisma.js'
import { logSlackTaskFailure } from '../lib/slack-task-log.js'
import { slackApiRequest } from '../lib/slack-client.js'
import {
  normalizeSlackShortcut,
  parseSlackReviewReference,
  parseSlackTaskInteraction,
  redactSlackPrivateValues,
  slackEventPrompt,
  slackReviewReference,
  type SlackTaskInput,
} from '../lib/slack-task-input.js'
import { hashSlackChallengeToken } from '../lib/slack.js'
import { getRepoAccess } from './github-service.js'
import {
  createSlackTaskRequest,
  findSlackTaskBinding,
  findSlackTaskRequest,
  openSlackTaskModal,
  resolveSlackMenuSelection,
  retrySlackContext,
  type MenuChoices,
} from './slack-task-modal.js'
import {
  authorizeSlackTaskInput,
  loadSlackTaskRouting,
  selectSlackRoute,
  slackTaskInstallation,
  withSlackTaskToken,
  type SlackTaskConnection,
  type SlackTaskSelection,
} from './slack-task-routing.js'
import { createTask, sendMessage } from './task-service.js'

import { collectSlackContext, selectedSlackContext, slackThreadPermalink, type SlackContextPreview } from './slack-task-context.js'
import { importSlackFiles } from './slack-task-files.js'
import { syncSlackThreadCard } from './slack-thread-card.js'
import {
  applySlackThreadControl,
  refreshStaleSlackCard,
  slackControlOwnerNotice,
  slackThreadControlTarget,
} from './slack-thread-controls.js'

type ReviewAction = 'lunal_retry_files' | 'lunal_continue_with_files'
type ReviewButton = { action_id: 'lunal_choose_route' | ReviewAction; value: string; label: string }
type FileReview = {
  prompt: string
  selection: SlackTaskSelection
  requestedIds: string[]
  availableIds: string[]
  retryAt: number
}

type Interaction = NonNullable<ReturnType<typeof parseSlackTaskInteraction>>
type Request = NonNullable<Awaited<ReturnType<typeof createSlackTaskRequest>>>

const privateSlackReply = async (connection: SlackTaskConnection, input: SlackTaskInput, text: string, buttons?: ReviewButton[]) => {
  const message = {
    channel: input.channelId,
    // Slack only shows ephemeral replies in a thread that already exists.
    ...((input.isDm || input.sourceTs !== input.rootTs) && { thread_ts: input.rootTs }),
    text,
    mrkdwn: false,
    ...(buttons?.length && {
      blocks: [
        { type: 'section', text: { type: 'plain_text', text } },
        {
          type: 'actions',
          elements: buttons.map(({ action_id, value, label }) => ({
            type: 'button',
            action_id,
            value,
            text: { type: 'plain_text', text: label },
          })),
        },
      ],
    }),
  }
  // A shortcut outside the bot's own DM must never post into that DM.
  if (input.isDm && input.source === 'shortcut') {
    const authorized = await authorizeSlackTaskInput(input)
    if (!authorized.allowed) return
  }
  return withSlackTaskToken(connection, (token) =>
    input.isDm
      ? slackApiRequest('chat.postMessage', token, { body: { ...message, unfurl_links: false, unfurl_media: false } })
      : slackApiRequest('chat.postEphemeral', token, { body: { ...message, user: input.userId } }),
  )
}

const claim = async (request: Request) =>
  (
    await prisma.slackTaskRequest.updateMany({
      where: { id: request.id, reviewVersion: request.reviewVersion, claimedAt: null, expiresAt: { gt: new Date() } },
      data: { claimedAt: new Date(), input: {}, choices: Prisma.DbNull, contextPreview: Prisma.DbNull, fileReview: Prisma.DbNull },
    })
  ).count === 1

const runSlackRequest = async (
  input: SlackTaskInput,
  request: Request,
  prompt: string,
  selected?: SlackTaskSelection,
  followUpOnly = false,
  fileIds: string[] = [],
  retryingFiles = false,
  followUpBindingId?: string,
) => {
  const connection = await slackTaskInstallation(input)
  if (!connection) return
  const reply = async (text: string, buttons?: ReviewButton[]) => {
    const current = await slackTaskInstallation(input)
    if (current?.installation.version === connection.installation.version) {
      await privateSlackReply(current, input, text, buttons)
    }
  }
  const replySafe = (stage: string, text: string, buttons?: ReviewButton[]) =>
    reply(text, buttons).catch((replyError: unknown) => logSlackTaskFailure(stage, request.id, replyError))
  try {
    const authorization = await authorizeSlackTaskInput(
      input,
      request.versions ? (request.versions as unknown as SlackAuthorizationVersions) : undefined,
    )
    if (!authorization.allowed) {
      if (!('canReply' in authorization) || authorization.canReply !== false) {
        await replySafe('denial feedback', authorization.message)
      }
      return
    }

    const { lunalUserId, installation, versions } = authorization
    const previousBinding = await findSlackTaskBinding(installation.id, input)
    const binding = previousBinding?.activeThreadTs ? previousBinding : null
    const checkCurrent = async (steering = false) => {
      const current = await authorizeSlackTaskInput(input, versions, steering)
      if (!current.allowed || current.lunalUserId !== lunalUserId) {
        throw conflict('slack_access_changed', current.allowed ? 'Slack task ownership changed.' : current.message)
      }
      return current
    }
    if (!prompt.trim()) {
      await replySafe('empty prompt feedback', 'Include a written prompt before starting a task with Slack files.')
      return
    }

    if (followUpOnly && (!binding || followUpBindingId !== binding.id)) {
      await replySafe('unlinked thread feedback', 'This thread link changed. Open the latest Lunal card to follow up.')
      return
    }

    if (binding) {
      if (binding.ownerId !== lunalUserId) {
        await replySafe('ownership feedback', 'This thread belongs to another Lunal task owner. Start your task in a new thread.')
        return
      }
      if ((selected || request.contextPreview || input.restartBindingId) && !followUpOnly) {
        await replySafe(
          'stale form feedback',
          'This thread became linked while the form was open. Reopen Ask Lunal or follow up with a mention.',
        )
        return
      }
      await checkCurrent(true)
      const chat = await prisma.taskChat.findFirst({
        where: { taskId: binding.taskId, id: binding.chatId, task: { userId: lunalUserId } },
        select: { id: true },
      })
      if (!chat) {
        await replySafe('missing chat feedback', 'This task or chat was removed. Send a new request to start a task in this thread.')
        return
      }
      const current = await findSlackTaskBinding(installation.id, input)
      if (current?.id !== binding.id || !current.activeThreadTs) {
        await replySafe('unlinked thread feedback', 'This thread link changed. Mention Lunal again to continue.')
        return
      }
      if (await claim(request)) {
        const slackContext = selectedSlackContext(input)
        const outcome = await sendMessage(lunalUserId, binding.taskId, {
          chatId: chat.id,
          prompt,
          ...(slackContext && { slackContext }),
          access: 'confirm',
          steerId: request.id,
        })
        const notice = outcome.steered ? 'Follow-up sent to the running agent.' : 'Follow-up started a new turn in the same Lunal chat.'
        await replySafe('follow-up acknowledgement', input.hasAttachments ? `${notice} Add follow-up files directly in Lunal.` : notice)
        if (!binding.cardTs && !binding.mutedAt) {
          await syncSlackThreadCard(binding.taskId, { chatId: binding.chatId, create: true }).catch((error: unknown) =>
            logSlackTaskFailure('thread card', request.id, error),
          )
        }
      }
      return
    }
    if (previousBinding && !input.restartBindingId) {
      if (!request.choices) {
        const saved = await prisma.slackTaskRequest.updateMany({
          where: { id: request.id, reviewVersion: request.reviewVersion, claimedAt: null, expiresAt: { gt: new Date() } },
          data: { input: { ...input, text: prompt, restartBindingId: previousBinding.id }, versions: { ...versions } },
        })
        if (saved.count) {
          await replySafe('thread restart confirmation', 'This thread was disconnected. Start a new Lunal task here?', [
            { action_id: 'lunal_choose_route', value: request.id, label: 'Review new task' },
          ])
        }
      } else {
        await replySafe('stale form feedback', 'This thread was disconnected. Mention Lunal to start a new task here.')
      }
      return
    }
    if (input.restartBindingId && (previousBinding?.id !== input.restartBindingId || !request.choices)) {
      await replySafe('stale restart feedback', 'This thread link changed. Mention Lunal again to review a new task.')
      return
    }

    const { choices, defaults } = await loadSlackTaskRouting(input, lunalUserId, installation.id)
    const override = !selected && /^env=(?:"([^"]+)"|(\S+))\s+([\s\S]+)$/.exec(prompt)
    if (override) {
      const named = choices.environments.find(({ name }) => name === (override[1] ?? override[2]))
      selected = { environmentId: named?.id ?? '' }
      prompt = override[3]!
    }
    const route = selectSlackRoute(choices, defaults, selected)
    if (route.kind !== 'ready') {
      if (route.kind === 'choose' && !request.choices) {
        const saved = await prisma.slackTaskRequest.updateMany({
          where: { id: request.id, reviewVersion: request.reviewVersion, claimedAt: null, expiresAt: { gt: new Date() } },
          data: { input: { ...input, text: prompt }, versions: { ...versions } },
        })
        if (saved.count) {
          await replySafe('route picker feedback', route.message, [
            { action_id: 'lunal_choose_route', value: request.id, label: 'Choose environment and agent' },
          ])
        }
      } else {
        await replySafe('route feedback', route.message)
      }
      return
    }

    const preview = (request.contextPreview as unknown as SlackContextPreview | null) ?? (await collectSlackContext(input, authorization))
    if (!request.choices && (preview.omissions.length || preview.files.length)) {
      const saved = await prisma.slackTaskRequest.updateMany({
        where: { id: request.id, reviewVersion: request.reviewVersion, claimedAt: null, expiresAt: { gt: new Date() } },
        data: {
          input: { ...input, ...(input.source !== 'shortcut' && { text: prompt }) },
          versions: { ...versions },
          contextPreview: {
            ...preview,
            routeHint: {
              environmentId: route.environmentId,
              agentCredentialId: route.agentCredentialId,
              model: route.model,
              effort: route.effort,
            },
          } as unknown as Prisma.InputJsonValue,
          reviewVersion: { increment: 1 },
        },
      })
      if (saved.count) {
        await replySafe('context review', ['Review the Slack context before starting.', ...preview.omissions].join('\n'), [
          { action_id: 'lunal_choose_route', value: request.id, label: 'Review Slack context' },
        ])
      }
      return
    }

    const chosenFiles = preview.files.filter((file) => fileIds.includes(file.id))
    if (chosenFiles.length !== fileIds.length) {
      await replySafe('invalid files', 'The file selection changed. Reopen Ask Lunal and select your files again.')
      return
    }
    const imported = await importSlackFiles(input, authorization, chosenFiles)
    if (chosenFiles.length) await checkCurrent()
    if (imported.omissions.length || retryingFiles) {
      const previous = request.fileReview as unknown as FileReview | null
      const fileReview: FileReview = {
        prompt,
        selection: route,
        requestedIds: previous?.requestedIds ?? fileIds,
        availableIds: imported.included.map(({ id }) => id),
        retryAt: imported.retryAt,
      }
      const saved = await prisma.slackTaskRequest.updateMany({
        where: { id: request.id, reviewVersion: request.reviewVersion, claimedAt: null, expiresAt: { gt: new Date() } },
        data: { fileReview, reviewVersion: { increment: 1 } },
      })
      if (saved.count) {
        const reference = slackReviewReference(request.id, request.reviewVersion + 1)
        const buttons: ReviewButton[] = [
          { action_id: 'lunal_continue_with_files', value: reference, label: 'Continue with available context' },
        ]
        if (fileReview.availableIds.length < fileReview.requestedIds.length) {
          buttons.push({ action_id: 'lunal_retry_files', value: reference, label: 'Retry selected files' })
        }
        const available = imported.included.map(({ name }) => name.slice(0, 75)).join(', ')
        await replySafe(
          'file review',
          [available ? `Files ready to copy: ${available}` : 'No selected files are available to copy.', ...imported.omissions]
            .join('\n')
            .slice(0, 2900),
          buttons,
        )
      }
      return
    }

    if (!(await claim(request))) return
    const taskId = `c${request.id.replaceAll('-', '').slice(0, 24)}`
    const origin = await slackThreadPermalink(input, authorization)
    const slackContext = preview.context.messages.length || imported.attachments.length ? { ...preview.context, ...origin } : undefined
    await createTask(
      lunalUserId,
      {
        id: taskId,
        prompt: redactSlackPrivateValues(prompt),
        slackContext,
        attachments: imported.attachments,
        environmentId: route.environmentId,
        agentCredentialId: route.agentCredentialId,
        model: route.model,
        effort: route.effort,
        access: 'confirm',
      },
      undefined,
      {
        preflight: async (repos) => {
          for (const repo of repos) await getRepoAccess(lunalUserId, repo.fullName, 'pull')
          await checkCurrent()
        },
        bind: async (tx, id, chatId) => {
          // Task and binding commit together, before sandbox setup starts.
          await tx.slackTaskBinding.create({
            data: {
              installationId: installation.id,
              channelId: input.channelId,
              threadTs: input.rootTs,
              activeThreadTs: input.rootTs,
              slackOwnerUserId: input.userId,
              sourceUrl: origin.threadUrl ?? origin.conversationUrl,
              ownerId: lunalUserId,
              taskId: id,
              chatId,
            },
          })
        },
      },
    )

    try {
      await checkCurrent()
      await syncSlackThreadCard(taskId, { create: true })
    } catch (error) {
      logSlackTaskFailure('task acknowledgement', request.id, error)
      await reply('Your task was started. The thread update could not be sent. Open Lunal to follow the run.').catch(
        (replyError: unknown) => logSlackTaskFailure('task acknowledgement fallback', request.id, replyError),
      )
    }
  } catch (error) {
    if (!(error instanceof HttpError) || error.status >= 500) logSlackTaskFailure('task request', request.id, error)
    await reply(
      error instanceof HttpError && error.status < 500
        ? error.code === 'task_exists'
          ? 'This thread already has a Lunal task. Follow up there or start in a new thread.'
          : error.message
        : 'Lunal couldn’t complete this Slack request. Check Lunal for an existing task before retrying.',
    ).catch((replyError: unknown) => logSlackTaskFailure('request feedback', request.id, replyError))
  }
}

export const dispatchSlackTaskEvent = async (input: SlackTaskInput) => {
  const connection = await slackTaskInstallation(input)
  if (!connection) return
  const prompt = slackEventPrompt(input.text, connection.installation.botUserId)
  const request = await createSlackTaskRequest(connection.installation.id, `message:${input.channelId}:${input.sourceTs}`, input)
  if (request) await runSlackRequest(input, request, prompt)
}

const readSubmission = async (interaction: Extract<Interaction, { type: 'view_submission' }>) => {
  const reference = parseSlackReviewReference(interaction.view.private_metadata)
  const found = await findSlackTaskRequest(reference.id, {
    teamId: interaction.team.id,
    userId: interaction.user.id,
    appId: interaction.api_app_id,
  })
  if (
    !found ||
    (found.request.reviewVersion ?? 0) !== reference.version ||
    !found.request.versions ||
    !found.request.choices ||
    found.request.fileReview
  ) {
    return { error: 'This request expired or was already submitted. Start again in Slack.' } as const
  }
  const fields = interaction.view.state.values
  const rawPrompt = fields.prompt?.value?.value?.trim()
  const prompt = rawPrompt && redactSlackPrivateValues(rawPrompt)
  const choices = found.request.choices as unknown as MenuChoices
  const selection = resolveSlackMenuSelection(
    choices,
    fields.environment?.value?.selected_option?.value ?? '',
    fields.agent?.value?.selected_option?.value ?? '',
  )
  if (!prompt || prompt.length > 3000 || (!selection && !choices.followUp)) {
    return { error: 'Enter a prompt and select the required task settings.' } as const
  }
  const fileIds = fields.files?.value?.selected_options?.map(({ value }) => value) ?? []
  const preview = found.request.contextPreview as unknown as SlackContextPreview | null
  if (new Set(fileIds).size !== fileIds.length || fileIds.some((id) => !preview?.files.some((file) => file.id === id))) {
    return { error: 'One or more selected files are no longer available. Reopen Ask Lunal.' } as const
  }
  return { found, prompt, selection, followUp: choices.followUp, followUpBindingId: choices.followUpBindingId, fileIds }
}

export const slackTaskSubmissionError = async (interaction: Extract<Interaction, { type: 'view_submission' }>) =>
  (await readSubmission(interaction)).error

export const dispatchSlackTaskInteraction = async (interaction: Interaction) => {
  const scope = { teamId: interaction.team.id, userId: interaction.user.id, appId: interaction.api_app_id }
  if (interaction.type === 'message_action') {
    const input = normalizeSlackShortcut(interaction)
    if (!input) return
    await openSlackTaskModal(interaction.trigger_id, scope, async () => {
      const connection = await slackTaskInstallation(scope)
      if (!connection) return null
      const pending = await createSlackTaskRequest(
        connection.installation.id,
        `shortcut:${hashSlackChallengeToken(interaction.trigger_id)}`,
        input,
      )
      return pending && { id: pending.id, input }
    })
    return
  }
  if (interaction.type === 'block_actions') {
    const action = interaction.actions[0]
    const channelId = interaction.container?.channel_id
    const channel = interaction.channel?.id
    if (channelId && channel && channelId !== channel) return
    const controlScope = { ...scope, channelId: channelId ?? channel, cardTs: interaction.container?.message_ts }
    switch (action.action_id) {
      case 'lunal_follow_up': {
        await openSlackTaskModal(interaction.trigger_id, scope, async () => {
          const target = await slackThreadControlTarget(controlScope, action.value)
          if (!target) return null
          if ('denied' in target) return { notice: slackControlOwnerNotice }
          if (!target.binding.activeThreadTs || target.version !== target.binding.controlVersion) {
            return { notice: await refreshStaleSlackCard(target.binding) }
          }
          if (!target.authorization.canSteer) return { notice: 'Follow-up steering is disabled for this Slack channel.' }
          const pending = await createSlackTaskRequest(
            target.binding.installationId,
            `follow-up:${hashSlackChallengeToken(interaction.trigger_id)}`,
            target.input,
          )
          return pending && { id: pending.id, input: target.input, versions: target.authorization.versions, bindingId: target.binding.id }
        })
        return
      }
      case 'lunal_stop':
      case 'lunal_mute':
      case 'lunal_unmute':
      case 'lunal_disconnect': {
        const result = await applySlackThreadControl(controlScope, action.action_id, action.value)
        if (result?.connection) await privateSlackReply(result.connection, result.input, result.text)
        return
      }
    }
    if (action.action_id !== 'lunal_choose_route') {
      const { id, version } = parseSlackReviewReference(action.value)
      if (action.action_id === 'lunal_retry_context') {
        if (interaction.view) await retrySlackContext(id, version, scope, interaction.view)
        return
      }
      const found = await findSlackTaskRequest(id, scope)
      const review = found?.request.fileReview as unknown as FileReview | null
      if (!found || found.request.reviewVersion !== version || !review) return
      const retry = action.action_id === 'lunal_retry_files'
      const fileIds = retry ? review.requestedIds : review.availableIds
      if (fileIds.length && review.retryAt > Date.now()) {
        const current = await authorizeSlackTaskInput(found.input, found.request.versions as unknown as SlackAuthorizationVersions)
        if (current.allowed) {
          const seconds = Math.max(1, Math.ceil((review.retryAt - Date.now()) / 1000))
          await privateSlackReply(current, found.input, `Slack is still limiting file downloads. Try again in ${seconds}s.`)
        }
        return
      }
      await runSlackRequest(found.input, found.request, review.prompt, review.selection, false, fileIds, retry)
      return
    }
    await openSlackTaskModal(interaction.trigger_id, scope, async () => {
      const found = await findSlackTaskRequest(interaction.actions[0].value, scope)
      return (
        found && {
          id: found.request.id,
          input: found.input,
          versions: found.request.versions as unknown as SlackAuthorizationVersions,
        }
      )
    })
    return
  }

  const submission = await readSubmission(interaction)
  if (submission.found) {
    const { found, prompt, selection, followUp, followUpBindingId, fileIds } = submission
    await runSlackRequest(found.input, found.request, prompt, selection ?? undefined, followUp, fileIds, false, followUpBindingId)
  }
}
