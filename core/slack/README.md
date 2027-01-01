# Lunal Slack Integration Setup & Architecture

This directory holds the Slack app manifest (`app-manifest.yaml`) and setup reference for Lunal issue #60 (workspace installation, access policy, account linking, revocation, and settings UI) and #61 (task starts and routing).

## 1. Create the Slack App

1. Open [Slack API Apps](https://api.slack.com/apps) and choose **Create New App → From a manifest**.
2. Select a development workspace and paste the contents of `core/slack/app-manifest.yaml`, replacing:
   - `YOUR_WEB_HOST` with your Lunal web frontend hostname (e.g. `app.lunal.example.com`)
   - `YOUR_API_HOST` with your Lunal API hostname (e.g. `api.lunal.example.com`)
3. Confirm the configured URLs:
   - **OAuth Redirect URL:** `https://YOUR_WEB_HOST/slack/callback`
   - **Slash Command URL (`/lunal`):** `https://YOUR_API_HOST/api/webhooks/slack/commands`
   - **Events Request URL:** `https://YOUR_API_HOST/api/webhooks/slack/events`
   - **Interactivity Request URL:** `https://YOUR_API_HOST/api/webhooks/slack/interactions`
4. Org-wide Enterprise Grid installs are intentionally disabled (`org_deploy_enabled: false`) and rejected server-side in v1.

## 2. Environment Variables (`core`)

| Variable | Required | Purpose |
| --- | --- | --- |
| `SLACK_ENABLED` | No (default `false`) | Feature flag. Slack stays inactive unless `true` and all three credentials are set. |
| `SLACK_CLIENT_ID` | All 3 or none | Slack app OAuth Client ID. |
| `SLACK_CLIENT_SECRET` | All 3 or none | Slack app OAuth Client Secret (used only for `oauth.v2.access`). |
| `SLACK_SIGNING_SECRET` | All 3 or none | Verifies `X-Slack-Signature` (`v0:<timestamp>:<rawBody>`) over raw request bytes with a 5-minute replay window. |
| `SLACK_REDIRECT_URL` | No | Overrides the OAuth redirect URL. Defaults to `<first WEB_ORIGIN>/slack/callback`. |

Partial credentials fail startup validation. When `SLACK_ENABLED=false` (or credentials are unset), `GET /api/slack` reports `{ configured, enabled: false, installAvailable: false }`, all mutating `/api/slack/*` endpoints return `503 slack_not_configured`, and Slack ingress routes under `/api/webhooks/slack/*` return `503`.

## 3. Bot Scopes

### Required scopes (requested on install)
- `app_mentions:read` — receive `@Lunal` mentions in invited channels
- `channels:read`, `groups:read` — validate and list public/private channels (excluding Slack Connect)
- `chat:write` — post and update replies/cards
- `commands` — handle `/lunal link`
- `im:read`, `im:write`, `im:history` — receive and reply in direct messages

> **Note:** `im:history` is required by Slack to deliver inbound DM events (`message.im`). It **never** unlocks reading channel thread history as task context.

### Optional scopes (admin opt-in via reauthorization)
- `channels:history` — read public channel thread history as task context
- `groups:history` — read private channel thread history as task context
- `files:read` — download explicitly selected Slack files as task attachments
- `users:read` — show Slack names in imported quotes. Without it, quotes use distinct member labels.

Slack reauthorization adds permissions to an existing token. To remove a granted scope, revoke the token by disconnecting or uninstalling the app, then reconnect and request only the scopes you need. If Slack does not confirm revocation, uninstall the app in Slack before reconnecting. You can disable context or file import in Lunal policy immediately. Lunal blocks any optional action whose scope is missing after reconnect and warns if the corresponding workspace policy is still enabled.

## 4. Account Linking, Disconnection & Admin Recovery

- **Account linking:** Users run `/lunal link` in Slack to receive an ephemeral single-use link (`<WEB_ORIGIN>/slack/link?token=...`, valid for 10 minutes, stored only as a SHA-256 hash). Visiting or previewing `/slack/link` is strictly read-only; linking occurs only when the authenticated Lunal user clicks **Confirm link**. Accounts are never auto-matched by email.
- **Admin ownership:** The first installer becomes the workspace's initial `SlackIntegrationAdmin`. A second OAuth approval alone never transfers ownership. Granting admin access to another user requires that user to have an active `SlackIdentityLink` in that workspace (and `!blocked && emailVerified`).
- **Last-admin protection:** `DELETE /api/slack/installations/:id/admins/:userId` locks the installation row `FOR UPDATE` and refuses to leave zero admins.
- **Last-admin account deletion:** Deleting a user (via Clerk `user.deleted` webhook or the admin API) atomically disconnects any Slack installation where they were the sole admin (`status: DISCONNECTED`, `secret: null`, `version` bumped, pending challenges invalidated, `DISCONNECTED` audit event with `reason: last_admin_deleted`) and runs best-effort `auth.revoke` post-commit.
- **Recover an orphaned workspace:** A deployment operator verifies the requester’s authority to manage the Slack workspace and the replacement Lunal account, then runs `pnpm --filter core exec tsx src/scripts/recover-slack-installation.ts <slackTeamId> <lunalUserId>` against the deployment database. This assigns the first replacement admin only when the last admin was deleted and the installation is disconnected. The replacement admin then uses **Reconnect** in Lunal. Existing policy and audit history are preserved.
- **Disconnect & events:** Admin disconnect clears the stored token locally first, then calls `auth.revoke` best-effort (reporting a warning if Slack does not confirm). Verified `app_uninstalled` and `tokens_revoked` events update state idempotently and reject delayed events predating the current credential's `lastVerifiedAt` using microsecond `event_ts` when available. If an integer `event_time` overlaps the install, Lunal checks the current token with Slack before clearing that version.

## 5. Shared Authorization Contract (for Issues #61 & #66)

Future Slack task triggers, queues, and outbound delivery workers should reuse `core/src/services/slack-auth-service.ts` and the types in `@lunal/shared`:

- `requireSlackIntegrationAdmin(installationId, lunalUserId)` — enforces eligibility and explicit workspace admin ownership.
- `authorizeSlackAction(input)` — evaluates feature flag, `ACTIVE` installation, `ACTIVE` identity link, `!blocked && emailVerified`, workspace allowlist, DM policy or enabled `SlackChannelRule`, `allowSteering`, optional scope gating (requiring explicit boolean `isPrivateChannel` for channel thread context), and optional `expectedVersions`. Fails closed if neither `isDm` nor `channelId` is provided.
- `requireSlackTaskOwner(input)` — composes `authorizeSlackAction` with `lunalUserId === taskOwnerUserId`.
- `SlackAuthorizationVersions` — snapshot of `{ installationId, installationVersion, policyVersion, channelPolicyVersion, identityLinkId, identityLinkVersion }` carried across queued work and outbound delivery so any disconnect, revocation, reinstall, policy edit, channel edit, unlink, or relink invalidates stale operations.
- `markSlackInstallationReconnectRequired({ installationId, expectedVersion, reason })` — compare-and-swap transition on Slack API revoked-token errors so late failures never clobber a freshly reinstalled token.


## 6. Start and route tasks from Slack

Update the Slack app manifest to register **Ask Lunal** and its Interactivity Request URL. Keep the Events Request URL and the `app_mention` and `message.im` subscriptions enabled. The manifest enables the App Home Messages tab and allows users to send DMs from it. Task starts use the required bot scopes. See the optional scopes below for context import.

- Invite Lunal to an internal channel and enable it in Lunal's Slack settings. Each requester links their identity with `/lunal link`, connects an agent and sandbox provider, and grants GitHub access to their environment's repositories.
- Mention `@Lunal`, choose **Ask Lunal** from a message menu, or DM the bot if workspace policy permits it. The owner can follow up in the linked thread. For an explicit environment override in a mention or DM, put `env="My Environment"` before the prompt.
- Lunal resolves an explicit environment first, then the channel mapping, then the requester's personal default. It skips saved defaults the requester cannot use and asks when routing is still ambiguous or an explicit override is unavailable. A channel default gives nobody access to another user's environment or agent credential.
- The first Slack reply links to the Lunal task. Thread controls are described below. Approval handoff, result cards, and durable delivery are covered by #64–#66.

`SlackTaskRequest` accepts submissions for 15 minutes and stores the initiating input and opaque menu mapping. An atomic claim protects processing, and the request ID identifies the reserved task before provisioning. Expired receipts and their input are removed on subsequent traffic for the same installation after a 24-hour deduplication window. `SlackTaskBinding` maps the installation, channel and root timestamp to the task, chat and owner. A task and its binding commit together before sandbox setup. Inbound follow-ups require that same owner and current workspace policy. Replay protection covers duplicate interactions and parallel starts. Durable recovery and outbound retries are tracked in #66.

### Smoke test

Install the development app in a test workspace. Invite it to a private test channel, enable DMs if desired, and link two Lunal users who have separate environments and credentials. Start one task through each entry point. Verify the selected repository and agent in Lunal, that the reply lands under the original thread, and that a second user cannot steer the owner's task. Try an unavailable channel default with a personal default set and verify it falls back to the personal default; clear the personal default too and verify the picker appears before provisioning. Repeat with GitHub disconnected and verify no sandbox starts.


## 7. Import conversation context and files

- Enable thread context in Lunal's Slack settings. Public channels require `channels:history`, private channels require `groups:history`, and bot DMs use the existing `im:history` scope. Add optional scopes to the Slack app manifest and reinstall or reconnect the app to grant them. The bot must be invited to the channel.
- Enable file import with `files:read`. A requester can select up to 10 Slack-hosted files, up to 5 MB each and 10 MB total. The picker only offers files attached to the initiating or selected message and messages in the fetched thread window. File selection starts empty.
- Lunal requests up to 15 thread replies, retains the parent if returned, and can look up a selected reply outside that page. It prioritizes the root, the selected message, and up to 10 of the newest replies in that page, with a 12,000-character text limit. If Slack returns another page, the review explains that some replies were left out. This keeps the flow within the limits of Slack installations with lower API quotas.
- **Ask Lunal** shows context in the modal. A mention or a DM opens a private review when context is missing or files can be selected. If a download fails, only the requester can retry or confirm the available subset. Thread and file imports apply when starting a task. Attach files to follow-ups from the Lunal task.
- Copied content is quoted in the authenticated Lunal transcript with timestamps and a Slack thread link. It follows the task's retention and deletion rules. Pending previews expire with their request after 15 minutes. On subsequent Slack traffic for the same installation, expired previews are cleared while their deduplication receipts can remain for 24 hours.

### Context and file smoke test

1. In an invited public channel, private channel, and bot DM, start from a thread that has a root, at least two replies, and two harmless files. Choose one file in **Ask Lunal** and verify the task contains only that file and same-thread quotes. Open the transcript's source link.
2. Repeat with thread context disabled, and with a missing history scope. Check the private omission notice and confirm the task starts only after continuing. Repeat with a deleted message or a file larger than 5 MB.
3. With an omission review open, change the applicable policy or unlink the requester. Verify the pending action cannot create a task. Test another user clicking a continuation action and a repeated click by the original requester.
4. Delete the task and verify its attachments and quoted context are removed from Lunal.


## 8. Continue and control a task in its Slack thread

- The status card's **Follow up** button opens a prompt for the bound chat. An owner can also mention Lunal in that thread or reply in its bot DM. Lunal reports whether the message went to the current run or started a new turn in the same chat.
- **Stop** requests cancellation of the run shown on the card. **Mute** pauses automatic Slack updates and still allows follow-ups. **Unmute** shows the current status. **Disconnect** ends the thread link and leaves the old task and its Slack origin in Lunal.
- Mention Lunal after disconnect to get a private confirmation. Starting again creates a separate task. Context and file selection, when enabled, are reviewed for the new task.
- Only the linked task owner can use these controls, subject to current workspace and channel policy. The channel’s steering toggle governs follow-ups. Owners can still stop, mute, unmute, or disconnect when steering is off. The thread card shows status and a task link. The transcript, file contents, agent output and other chats stay in Lunal.
- Existing thread bindings keep working after migration. The next accepted follow-up can add a card to a thread that started before controls were available. Delivery is best-effort while the app is running. Restart recovery for Slack delivery and durable retries are tracked in #66.

### Thread control smoke test

Start a task in an enabled test channel, send a follow-up from Lunal and another from the card, and verify both reach the same chat. Ask another linked user to click **Mute** and confirm the card stays active. Start a second chat in the task and verify it doesn't change the original Slack card. Mute the bound thread, stop its running turn, and confirm unmute restores the stopped state. Disconnect and mention Lunal again. Confirm a new task is only created after accepting the private prompt, while the original task and its backlink stay available.

During a rolling upgrade the database activates new bindings written by older core processes. A disconnected row keeps its original Slack root for history and uses an inert key for the legacy lookup. After a disconnect and restart, the original unique index remains valid. Older binaries only provide their original Slack behavior. Enable the Slack integration after all webhook workers are running the new binaries.
