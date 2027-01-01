import type { SlackAuthorizationDecision, SlackAuthorizationVersions, SlackCapabilityFlags } from '@lunal/shared'
import { slackEnabled } from '../config/env.js'
import type { SlackInstallation } from '../generated/prisma/client.js'
import { forbidden, notFoundError } from '../lib/http-error.js'
import { prisma } from '../lib/prisma.js'
import { normalizeSlackScopes, slackCapabilitiesFromScopes } from '../lib/slack.js'

const deny = (reason: Extract<SlackAuthorizationDecision, { allowed: false }>['reason'], message: string): SlackAuthorizationDecision => ({
  allowed: false,
  reason,
  message,
})

/**
 * Verifies that `lunalUserId` is eligible (not blocked, email verified) and
 * holds explicit integration-admin ownership for `installationId`.
 */
export const requireSlackIntegrationAdmin = async (
  installationId: string,
  lunalUserId: string,
): Promise<{ installation: SlackInstallation }> => {
  const installation = await prisma.slackInstallation.findUnique({
    where: { id: installationId },
  })
  if (!installation) throw notFoundError('Slack installation not found.')

  const user = await prisma.user.findUnique({
    where: { id: lunalUserId },
    select: { id: true, blocked: true, emailVerified: true },
  })
  if (!user || user.blocked || !user.emailVerified) {
    throw forbidden('user_ineligible', 'Your account is not eligible to manage Slack integrations.')
  }

  const admin = await prisma.slackIntegrationAdmin.findUnique({
    where: { installationId_userId: { installationId, userId: lunalUserId } },
    select: { id: true },
  })
  if (!admin) {
    throw forbidden('not_integration_admin', 'Only an integration admin can manage this Slack workspace.')
  }

  return { installation }
}

export interface AuthorizeSlackActionInput {
  slackTeamId: string
  slackUserId: string
  /** Set true for DM operations (evaluated against workspace DM policy). */
  isDm?: boolean
  /** Required for non-DM channel operations (evaluated against enabled SlackChannelRule). */
  channelId?: string | null
  /** Whether the channel is private (`groups:history` vs `channels:history`). */
  isPrivateChannel?: boolean
  /** Require `allowSteering` on the channel rule. */
  requireSteering?: boolean
  /** Require effective thread context policy AND matching channel history scope. */
  requireContext?: boolean
  /** Require effective file import policy AND `files:read`. */
  requireFileImport?: boolean
  /** Require a specific bot capability flag from granted scopes. */
  requiredScope?: keyof SlackCapabilityFlags
  /** When provided, rejects if any authorization version has changed since issuance. */
  expectedVersions?: Partial<SlackAuthorizationVersions>
}

/**
 * Shared server-side authorization and policy check for Slack interactions,
 * queued work, and outbound delivery (issues #60, #61, #66).
 */
export const authorizeSlackAction = async (input: AuthorizeSlackActionInput): Promise<SlackAuthorizationDecision> => {
  if (!slackEnabled) {
    return deny('slack_disabled', 'Slack integration is not enabled on this server.')
  }

  const installation = await prisma.slackInstallation.findUnique({
    where: { slackTeamId: input.slackTeamId },
  })
  if (!installation) {
    return deny('installation_not_found', 'This Slack workspace is not connected to Lunal.')
  }
  if (installation.status !== 'ACTIVE') {
    return deny('installation_inactive', 'This Slack workspace connection is inactive and must be reconnected.')
  }

  const expected = input.expectedVersions
  if (expected?.installationId !== undefined && expected.installationId !== installation.id) {
    return deny('stale_version', 'The Slack workspace installation no longer matches this request.')
  }
  if (expected?.installationVersion !== undefined && expected.installationVersion !== installation.version) {
    return deny('stale_version', 'The Slack workspace credential changed after this request was authorized.')
  }
  if (expected?.policyVersion !== undefined && expected.policyVersion !== installation.policyVersion) {
    return deny('stale_version', 'The Slack workspace policy changed after this request was authorized.')
  }

  const link = await prisma.slackIdentityLink.findUnique({
    where: {
      slackTeamId_slackUserId: {
        slackTeamId: input.slackTeamId,
        slackUserId: input.slackUserId,
      },
    },
    include: {
      user: { select: { id: true, blocked: true, emailVerified: true } },
    },
  })
  if (!link || link.status !== 'ACTIVE') {
    return deny('user_not_linked', 'Link your Slack account with `/lunal link` first.')
  }
  if (expected?.identityLinkId !== undefined && expected.identityLinkId !== link.id) {
    return deny('stale_version', 'Your Slack account link changed after this request was authorized.')
  }
  if (expected?.identityLinkVersion !== undefined && expected.identityLinkVersion !== link.version) {
    return deny('stale_version', 'Your Slack account link changed after this request was authorized.')
  }
  if (link.user.blocked || !link.user.emailVerified) {
    return deny('user_ineligible', 'Your Lunal account is not eligible to run Slack actions.')
  }

  if (installation.restrictToAllowedUsers && !installation.allowedSlackUserIds.includes(input.slackUserId)) {
    return deny('user_not_allowed', 'Your Slack account is not on the workspace allowlist for Lunal.')
  }

  const capabilities = slackCapabilitiesFromScopes(normalizeSlackScopes(installation.grantedScopes))
  let channelPolicyVersion: number | null = null
  let canSteer = false

  if (input.isDm) {
    canSteer = true
    if (expected?.channelPolicyVersion !== undefined && expected.channelPolicyVersion !== null) {
      return deny('stale_version', 'Channel authorization cannot be reused for a direct message.')
    }
    if (!installation.dmEnabled) {
      return deny('dm_disabled', 'Direct messages are disabled in this workspace policy.')
    }
    if (!capabilities.dms) {
      return deny('missing_scope', 'This workspace installation is missing required DM scopes.')
    }
    if (input.requireContext && !installation.threadContextEnabled) {
      return deny('dm_disabled', 'Thread context import is disabled for direct messages.')
    }
    if (input.requireFileImport) {
      if (!installation.fileImportEnabled) {
        return deny('dm_disabled', 'File import is disabled in this workspace policy.')
      }
      if (!capabilities.fileImport) {
        return deny('missing_scope', 'File import requires the files:read scope.')
      }
    }
  } else if (input.channelId) {
    const rule = await prisma.slackChannelRule.findUnique({
      where: {
        installationId_slackChannelId: {
          installationId: installation.id,
          slackChannelId: input.channelId,
        },
      },
    })
    if (!rule || !rule.enabled) {
      return deny('channel_not_enabled', 'This Slack channel is not enabled for Lunal.')
    }
    if (input.requireSteering && !rule.allowSteering) {
      return deny('channel_not_enabled', 'Follow-up steering is disabled for this Slack channel.')
    }
    if (
      expected?.channelPolicyVersion !== undefined &&
      (expected.channelPolicyVersion === null || expected.channelPolicyVersion !== rule.policyVersion)
    ) {
      return deny('stale_version', 'This Slack channel policy changed after this request was authorized.')
    }
    channelPolicyVersion = rule.policyVersion
    canSteer = rule.allowSteering

    const effectiveContext = rule.threadContextEnabled ?? installation.threadContextEnabled
    if (input.requireContext) {
      if (!effectiveContext) {
        return deny('channel_not_enabled', 'Thread context import is disabled for this channel.')
      }
      // `im:history` never unlocks channel history, and omitted visibility fails closed.
      if (typeof input.isPrivateChannel !== 'boolean') {
        return deny('missing_scope', 'Channel visibility must be verified before reading thread context.')
      }
      const hasHistoryScope = input.isPrivateChannel ? capabilities.privateChannelHistory : capabilities.publicChannelHistory
      if (!hasHistoryScope) {
        const needed = input.isPrivateChannel ? 'groups:history' : 'channels:history'
        return deny('missing_scope', `Thread context requires the ${needed} scope.`)
      }
    }

    const effectiveFileImport = rule.fileImportEnabled ?? installation.fileImportEnabled
    if (input.requireFileImport) {
      if (!effectiveFileImport) {
        return deny('channel_not_enabled', 'File import is disabled for this channel.')
      }
      if (!capabilities.fileImport) {
        return deny('missing_scope', 'File import requires the files:read scope.')
      }
    }
  } else {
    if (expected?.channelPolicyVersion !== undefined && expected.channelPolicyVersion !== null) {
      return deny('stale_version', 'Channel authorization cannot be reused without a channel.')
    }
    return deny('channel_not_enabled', 'A direct message or enabled Slack channel is required.')
  }

  if (input.requiredScope && !capabilities[input.requiredScope]) {
    return deny('missing_scope', `This workspace installation is missing the ${input.requiredScope} capability.`)
  }

  return {
    allowed: true,
    slackTeamId: installation.slackTeamId,
    slackUserId: link.slackUserId,
    lunalUserId: link.user.id,
    capabilities,
    canSteer,
    versions: {
      installationId: installation.id,
      installationVersion: installation.version,
      policyVersion: installation.policyVersion,
      channelPolicyVersion,
      identityLinkId: link.id,
      identityLinkVersion: link.version,
    },
  }
}

/**
 * Authorizes an action scoped to an existing Slack-linked task, ensuring the
 * caller still passes full workspace/channel/link authorization AND owns the task.
 */
export const requireSlackTaskOwner = async (
  input: AuthorizeSlackActionInput & { taskOwnerUserId: string },
): Promise<SlackAuthorizationDecision> => {
  const decision = await authorizeSlackAction(input)
  if (!decision.allowed) return decision
  if (decision.lunalUserId !== input.taskOwnerUserId) {
    return deny('not_task_owner', 'Only the owner of this task can perform that action.')
  }
  return decision
}
