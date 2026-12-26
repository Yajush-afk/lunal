import type { SlackAuthorizationVersions } from '@lunal/shared'
import { listAgents } from '../agents/registry.js'
import type { SlackTaskInput } from '../lib/slack-task-input.js'
import { prisma } from '../lib/prisma.js'
import { slackConversationsInfo, SlackError, type SlackChannelInfo } from '../lib/slack-client.js'
import { decryptSlackBotCredential } from '../lib/slack.js'
import { authorizeSlackAction } from './slack-auth-service.js'
import { markSlackInstallationReconnectRequired } from './slack-revocation-service.js'

export type SlackTaskSelection = { environmentId?: string; agentCredentialId?: string; model?: string; effort?: string }
type AgentChoice = { id: string; label: string; models: Array<{ id: string; label: string; efforts?: string[] }>; efforts: string[] }
export type SlackTaskChoices = { environments: Array<{ id: string; name: string }>; agents: AgentChoice[] }

export type SlackRoute =
  | { kind: 'ready'; environmentId: string; agentCredentialId: string; model?: string; effort?: string }
  | { kind: 'choose' | 'blocked'; message: string }

const supportedEfforts = (choices: SlackTaskChoices, agentId: string | null | undefined, modelId: string | null | undefined) => {
  const agent = agentId ? choices.agents.find(({ id }) => id === agentId) : choices.agents.length === 1 ? choices.agents[0] : undefined
  if (!agent) return undefined
  const model = modelId ? agent.models.find(({ id }) => id === modelId) : agent.models[0]
  if (modelId && !model) return undefined
  return model?.efforts ?? agent.efforts
}

export const selectSlackRoute = (
  choices: SlackTaskChoices,
  defaults: SlackTaskSelection & { effort?: string },
  selected: SlackTaskSelection = {},
): SlackRoute => {
  if (!choices.environments.length) return { kind: 'blocked', message: 'Create a Lunal environment with a repository first.' }
  if (!choices.agents.length) return { kind: 'blocked', message: 'Connect a supported coding agent in Lunal first.' }

  const environmentId = selected.environmentId ?? defaults.environmentId
  if (!choices.environments.some((env) => env.id === environmentId) || !environmentId) {
    return { kind: 'choose', message: 'Choose an environment you can access before starting the task.' }
  }

  const agentId = selected.agentCredentialId ?? defaults.agentCredentialId
  const agent = agentId ? choices.agents.find(({ id }) => id === agentId) : choices.agents.length === 1 ? choices.agents[0] : undefined
  if (!agent) return { kind: 'choose', message: 'Choose one of your connected agents before starting the task.' }

  // An explicit agent choice supersedes the saved model and effort unless it matches the saved default.
  const keptDefaultAgent = !selected.agentCredentialId || selected.agentCredentialId === defaults.agentCredentialId
  const keptDefaultModel = !selected.agentCredentialId || (selected.model ?? undefined) === (defaults.model ?? undefined)
  const requestedModel = selected.model ?? (selected.agentCredentialId ? undefined : defaults.model)
  const model = requestedModel ? agent.models.find(({ id }) => id === requestedModel) : agent.models[0]
  if (requestedModel && !model) return { kind: 'choose', message: 'Choose a model supported by the selected agent.' }
  const allowedEfforts = model?.efforts ?? agent.efforts
  const rawEffort = selected.effort ?? (keptDefaultAgent && keptDefaultModel ? defaults.effort : undefined)
  // On a submitted form, drop an unsupported saved effort so the task starts with the model's default.
  const effort = rawEffort && !allowedEfforts.includes(rawEffort) && selected.agentCredentialId ? undefined : rawEffort
  if (effort && !allowedEfforts.includes(effort)) {
    return { kind: 'choose', message: 'The saved effort is incompatible. Choose an agent and model to use their default effort.' }
  }

  return { kind: 'ready', environmentId, agentCredentialId: agent.id, model: model?.id, effort }
}

/** Cheap lookup for opening a Slack modal before the trigger expires. */
export const slackTaskInstallation = async (input: Pick<SlackTaskInput, 'teamId' | 'appId'>) => {
  const installation = await prisma.slackInstallation.findUnique({ where: { slackTeamId: input.teamId } })
  if (!installation?.secret || installation.status !== 'ACTIVE') return null
  if (input.appId && installation.appId && input.appId !== installation.appId) return null
  return {
    installation,
    token: decryptSlackBotCredential(installation.id, input.teamId, installation.secret).botToken,
  }
}

export type SlackTaskConnection = NonNullable<Awaited<ReturnType<typeof slackTaskInstallation>>>

export const withSlackTaskToken = async <T>(
  { installation, token }: SlackTaskConnection,
  operation: (token: string) => Promise<T>,
): Promise<T> => {
  try {
    return await operation(token)
  } catch (error) {
    if (error instanceof SlackError && error.isRevokedToken) {
      await markSlackInstallationReconnectRequired({
        installationId: installation.id,
        expectedVersion: installation.version,
        reason: error.code,
      })
    }
    throw error
  }
}

export const authorizeSlackTaskInput = async (
  input: SlackTaskInput,
  expectedVersions?: SlackAuthorizationVersions,
  requireSteering = false,
  verifyBoundDm = false,
) => {
  const decision = await authorizeSlackAction({
    slackTeamId: input.teamId,
    slackUserId: input.userId,
    channelId: input.channelId,
    isDm: input.isDm,
    requiredScope:
      input.source === 'mention'
        ? 'mentions'
        : input.source === 'shortcut'
          ? 'slashCommands'
          : input.source === 'thread_control'
            ? 'posting'
            : 'dms',
    requireSteering,
    expectedVersions,
  })
  if (!decision.allowed) return decision
  if (!decision.capabilities.posting) {
    return { allowed: false as const, message: 'Ask the workspace admin to reconnect Slack with permission to post replies.' }
  }

  const connection = await slackTaskInstallation(input)
  if (!connection || connection.installation.version !== decision.versions.installationVersion) {
    return { allowed: false as const, message: 'The Slack workspace connection changed. Try again.' }
  }

  // Verify that the conversation still belongs to a supported Slack audience.
  const dmDenial = { allowed: false as const, canReply: false as const, message: 'Use Ask Lunal in a direct message with the Lunal app.' }
  const channelDenial = {
    allowed: false as const,
    canReply: false as const,
    message: 'Lunal can start tasks only in invited, active channels in this workspace.',
  }
  const sharedChannelDenial = { allowed: false as const, message: 'Lunal can start tasks only in internal channels in this workspace.' }
  let channel: SlackChannelInfo | undefined
  if (!input.isDm || input.source === 'shortcut' || verifyBoundDm) {
    try {
      channel = await withSlackTaskToken(connection, (token) => slackConversationsInfo(token, input.channelId))
      if (input.isDm) {
        if (channel.id !== input.channelId || !channel.isIm || channel.dmUserId !== input.userId) return dmDenial
      } else if (channel.id !== input.channelId || !channel.isMember || channel.isArchived) {
        return channelDenial
      } else if (channel.isShared || channel.isExtShared || channel.isOrgShared) {
        return sharedChannelDenial
      }
    } catch (error) {
      if (error instanceof SlackError) {
        if (error.code === 'channel_not_found' || error.code === 'not_in_channel') return input.isDm ? dmDenial : channelDenial
        if (error.isRevokedToken) {
          return {
            allowed: false as const,
            canReply: false as const,
            message: 'Ask a workspace admin to reconnect the Lunal app in Slack.',
          }
        }
      }
      throw error
    }
  }

  return { ...decision, ...connection, channel }
}

type SavedAgentDefaults = {
  defaultAgentCredentialId: string | null
  defaultModel: string | null
  defaultEffort: string | null
}

export const resolveSlackDefaults = (
  choices: SlackTaskChoices,
  channel: (SavedAgentDefaults & { defaultEnvironmentId: string | null }) | null,
  workspace: SavedAgentDefaults,
  personalEnvironmentId?: string | null,
) => {
  const environmentId = [channel?.defaultEnvironmentId, personalEnvironmentId].find((candidate) =>
    choices.environments.some(({ id }) => id === candidate),
  )
  const usableAgent = (credentialId: string | null | undefined) =>
    credentialId ? choices.agents.some(({ id }) => id === credentialId) : false
  const workspaceUsable = workspace.defaultAgentCredentialId
    ? usableAgent(workspace.defaultAgentCredentialId)
    : Boolean(workspace.defaultModel || workspace.defaultEffort)

  if (channel?.defaultAgentCredentialId && usableAgent(channel.defaultAgentCredentialId)) {
    return {
      environmentId: environmentId ?? undefined,
      agentCredentialId: channel.defaultAgentCredentialId,
      model: channel.defaultModel ?? undefined,
      effort: channel.defaultEffort ?? undefined,
    }
  }
  if (channel && !channel.defaultAgentCredentialId && (channel.defaultModel || channel.defaultEffort)) {
    // Channel left the agent on "Use workspace default": keep a usable workspace
    // agent and layer the channel's model/effort overrides onto it.
    const agentCredentialId = workspaceUsable ? (workspace.defaultAgentCredentialId ?? undefined) : undefined
    const model = channel.defaultModel ?? (workspaceUsable ? (workspace.defaultModel ?? undefined) : undefined)
    const inheritedEffort =
      workspaceUsable && workspace.defaultEffort && supportedEfforts(choices, agentCredentialId, model)?.includes(workspace.defaultEffort)
        ? workspace.defaultEffort
        : undefined
    return {
      environmentId: environmentId ?? undefined,
      agentCredentialId,
      model,
      effort: channel.defaultEffort ?? inheritedEffort,
    }
  }
  return {
    environmentId: environmentId ?? undefined,
    agentCredentialId: workspaceUsable ? (workspace.defaultAgentCredentialId ?? undefined) : undefined,
    model: workspaceUsable ? (workspace.defaultModel ?? undefined) : undefined,
    effort: workspaceUsable ? (workspace.defaultEffort ?? undefined) : undefined,
  }
}

export const loadSlackTaskRouting = async (input: SlackTaskInput, userId: string, installationId: string) => {
  const [installation, link, rule, environments, credentials] = await Promise.all([
    prisma.slackInstallation.findUniqueOrThrow({ where: { id: installationId } }),
    prisma.slackIdentityLink.findUnique({ where: { slackTeamId_slackUserId: { slackTeamId: input.teamId, slackUserId: input.userId } } }),
    input.isDm
      ? null
      : prisma.slackChannelRule.findUnique({
          where: { installationId_slackChannelId: { installationId, slackChannelId: input.channelId } },
        }),
    prisma.environment.findMany({ where: { userId }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    prisma.providerCredential.findMany({
      where: { userId, kind: 'AGENT', status: 'VALID' },
      select: { id: true, label: true, provider: true, models: true },
      orderBy: [{ label: 'asc' }, { id: 'asc' }],
    }),
  ])
  const catalog = new Map(listAgents().map((agent) => [agent.id, agent]))
  const agents = credentials.flatMap((credential): AgentChoice[] => {
    const definition = catalog.get(credential.provider)
    if (!definition) return []
    const models =
      Array.isArray(credential.models) && credential.models.length
        ? (credential.models as unknown as AgentChoice['models'])
        : definition.models
    return [{ id: credential.id, label: credential.label, models, efforts: definition.efforts }]
  })

  const choices = { environments, agents }
  return { choices, defaults: resolveSlackDefaults(choices, rule, installation, link?.defaultEnvironmentId) }
}
