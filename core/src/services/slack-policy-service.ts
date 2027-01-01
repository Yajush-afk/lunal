import type { SlackChannelRuleView, SlackIdentityLinkView, SlackInstallationView, SlackOutputMode } from '@lunal/shared'
import { slackConfigured, slackEnabled } from '../config/env.js'
import { badRequest, notFoundError } from '../lib/http-error.js'
import { prisma } from '../lib/prisma.js'
import { slackConversationsInfo, slackConversationsList, SlackError } from '../lib/slack-client.js'
import {
  decryptSlackBotCredential,
  normalizeSlackScopes,
  slackCapabilitiesFromScopes,
  toSlackChannelRuleView,
  toSlackIdentityLinkView,
  toSlackInstallationView,
} from '../lib/slack.js'
import { requireSlackIntegrationAdmin } from './slack-auth-service.js'
import { mapSlackClientError } from './slack-install-service.js'
import { markSlackInstallationReconnectRequired } from './slack-revocation-service.js'

export interface SlackWorkspaceSummaryView {
  installation: SlackInstallationView
  link: SlackIdentityLinkView | null
  channelRules: SlackChannelRuleView[]
  scopeWarnings: string[]
}

export interface SlackOverviewView {
  configured: boolean
  enabled: boolean
  installAvailable: boolean
  installations: SlackWorkspaceSummaryView[]
}

export interface SlackAvailableChannelView {
  id: string
  name: string | null
  isPrivate: boolean
}

export const computeScopeWarnings = (installation: {
  grantedScopes: readonly string[]
  dmEnabled: boolean
  threadContextEnabled: boolean
  fileImportEnabled: boolean
}): string[] => {
  const warnings: string[] = []
  const caps = slackCapabilitiesFromScopes(normalizeSlackScopes(installation.grantedScopes))
  if (
    installation.threadContextEnabled &&
    !caps.publicChannelHistory &&
    !caps.privateChannelHistory &&
    !(installation.dmEnabled && caps.dms)
  ) {
    warnings.push('Thread context is enabled, but no permitted conversation has a history scope.')
  }
  if (installation.fileImportEnabled && !caps.fileImport) {
    warnings.push('File import is enabled, but files:read is not granted. Reauthorize Slack with files:read to resume file import.')
  }
  return warnings
}

const isSlackConnect = (channel: { isShared: boolean; isExtShared: boolean; isOrgShared: boolean }) =>
  channel.isShared || channel.isExtShared || channel.isOrgShared

const assertOwnedEnvironment = async (userId: string, environmentId: string | null | undefined) => {
  if (!environmentId) return
  const envRow = await prisma.environment.findFirst({
    where: { id: environmentId, userId },
    select: { id: true },
  })
  if (!envRow) throw notFoundError('Environment not found.')
}

const assertOwnedAgentCredential = async (userId: string, credentialId: string | null | undefined) => {
  if (!credentialId) return
  const cred = await prisma.providerCredential.findFirst({
    where: { id: credentialId, userId, kind: 'AGENT' },
    select: { id: true },
  })
  if (!cred) throw notFoundError('Agent credential not found.')
}

const loadActiveBotToken = (installation: { id: string; slackTeamId: string; status: string; secret: string | null }): string => {
  if (installation.status !== 'ACTIVE' || !installation.secret) {
    throw badRequest('installation_inactive', 'This Slack workspace must be active before querying channels.')
  }
  return decryptSlackBotCredential(installation.id, installation.slackTeamId, installation.secret).botToken
}

const mapChannelLookupError = async (error: unknown, installation: { id: string; version: number }): Promise<never> => {
  if (error instanceof SlackError) {
    if (error.isRevokedToken) {
      await markSlackInstallationReconnectRequired({
        installationId: installation.id,
        expectedVersion: installation.version,
        reason: error.code,
      })
    }
    if (error.code === 'not_in_channel') {
      throw badRequest('bot_not_in_channel', 'Invite the Lunal app to this channel before configuring it.')
    }
    if (error.code === 'channel_not_found') {
      throw badRequest('channel_not_found', 'Slack channel not found, or the Lunal app cannot access it.')
    }
  }
  return mapSlackClientError(error)
}

/**
 * Lists only Slack workspaces where the caller is an integration admin or has
 * an active personal link. Never leaks secrets, other workspaces, or admin-only
 * policy fields to non-admin linked members.
 */
export const getSlackOverview = async (userId: string): Promise<SlackOverviewView> => {
  const installations = await prisma.slackInstallation.findMany({
    where: {
      OR: [{ admins: { some: { userId } } }, { identityLinks: { some: { userId, status: 'ACTIVE' } } }],
    },
    orderBy: { createdAt: 'asc' },
    include: {
      admins: { where: { userId }, select: { id: true } },
      identityLinks: { where: { userId, status: 'ACTIVE' } },
      channelRules: { orderBy: [{ channelName: 'asc' }, { slackChannelId: 'asc' }] },
    },
  })

  return {
    configured: slackConfigured,
    enabled: slackEnabled,
    installAvailable: slackEnabled,
    installations: installations.map((installation) => {
      const isAdmin = installation.admins.length > 0
      const link = installation.identityLinks[0] ?? null
      return {
        installation: toSlackInstallationView(installation, { isAdmin }),
        link: link ? toSlackIdentityLinkView(link) : null,
        channelRules: isAdmin ? installation.channelRules.map(toSlackChannelRuleView) : [],
        scopeWarnings: isAdmin ? computeScopeWarnings(installation) : [],
      }
    }),
  }
}

/**
 * Returns one installation's details to an integration admin or an actively
 * linked member. Non-members receive 404 to prevent workspace ID probing.
 */
export const getSlackInstallationDetail = async (installationId: string, userId: string): Promise<SlackWorkspaceSummaryView> => {
  const installation = await prisma.slackInstallation.findUnique({
    where: { id: installationId },
    include: {
      admins: { where: { userId }, select: { id: true } },
      identityLinks: { where: { userId, status: 'ACTIVE' } },
      channelRules: { orderBy: [{ channelName: 'asc' }, { slackChannelId: 'asc' }] },
    },
  })
  if (!installation) throw notFoundError('Slack installation not found.')

  const isAdmin = installation.admins.length > 0
  const link = installation.identityLinks[0] ?? null
  if (!isAdmin && !link) {
    throw notFoundError('Slack installation not found.')
  }

  return {
    installation: toSlackInstallationView(installation, { isAdmin }),
    link: link ? toSlackIdentityLinkView(link) : null,
    channelRules: isAdmin ? installation.channelRules.map(toSlackChannelRuleView) : [],
    scopeWarnings: isAdmin ? computeScopeWarnings(installation) : [],
  }
}

export interface UpdateSlackWorkspacePolicyInput {
  dmEnabled?: boolean
  threadContextEnabled?: boolean
  fileImportEnabled?: boolean
  defaultOutputMode?: SlackOutputMode
  restrictToAllowedUsers?: boolean
  allowedSlackUserIds?: string[]
  defaultAgentCredentialId?: string | null
  defaultModel?: string | null
  defaultEffort?: string | null
}

/**
 * Updates workspace-level Slack policy (admin-only), validates optional scopes
 * before enabling context/file features, and bumps `policyVersion`.
 */
export const updateSlackWorkspacePolicy = async (
  installationId: string,
  actorUserId: string,
  patch: UpdateSlackWorkspacePolicyInput,
): Promise<SlackWorkspaceSummaryView> => {
  await requireSlackIntegrationAdmin(installationId, actorUserId)
  if (patch.defaultAgentCredentialId !== undefined) {
    await assertOwnedAgentCredential(actorUserId, patch.defaultAgentCredentialId)
  }

  const normalizedAllowed =
    patch.allowedSlackUserIds === undefined ? undefined : [...new Set(patch.allowedSlackUserIds.map((id) => id.trim()).filter(Boolean))]

  const updated = await prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "SlackInstallation" WHERE "id" = ${installationId} FOR UPDATE
    `
    if (!locked[0]) throw notFoundError('Slack installation not found.')

    const admin = await tx.slackIntegrationAdmin.findUnique({
      where: { installationId_userId: { installationId, userId: actorUserId } },
      select: { id: true },
    })
    if (!admin) throw notFoundError('Slack installation not found.')

    const current = await tx.slackInstallation.findUniqueOrThrow({ where: { id: installationId } })
    const caps = slackCapabilitiesFromScopes(normalizeSlackScopes(current.grantedScopes))

    const canImportDmContext = (patch.dmEnabled ?? current.dmEnabled) && caps.dms
    if (patch.threadContextEnabled === true && !caps.publicChannelHistory && !caps.privateChannelHistory && !canImportDmContext) {
      throw badRequest(
        'missing_optional_scope',
        'Enable bot DMs or reauthorize Slack with channels:history or groups:history before turning on thread context.',
      )
    }
    if (patch.fileImportEnabled === true && !caps.fileImport) {
      throw badRequest(
        'missing_optional_scope',
        'Enabling file import requires the files:read scope. Reauthorize Slack with files:read first.',
      )
    }

    const saved = await tx.slackInstallation.update({
      where: { id: installationId },
      data: {
        ...(patch.dmEnabled !== undefined && { dmEnabled: patch.dmEnabled }),
        ...(patch.threadContextEnabled !== undefined && { threadContextEnabled: patch.threadContextEnabled }),
        ...(patch.fileImportEnabled !== undefined && { fileImportEnabled: patch.fileImportEnabled }),
        ...(patch.defaultOutputMode !== undefined && { defaultOutputMode: patch.defaultOutputMode }),
        ...(patch.restrictToAllowedUsers !== undefined && { restrictToAllowedUsers: patch.restrictToAllowedUsers }),
        ...(normalizedAllowed !== undefined && { allowedSlackUserIds: normalizedAllowed }),
        ...(patch.defaultAgentCredentialId !== undefined && { defaultAgentCredentialId: patch.defaultAgentCredentialId }),
        ...(patch.defaultModel !== undefined && { defaultModel: patch.defaultModel }),
        ...(patch.defaultEffort !== undefined && { defaultEffort: patch.defaultEffort }),
        policyVersion: { increment: 1 },
      },
      include: {
        identityLinks: { where: { userId: actorUserId, status: 'ACTIVE' } },
        channelRules: { orderBy: [{ channelName: 'asc' }, { slackChannelId: 'asc' }] },
      },
    })

    await tx.slackAdminAuditEvent.create({
      data: {
        installationId,
        actorUserId,
        action: 'POLICY_UPDATED',
        metadata: {
          slackTeamId: saved.slackTeamId,
          policyVersion: saved.policyVersion,
          fields: Object.keys(patch),
        },
      },
    })

    return saved
  })

  return {
    installation: toSlackInstallationView(updated, { isAdmin: true }),
    link: updated.identityLinks[0] ? toSlackIdentityLinkView(updated.identityLinks[0]) : null,
    channelRules: updated.channelRules.map(toSlackChannelRuleView),
    scopeWarnings: computeScopeWarnings(updated),
  }
}

/**
 * Lists non-Slack-Connect, non-archived channels the bot is a member of
 * (admin-only). Returns IDs, names, and privacy flags only.
 */
export const listAvailableSlackChannels = async (installationId: string, actorUserId: string): Promise<SlackAvailableChannelView[]> => {
  const { installation } = await requireSlackIntegrationAdmin(installationId, actorUserId)
  const botToken = loadActiveBotToken(installation)

  let channels
  try {
    channels = await slackConversationsList(botToken)
  } catch (error) {
    return mapChannelLookupError(error, installation)
  }

  return channels
    .filter((channel) => channel.isMember && !channel.isArchived && !isSlackConnect(channel))
    .map((channel) => ({
      id: channel.id,
      name: channel.name,
      isPrivate: channel.isPrivate,
    }))
}

export interface UpsertSlackChannelRuleInput {
  enabled?: boolean
  allowSteering?: boolean
  threadContextEnabled?: boolean | null
  fileImportEnabled?: boolean | null
  outputMode?: SlackOutputMode | null
  defaultEnvironmentId?: string | null
  defaultAgentCredentialId?: string | null
  defaultModel?: string | null
  defaultEffort?: string | null
}

/**
 * Creates or updates a channel policy rule keyed by immutable Slack channel ID
 * (admin-only). Rejects Slack Connect channels, inaccessible channels, and
 * optional capabilities whose exact required scope is missing.
 */
export const upsertSlackChannelRule = async (
  installationId: string,
  actorUserId: string,
  slackChannelId: string,
  input: UpsertSlackChannelRuleInput,
): Promise<SlackChannelRuleView> => {
  const { installation } = await requireSlackIntegrationAdmin(installationId, actorUserId)
  if (input.defaultEnvironmentId !== undefined) {
    await assertOwnedEnvironment(actorUserId, input.defaultEnvironmentId)
  }
  if (input.defaultAgentCredentialId !== undefined) {
    await assertOwnedAgentCredential(actorUserId, input.defaultAgentCredentialId)
  }

  // Allow admins to immediately disable an existing rule even if the channel was
  // archived or the bot was removed from it.
  const disableOnly =
    input.enabled === false && input.allowSteering !== true && input.threadContextEnabled !== true && input.fileImportEnabled !== true

  if (disableOnly) {
    const existingRule = await prisma.slackChannelRule.findUnique({
      where: {
        installationId_slackChannelId: {
          installationId,
          slackChannelId,
        },
      },
      select: { id: true },
    })
    if (existingRule) {
      const saved = await prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<{ id: string; slackTeamId: string }[]>`
          SELECT id, "slackTeamId" FROM "SlackInstallation" WHERE "id" = ${installationId} FOR UPDATE
        `
        const inst = locked[0]
        if (!inst) throw notFoundError('Slack installation not found.')
        const admin = await tx.slackIntegrationAdmin.findUnique({
          where: { installationId_userId: { installationId, userId: actorUserId } },
          select: { id: true },
        })
        if (!admin) throw notFoundError('Slack installation not found.')

        const rule = await tx.slackChannelRule.update({
          where: { id: existingRule.id },
          data: {
            enabled: false,
            ...(input.allowSteering !== undefined && { allowSteering: input.allowSteering }),
            ...(input.threadContextEnabled !== undefined && { threadContextEnabled: input.threadContextEnabled }),
            ...(input.fileImportEnabled !== undefined && { fileImportEnabled: input.fileImportEnabled }),
            ...(input.outputMode !== undefined && { outputMode: input.outputMode }),
            ...(input.defaultEnvironmentId !== undefined && { defaultEnvironmentId: input.defaultEnvironmentId }),
            ...(input.defaultAgentCredentialId !== undefined && {
              defaultAgentCredentialId: input.defaultAgentCredentialId,
            }),
            ...(input.defaultModel !== undefined && { defaultModel: input.defaultModel }),
            ...(input.defaultEffort !== undefined && { defaultEffort: input.defaultEffort }),
            policyVersion: { increment: 1 },
          },
        })

        await tx.slackInstallation.update({
          where: { id: installationId },
          data: { policyVersion: { increment: 1 } },
        })

        await tx.slackAdminAuditEvent.create({
          data: {
            installationId,
            actorUserId,
            action: 'CHANNEL_UPDATED',
            metadata: {
              slackTeamId: inst.slackTeamId,
              slackChannelId: rule.slackChannelId,
              enabled: rule.enabled,
              channelPolicyVersion: rule.policyVersion,
            },
          },
        })

        return rule
      })
      return toSlackChannelRuleView(saved)
    }
  }

  const botToken = loadActiveBotToken(installation)
  let info
  try {
    info = await slackConversationsInfo(botToken, slackChannelId)
  } catch (error) {
    return mapChannelLookupError(error, installation)
  }

  if (isSlackConnect(info)) {
    throw badRequest('slack_connect_not_supported', 'Slack Connect and externally shared channels cannot be enabled for Lunal.')
  }
  if (info.isArchived) {
    throw badRequest('channel_archived', 'Archived channels cannot be configured for Lunal.')
  }
  if (!info.isMember) {
    throw badRequest('bot_not_in_channel', 'Invite the Lunal app to this channel before configuring it.')
  }

  const saved = await prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "SlackInstallation" WHERE "id" = ${installationId} FOR UPDATE
    `
    if (!locked[0]) throw notFoundError('Slack installation not found.')

    const admin = await tx.slackIntegrationAdmin.findUnique({
      where: { installationId_userId: { installationId, userId: actorUserId } },
      select: { id: true },
    })
    if (!admin) throw notFoundError('Slack installation not found.')

    const currentInst = await tx.slackInstallation.findUniqueOrThrow({ where: { id: installationId } })
    const caps = slackCapabilitiesFromScopes(normalizeSlackScopes(currentInst.grantedScopes))

    const existing = await tx.slackChannelRule.findUnique({
      where: {
        installationId_slackChannelId: {
          installationId,
          slackChannelId: info.id,
        },
      },
    })

    const nextEnabled = input.enabled !== undefined ? input.enabled : (existing?.enabled ?? false)
    const nextThreadContextOverride =
      input.threadContextEnabled !== undefined ? input.threadContextEnabled : (existing?.threadContextEnabled ?? null)
    const effectiveThreadContext = nextThreadContextOverride ?? currentInst.threadContextEnabled

    if (input.threadContextEnabled === true || (nextEnabled && effectiveThreadContext)) {
      const hasHistory = info.isPrivate ? caps.privateChannelHistory : caps.publicChannelHistory
      if (!hasHistory) {
        const needed = info.isPrivate ? 'groups:history' : 'channels:history'
        throw badRequest(
          'missing_optional_scope',
          `Thread context on this channel requires the ${needed} scope. Reauthorize Slack with ${needed} first, or disable thread context on this channel.`,
        )
      }
    }

    const nextFileImportOverride = input.fileImportEnabled !== undefined ? input.fileImportEnabled : (existing?.fileImportEnabled ?? null)
    const effectiveFileImport = nextFileImportOverride ?? currentInst.fileImportEnabled

    if ((input.fileImportEnabled === true || (nextEnabled && effectiveFileImport)) && !caps.fileImport) {
      throw badRequest(
        'missing_optional_scope',
        'File import requires the files:read scope. Reauthorize Slack with files:read first, or disable file import on this channel.',
      )
    }

    const rule = existing
      ? await tx.slackChannelRule.update({
          where: { id: existing.id },
          data: {
            channelName: info.name ?? existing.channelName,
            ...(input.enabled !== undefined && { enabled: input.enabled }),
            ...(input.allowSteering !== undefined && { allowSteering: input.allowSteering }),
            ...(input.threadContextEnabled !== undefined && { threadContextEnabled: input.threadContextEnabled }),
            ...(input.fileImportEnabled !== undefined && { fileImportEnabled: input.fileImportEnabled }),
            ...(input.outputMode !== undefined && { outputMode: input.outputMode }),
            ...(input.defaultEnvironmentId !== undefined && { defaultEnvironmentId: input.defaultEnvironmentId }),
            ...(input.defaultAgentCredentialId !== undefined && {
              defaultAgentCredentialId: input.defaultAgentCredentialId,
            }),
            ...(input.defaultModel !== undefined && { defaultModel: input.defaultModel }),
            ...(input.defaultEffort !== undefined && { defaultEffort: input.defaultEffort }),
            policyVersion: { increment: 1 },
          },
        })
      : await tx.slackChannelRule.create({
          data: {
            installationId,
            slackTeamId: currentInst.slackTeamId,
            slackChannelId: info.id,
            channelName: info.name,
            enabled: input.enabled ?? false,
            allowSteering: input.allowSteering ?? false,
            threadContextEnabled: input.threadContextEnabled ?? null,
            fileImportEnabled: input.fileImportEnabled ?? null,
            outputMode: input.outputMode ?? null,
            defaultEnvironmentId: input.defaultEnvironmentId ?? null,
            defaultAgentCredentialId: input.defaultAgentCredentialId ?? null,
            defaultModel: input.defaultModel ?? null,
            defaultEffort: input.defaultEffort ?? null,
            policyVersion: 1,
          },
        })

    await tx.slackInstallation.update({
      where: { id: installationId },
      data: { policyVersion: { increment: 1 } },
    })

    await tx.slackAdminAuditEvent.create({
      data: {
        installationId,
        actorUserId,
        action: 'CHANNEL_UPDATED',
        metadata: {
          slackTeamId: currentInst.slackTeamId,
          slackChannelId: rule.slackChannelId,
          enabled: rule.enabled,
          channelPolicyVersion: rule.policyVersion,
        },
      },
    })

    return rule
  })

  if (saved.enabled && input.allowSteering !== undefined) {
    const { syncSlackThreadCard } = await import('./slack-thread-card.js')
    const { logSlackTaskFailure } = await import('../lib/slack-task-log.js')
    const bindings = await prisma.slackTaskBinding.findMany({
      where: { installationId, channelId: saved.slackChannelId, activeThreadTs: { not: null }, cardTs: { not: null } },
      select: { taskId: true },
    })
    // Update controls for muted threads too, without resuming automatic updates.
    for (const { taskId } of bindings) {
      void syncSlackThreadCard(taskId, { showMutedOrDisconnected: true }).catch((error) =>
        logSlackTaskFailure('steering policy refresh', taskId, error),
      )
    }
  }
  return toSlackChannelRuleView(saved)
}

/** Deletes a channel rule by immutable Slack channel ID (admin-only) and bumps workspace policyVersion. */
export const deleteSlackChannelRule = async (installationId: string, actorUserId: string, slackChannelId: string): Promise<void> => {
  await requireSlackIntegrationAdmin(installationId, actorUserId)

  await prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<{ id: string; slackTeamId: string }[]>`
      SELECT id, "slackTeamId" FROM "SlackInstallation" WHERE "id" = ${installationId} FOR UPDATE
    `
    const installation = locked[0]
    if (!installation) throw notFoundError('Slack installation not found.')

    const admin = await tx.slackIntegrationAdmin.findUnique({
      where: { installationId_userId: { installationId, userId: actorUserId } },
      select: { id: true },
    })
    if (!admin) throw notFoundError('Slack installation not found.')

    const deleted = await tx.slackChannelRule.deleteMany({
      where: { installationId, slackChannelId },
    })
    if (deleted.count === 0) throw notFoundError('Channel rule not found.')

    await tx.slackInstallation.update({
      where: { id: installationId },
      data: { policyVersion: { increment: 1 } },
    })

    await tx.slackAdminAuditEvent.create({
      data: {
        installationId,
        actorUserId,
        action: 'CHANNEL_DELETED',
        metadata: {
          slackTeamId: installation.slackTeamId,
          slackChannelId,
        },
      },
    })
  })
}

/** Updates only the calling user's personal default environment for one workspace link. */
export const updatePersonalSlackLinkDefaults = async (input: {
  installationId: string
  userId: string
  defaultEnvironmentId: string | null
}): Promise<SlackIdentityLinkView> => {
  const updated = await prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "SlackInstallation" WHERE "id" = ${input.installationId} FOR UPDATE
    `
    if (!locked[0]) throw notFoundError('Slack installation not found.')

    if (input.defaultEnvironmentId) {
      const envRow = await tx.environment.findFirst({
        where: { id: input.defaultEnvironmentId, userId: input.userId },
        select: { id: true },
      })
      if (!envRow) throw notFoundError('Environment not found.')
    }

    const res = await tx.slackIdentityLink.updateMany({
      where: {
        installationId: input.installationId,
        userId: input.userId,
        status: 'ACTIVE',
      },
      data: { defaultEnvironmentId: input.defaultEnvironmentId },
    })
    if (res.count !== 1) {
      throw notFoundError('No active Slack link found for this workspace.')
    }

    return tx.slackIdentityLink.findUniqueOrThrow({
      where: {
        installationId_userId: {
          installationId: input.installationId,
          userId: input.userId,
        },
      },
    })
  })
  return toSlackIdentityLinkView(updated)
}
