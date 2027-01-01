/*
 * Shared Slack connection types and authorization contract used by core, web,
 * and future Slack trigger/delivery workers.
 */

export type SlackInstallationStatus = 'ACTIVE' | 'RECONNECT_REQUIRED' | 'DISCONNECTED'

export type SlackOutputMode = 'STATUS_AND_LINK' | 'SUMMARY'

export type SlackIdentityLinkStatus = 'ACTIVE' | 'UNLINKED'

export interface SlackCapabilityFlags {
  /** Receive @Lunal mentions in invited channels (`app_mentions:read`). */
  mentions: boolean
  /** Receive and reply in private DMs (`im:read`, `im:write`, `im:history`). */
  dms: boolean
  /** Post and update task/PR cards (`chat:write`). */
  posting: boolean
  /** Accept `/lunal` slash commands (`commands`). */
  slashCommands: boolean
  /** Validate and list public/private channels (`channels:read`, `groups:read`). */
  channels: boolean
  /** Optional: read public channel thread history as context (`channels:history`). */
  publicChannelHistory: boolean
  /** Optional: read private channel thread history as context (`groups:history`). */
  privateChannelHistory: boolean
  /** Optional: download explicitly selected files as attachments (`files:read`). */
  fileImport: boolean
}

/**
 * Version snapshot carried across authorization, queued work, and outbound
 * delivery so later workers can detect stale or revoked Slack operations.
 */
export interface SlackAuthorizationVersions {
  installationId: string
  installationVersion: number
  policyVersion: number
  /** Null for DM operations (which use workspace policy directly). */
  channelPolicyVersion: number | null
  identityLinkId: string
  identityLinkVersion: number
}

export type SlackAuthorizationDenialReason =
  | 'slack_disabled'
  | 'installation_not_found'
  | 'installation_inactive'
  | 'user_not_linked'
  | 'user_ineligible'
  | 'user_not_allowed'
  | 'dm_disabled'
  | 'channel_not_enabled'
  | 'missing_scope'
  | 'stale_version'
  | 'not_integration_admin'
  | 'not_task_owner'

export type SlackAuthorizationDecision =
  | {
      allowed: true
      slackTeamId: string
      slackUserId: string
      lunalUserId: string
      capabilities: SlackCapabilityFlags
      canSteer: boolean
      versions: SlackAuthorizationVersions
    }
  | {
      allowed: false
      reason: SlackAuthorizationDenialReason
      message: string
    }

/**
 * Web-safe Slack installation metadata. Intentionally excludes encrypted
 * credentials and bot tokens.
 */
export interface SlackInstallationView {
  id: string
  slackTeamId: string
  teamName: string | null
  botUserId: string | null
  status: SlackInstallationStatus
  version: number
  policyVersion: number
  grantedScopes: string[]
  capabilities: SlackCapabilityFlags
  missingRequiredScopes: string[]
  dmEnabled: boolean
  threadContextEnabled: boolean
  fileImportEnabled: boolean
  defaultOutputMode: SlackOutputMode
  restrictToAllowedUsers: boolean
  allowedSlackUserIds: string[]
  defaultAgentCredentialId: string | null
  defaultModel: string | null
  defaultEffort: string | null
  isAdmin: boolean
  lastVerifiedAt: string | null
  lastRevokedAt: string | null
  lastError: string | null
  disconnectedAt: string | null
  createdAt: string
  updatedAt: string
}

/** Web-safe personal Slack identity link metadata. */
export interface SlackIdentityLinkView {
  id: string
  installationId: string
  slackTeamId: string
  slackUserId: string
  slackDisplayName: string | null
  slackUsername: string | null
  status: SlackIdentityLinkStatus
  version: number
  defaultEnvironmentId: string | null
  linkedAt: string
  unlinkedAt: string | null
}

/** Web-safe channel rule metadata. */
export interface SlackChannelRuleView {
  id: string
  installationId: string
  slackTeamId: string
  slackChannelId: string
  channelName: string | null
  enabled: boolean
  allowSteering: boolean
  threadContextEnabled: boolean | null
  fileImportEnabled: boolean | null
  outputMode: SlackOutputMode | null
  defaultEnvironmentId: string | null
  defaultAgentCredentialId: string | null
  defaultModel: string | null
  defaultEffort: string | null
  policyVersion: number
}

/** Slack quotes saved alongside a task's initiating prompt. */
export interface SlackMessageContext {
  channelId: string
  threadTs: string
  threadUrl?: string
  conversationUrl?: string
  messages: Array<{ ts: string; text: string; speaker?: string }>
}
