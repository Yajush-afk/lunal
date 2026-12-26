import { z } from 'zod'

const id = z.string().regex(/^[A-Z][A-Z0-9]{1,63}$/)
const ts = z.string().regex(/^\d{1,16}\.\d{1,16}$/)
const slackAuthor = z.object({ id: id.optional(), name: z.string().max(200).optional(), bot: z.boolean().optional() })

export const slackMessage = z.object({
  deleted_ts: ts.optional(),
  user: z
    .union([id, z.literal('')])
    .nullish()
    .transform((value) => value || undefined),
  username: z.string().max(200).optional(),
  bot_profile: z.object({ name: z.string().max(200).optional() }).nullish(),
  ts,
  thread_ts: ts.optional(),
  text: z.string().max(40_000).default(''),
  bot_id: z.string().optional(),
  subtype: z.string().optional(),
  files: z.array(z.unknown()).max(50).optional(),
  blocks: z
    .array(z.unknown())
    .nullish()
    .transform((value) => value?.slice(0, 100)),
  attachments: z
    .array(z.unknown())
    .nullish()
    .transform((value) => value?.slice(0, 50)),
})

export const redactSlackPrivateValues = (text: string) =>
  text
    .replace(/\bhttps?:\/\/(?:files\.slack\.com|slack-files\.com)\/[^\s<>"|)]+/gi, '[private Slack file URL]')
    .replace(/\bxox[a-z0-9]+-[a-zA-Z0-9-]{8,}/g, '[Slack credential]')

export const slackFileCandidate = z.object({
  id: z.string().regex(/^F[A-Z0-9]{1,63}$/),
  name: z.string().trim().min(1).max(255),
})
export type SlackFileCandidate = z.infer<typeof slackFileCandidate>

export const slackFileCandidates = (files: unknown[] = []) =>
  files.flatMap((value) => {
    const parsed = slackFileCandidate.safeParse(value)
    return parsed.success ? [{ ...parsed.data, name: redactSlackPrivateValues(parsed.data.name) }] : []
  })

export const slackTaskInput = z.object({
  teamId: id,
  appId: id.optional(),
  channelId: id,
  userId: id,
  sourceTs: ts,
  rootTs: ts,
  source: z.enum(['mention', 'dm', 'shortcut', 'thread_control']),
  text: z.string().max(40_000),
  isDm: z.boolean(),
  files: z.array(slackFileCandidate).max(50).optional(),
  hasAttachments: z.boolean().optional(),
  restartBindingId: z
    .string()
    .regex(/^c[a-z0-9]{20,31}$/)
    .optional(),
  unreadableContent: z.boolean().optional(),
  sourceAuthor: slackAuthor.optional(),
})

export type SlackTaskInput = z.infer<typeof slackTaskInput>

// Slack escape sequences are decoded once. Unwrap links before decoding so
// literal angle brackets never become Slack markup on a second pass.
export const slackPlainText = (text: string) =>
  text
    .replace(/<((?:https?:\/\/|mailto:)[^<>|]+)(?:\|([^<>]+))?>/g, (_match, url: string, label?: string) =>
      label && label !== url ? `${label} (${url})` : url,
    )
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')

export const slackEventPrompt = (text: string, botUserId: string | null) =>
  slackPlainText(botUserId ? text.replaceAll(`<@${botUserId}>`, '') : text).trim()

const taskEvent = z.object({
  type: z.literal('event_callback'),
  team_id: id,
  api_app_id: id,
  is_ext_shared_channel: z.boolean().optional(),
  event: slackMessage.extend({
    type: z.enum(['app_mention', 'message']),
    channel: id,
    user: id,
    channel_type: z.string().optional(),
    app_id: z.string().optional(),
  }),
})

const MAX_EXTRACTED_CHARS = 40_000

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

const pushText = (out: string[], value: string, mrkdwn: boolean) => {
  const cleaned = (mrkdwn ? slackPlainText(value) : value).trim()
  if (!cleaned) return
  if (out.at(-1) === cleaned) return
  out.push(cleaned)
}

const isRichInline = (el: unknown) =>
  isRecord(el) && (el.type === 'text' || el.type === 'link' || el.type === 'user' || el.type === 'channel' || el.type === 'emoji')

const collectRichText = (node: unknown, out: string[], depth: number) => {
  if (depth > 8 || !isRecord(node)) return
  if (node.type === 'text' && typeof node.text === 'string') {
    out.push(node.text)
    return
  }
  if (node.type === 'link' && typeof node.url === 'string') {
    const label = typeof node.text === 'string' && node.text.trim() ? node.text.trim() : ''
    out.push(label && label !== node.url ? `${label} (${node.url})` : node.url)
    return
  }
  if (node.type === 'user' && typeof node.user_id === 'string') {
    out.push(`<@${node.user_id}>`)
    return
  }
  if (node.type === 'channel' && typeof node.channel_id === 'string') {
    out.push(typeof node.name === 'string' && node.name.trim() ? `#${node.name.trim()}` : `<#${node.channel_id}>`)
    return
  }
  if (node.type === 'emoji' && typeof node.name === 'string') {
    out.push(`:${node.name}:`)
    return
  }
  if (Array.isArray(node.elements)) {
    const inline = node.elements.some(isRichInline)
    if (inline && node.type !== 'rich_text') {
      const parts: string[] = []
      for (const child of node.elements.slice(0, 100)) collectRichText(child, parts, depth + 1)
      const joined = parts.join('').trim()
      if (joined) out.push(joined)
      return
    }
    for (const child of node.elements.slice(0, 100)) collectRichText(child, out, depth + 1)
  }
}

const collectBlockText = (block: unknown, out: string[], depth: number) => {
  if (depth > 8 || !isRecord(block)) return
  const type = block.type
  if (type === 'rich_text') {
    const parts: string[] = []
    collectRichText(block, parts, depth + 1)
    for (const part of parts) pushText(out, part, false)
    return
  }
  if (type === 'plain_text' || type === 'mrkdwn') {
    if (typeof block.text === 'string') pushText(out, block.text, type === 'mrkdwn')
    return
  }
  if (isRecord(block.text) && typeof block.text.text === 'string') {
    pushText(out, block.text.text, block.text.type !== 'plain_text')
  } else if (typeof block.text === 'string') {
    pushText(out, block.text, true)
  }
  if (Array.isArray(block.fields)) {
    for (const field of block.fields.slice(0, 50)) {
      if (isRecord(field) && typeof field.text === 'string') {
        pushText(out, field.text, field.type !== 'plain_text')
      }
    }
  }
  if (Array.isArray(block.elements) && type === 'context') {
    for (const element of block.elements.slice(0, 50)) {
      if (isRecord(element) && (element.type === 'plain_text' || element.type === 'mrkdwn') && typeof element.text === 'string') {
        pushText(out, element.text, element.type === 'mrkdwn')
      }
    }
  }
}

const collectAttachmentText = (attachment: unknown, out: string[]) => {
  if (!isRecord(attachment)) return
  const before = out.length
  if (typeof attachment.pretext === 'string') pushText(out, attachment.pretext, true)
  if (typeof attachment.title === 'string') pushText(out, attachment.title, true)
  if (typeof attachment.text === 'string') pushText(out, attachment.text, true)
  if (Array.isArray(attachment.fields)) {
    for (const field of attachment.fields.slice(0, 50)) {
      if (!isRecord(field)) continue
      const title = typeof field.title === 'string' ? slackPlainText(field.title).trim() : ''
      const value = typeof field.value === 'string' ? slackPlainText(field.value).trim() : ''
      if (title && value) pushText(out, `${title}: ${value}`, false)
      else if (title || value) pushText(out, title || value, false)
    }
  }
  if (Array.isArray(attachment.blocks)) {
    for (const block of attachment.blocks.slice(0, 100)) collectBlockText(block, out, 0)
  }
  if (out.length === before && typeof attachment.fallback === 'string') {
    pushText(out, attachment.fallback, true)
  }
}

export const extractSlackMessageText = (msg: z.infer<typeof slackMessage>): { text: string; unreadableContent?: boolean } => {
  const plain = slackPlainText(msg.text).trim()
  const hadRichPayload = Boolean(msg.blocks?.length || msg.attachments?.length)
  const isBotMessage = Boolean(msg.bot_id) || msg.subtype === 'bot_message'
  if (plain && (!isBotMessage || !hadRichPayload)) return { text: plain }

  const out: string[] = []
  if (Array.isArray(msg.blocks)) {
    for (const block of msg.blocks.slice(0, 100)) collectBlockText(block, out, 0)
  }
  if (Array.isArray(msg.attachments)) {
    for (const attachment of msg.attachments.slice(0, 50)) collectAttachmentText(attachment, out)
  }
  if (plain) {
    const extra = out.filter((line) => !plain.includes(line))
    return { text: (extra.length ? [plain, ...extra].join('\n') : plain).slice(0, MAX_EXTRACTED_CHARS) }
  }
  const combined = out.join('\n').slice(0, MAX_EXTRACTED_CHARS)
  if (combined) return { text: combined }

  return { text: '', ...(hadRichPayload && { unreadableContent: true }) }
}

export const normalizeSlackTaskEvent = (payload: unknown): SlackTaskInput | null => {
  const result = taskEvent.safeParse(payload)
  if (!result.success) return null
  const { event, team_id, api_app_id, is_ext_shared_channel } = result.data
  if (is_ext_shared_channel || event.bot_id || event.app_id || (event.subtype && event.subtype !== 'file_share')) return null
  const isDm = event.type === 'message' && event.channel_type === 'im' && event.channel.startsWith('D')
  if (!isDm && (event.type !== 'app_mention' || !/^[CG]/.test(event.channel))) return null
  const hasAttachments = event.subtype === 'file_share' || Boolean(event.files?.length)

  return {
    teamId: team_id,
    appId: api_app_id,
    channelId: event.channel,
    userId: event.user,
    sourceTs: event.ts,
    rootTs: event.thread_ts ?? event.ts,
    source: isDm ? 'dm' : 'mention',
    text: redactSlackPrivateValues(event.text),
    isDm,
    ...(hasAttachments && { hasAttachments: true, files: slackFileCandidates(event.files) }),
  }
}

const requestId = z.string().uuid()
const reviewReference = z.string().regex(/^[0-9a-f-]{36}:\d{1,9}$/i)

export const slackReviewReference = (id: string, version: number) => `${id}:${version}`
export const parseSlackReviewReference = (value: string) => {
  const [id = '', version = '0'] = value.split(':')
  return { id, version: Number(version) }
}

export const THREAD_ACTIONS = ['lunal_follow_up', 'lunal_stop', 'lunal_mute', 'lunal_unmute', 'lunal_disconnect'] as const
export type SlackThreadAction = (typeof THREAD_ACTIONS)[number]
const threadAction = z.object({
  action_id: z.enum(THREAD_ACTIONS),
  value: z.string().regex(/^c[a-z0-9]{20,31}:\d{1,9}(?::c[a-z0-9]{20,31})?$/),
})

const interaction = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('message_action'),
    callback_id: z.literal('ask_lunal'),
    team: z.object({ id }),
    api_app_id: id.optional(),
    user: z.object({ id, team_id: id.optional() }),
    channel: z.object({ id }),
    trigger_id: z.string().min(1).max(256),
    message: slackMessage,
  }),
  z.object({
    type: z.literal('block_actions'),
    team: z.object({ id }),
    api_app_id: id.optional(),
    user: z.object({ id, team_id: id.optional() }),
    trigger_id: z.string().min(1).max(256),
    view: z.object({ id, hash: z.string().optional() }).optional(),
    channel: z.object({ id }).optional(),
    container: z.object({ message_ts: ts.optional(), channel_id: id.optional() }).optional(),
    actions: z.tuple([
      z.union([
        z.object({ action_id: z.literal('lunal_choose_route'), value: requestId }),
        threadAction,
        z.object({
          action_id: z.enum(['lunal_retry_context', 'lunal_retry_files', 'lunal_continue_with_files']),
          value: reviewReference,
        }),
      ]),
    ]),
  }),
  z.object({
    type: z.literal('view_submission'),
    team: z.object({ id }),
    api_app_id: id.optional(),
    user: z.object({ id, team_id: id.optional() }),
    view: z.object({
      callback_id: z.literal('lunal_start_task'),
      private_metadata: z.union([requestId, reviewReference]),
      state: z.object({
        values: z.record(
          z.string(),
          z.record(
            z.string(),
            z.object({
              value: z.string().nullish(),
              selected_option: z.object({ value: z.string() }).nullish(),
              selected_options: z
                .array(z.object({ value: z.string() }))
                .max(10)
                .optional(),
            }),
          ),
        ),
      }),
    }),
  }),
])

export const parseSlackTaskInteraction = (payload: unknown) => {
  const result = interaction.safeParse(payload)
  if (!result.success) return null
  const input = result.data
  return input.user.team_id && input.user.team_id !== input.team.id ? null : input
}

export const slackMessageAuthor = (message: z.infer<typeof slackMessage>) => ({
  id: message.user,
  name: message.bot_profile?.name ?? message.username,
  bot: Boolean(message.bot_id) || message.subtype === 'bot_message',
})

export const normalizeSlackShortcut = (
  input: Extract<NonNullable<ReturnType<typeof parseSlackTaskInteraction>>, { type: 'message_action' }>,
): SlackTaskInput | null => {
  if (!/^[CGD]/.test(input.channel.id)) return null
  const extracted = extractSlackMessageText(input.message)
  return {
    teamId: input.team.id,
    appId: input.api_app_id,
    userId: input.user.id,
    channelId: input.channel.id,
    sourceTs: input.message.ts,
    rootTs: input.message.thread_ts ?? input.message.ts,
    text: redactSlackPrivateValues(extracted.text),
    ...(extracted.unreadableContent && { unreadableContent: true }),
    isDm: input.channel.id.startsWith('D'),
    source: 'shortcut',
    sourceAuthor: slackMessageAuthor(input.message),
    ...(input.message.files?.length && { hasAttachments: true, files: slackFileCandidates(input.message.files) }),
  }
}
