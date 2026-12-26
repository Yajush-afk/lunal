import { HttpError } from '../lib/http-error.js'
import { logSlackTaskFailure } from '../lib/slack-task-log.js'
import { prisma } from '../lib/prisma.js'
import type { SlackTaskInput, SlackThreadAction } from '../lib/slack-task-input.js'
import { authorizeBoundSlackInput, bindingSlackInput, syncSlackThreadCard } from './slack-thread-card.js'
import { slackTaskInstallation } from './slack-task-routing.js'
import { stopChat } from './task-service.js'

type ControlScope = Pick<SlackTaskInput, 'teamId' | 'appId' | 'userId'> & {
  channelId?: string
  cardTs?: string
}

export const slackThreadControlTarget = async (scope: ControlScope, reference: string) => {
  const [bindingId, version, expectedMessageId] = reference.split(':')
  if (!bindingId || !version || !scope.channelId || !scope.cardTs) return null
  const connection = await slackTaskInstallation(scope)
  if (!connection) return null
  const binding = await prisma.slackTaskBinding.findFirst({
    where: { id: bindingId, installationId: connection.installation.id, channelId: scope.channelId, cardTs: scope.cardTs },
  })
  if (!binding) return null
  const input = { ...bindingSlackInput(binding, scope), sourceTs: scope.cardTs }
  const authorization = await authorizeBoundSlackInput(binding, input)
  if (!authorization) return { denied: true as const, input, connection }
  return { binding, input, authorization, expectedMessageId, version: Number(version) }
}

export const slackControlOwnerNotice = 'Only the linked Lunal task owner can use these controls.'

export const refreshStaleSlackCard = async (
  binding: { taskId: string; id: string },
  notice = 'These thread controls changed. Use the latest Lunal card.',
) => {
  try {
    await syncSlackThreadCard(binding.taskId, { showMutedOrDisconnected: true, force: true })
    return notice
  } catch (error) {
    logSlackTaskFailure('refresh stale thread card', binding.id, error)
    return 'The Slack card could not refresh. Try the button again in a moment.'
  }
}

export const applySlackThreadControl = async (
  scope: ControlScope,
  action: Exclude<SlackThreadAction, 'lunal_follow_up'>,
  reference: string,
) => {
  const target = await slackThreadControlTarget(scope, reference)
  if (!target) return null
  if ('denied' in target) return target.input.isDm ? null : { ...target, text: slackControlOwnerNotice }
  const { binding, input, authorization, expectedMessageId, version } = target
  const response = (text: string) => ({ input, connection: authorization, text })
  const refreshStaleCard = async (notice?: string) => response(await refreshStaleSlackCard(binding, notice))
  if (binding.activeThreadTs === null || binding.controlVersion !== version) return refreshStaleCard()
  if (action === 'lunal_stop') {
    if (!expectedMessageId) return response('The stop action is missing its run. Use the latest Lunal card.')
    const active = await prisma.slackTaskBinding.findFirst({
      where: { id: binding.id, activeThreadTs: binding.threadTs, controlVersion: version },
      select: { id: true },
    })
    if (!active) return refreshStaleCard()
    try {
      await stopChat(binding.ownerId, binding.taskId, binding.chatId, expectedMessageId)
      return response('Stop requested for that run.')
    } catch (error) {
      if (error instanceof HttpError && error.code === 'slack_run_changed') return refreshStaleCard(error.message)
      throw error
    }
  }

  const updates = {
    lunal_mute: { mutedAt: new Date() },
    lunal_unmute: { mutedAt: null },
    lunal_disconnect: { activeThreadTs: null, disconnectedThreadTs: binding.threadTs, threadTs: `disconnected:${binding.id}` },
  }
  const saved = await prisma.slackTaskBinding.updateMany({
    where: { id: binding.id, activeThreadTs: binding.threadTs, controlVersion: version },
    data: { ...updates[action], controlVersion: { increment: 1 } },
  })
  if (!saved.count) return refreshStaleCard()
  const notices = {
    lunal_mute: 'Slack updates are muted. You can still follow up in this thread.',
    lunal_unmute: 'Slack updates are unmuted.',
    lunal_disconnect: 'This thread is disconnected. Your task is still available in Lunal.',
  }
  try {
    await syncSlackThreadCard(binding.taskId, { showMutedOrDisconnected: true })
    return response(notices[action])
  } catch (error) {
    logSlackTaskFailure('thread control card', binding.id, error)
    return response(`${notices[action]} The Slack card could not refresh.`)
  }
}
