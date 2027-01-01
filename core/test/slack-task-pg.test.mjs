/* Run with pnpm --filter core exec tsx test/slack-task-pg.test.mjs against local, migrated Postgres. */
import assert from 'node:assert/strict'
import { createHmac, generateKeyPairSync, randomUUID } from 'node:crypto'
import http from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'

process.env.SLACK_ENABLED = 'true'
process.env.SLACK_CLIENT_ID = '101.202'
process.env.SLACK_CLIENT_SECRET = 'slack-task-test-secret'
process.env.SLACK_SIGNING_SECRET = 'slack-task-test-signing'
process.env.BILLING_ENABLED = 'false'
process.env.GITHUB_APP_SLUG = 'fixture'
process.env.GITHUB_APP_CLIENT_ID = 'fixture-client'
process.env.GITHUB_APP_CLIENT_SECRET = 'fixture-secret'
process.env.GITHUB_APP_PRIVATE_KEY = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
}).privateKey

const { checkSlackLiveSteer } = await import('./slack-thread-steer-fixture.mjs')
const { app } = await import('../src/app.js')
const { syncSlackThreadCard } = await import('../src/services/slack-thread-card.js')
const { getTask, toTaskDto } = await import('../src/services/task-service.js')
const { encrypt } = await import('../src/lib/crypto.js')
const { prisma } = await import('../src/lib/prisma.js')
const { encryptSlackBotCredential, SLACK_REQUIRED_BOT_SCOPES } = await import('../src/lib/slack.js')
const tag = randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase()
const installationId = randomUUID()
const teamId = `T${tag}`
const person = `U1${tag}`
const otherPerson = `U2${tag}`
const channelId = `C${tag}`
const dmId = `D${tag}`
const appId = 'A1234'
const origFetch = globalThis.fetch
const calls = []
const users = []

const server = http.createServer(app)
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${server.address().port}/api/webhooks/slack`

const post = async (path, payload, valid = true) => {
  const isEvent = path === 'events'
  const raw = isEvent ? JSON.stringify(payload) : new URLSearchParams({ payload: JSON.stringify(payload) }).toString()
  const ts = String(Math.floor(Date.now() / 1000))
  const signature = createHmac('sha256', process.env.SLACK_SIGNING_SECRET).update(`v0:${ts}:${raw}`).digest('hex')
  const res = await origFetch(`${base}/${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': isEvent ? 'application/json' : 'application/x-www-form-urlencoded',
      'x-slack-request-timestamp': ts,
      'x-slack-signature': valid ? `v0=${signature}` : 'v0=invalid',
    },
    body: raw,
  })
  return res.status
}

const until = async (look) => {
  for (let attempt = 0; attempt < 100; attempt++) {
    const found = await look()
    if (found) return found
    await delay(25)
  }
  assert.fail('Timed out waiting for Slack dispatch')
}

const findReply = (text, channel, thread) =>
  calls.find((call) => call.body.channel === channel && call.body.thread_ts === thread && call.body.text?.includes(text))

const event = (event) => ({ type: 'event_callback', team_id: teamId, api_app_id: appId, event })
const mention = (ts, user = person, thread_ts) =>
  event({
    type: 'app_mention',
    user,
    channel: channelId,
    ts,
    thread_ts,
    text: '<@U9999> Add a regression test',
  })

const makeUser = async (slackUserId) => {
  const user = await prisma.user.create({
    data: { clerkId: `fixture-${slackUserId}`, email: `${slackUserId}@example.test`, emailVerified: true, clerkUpdatedAt: new Date() },
  })
  users.push(user.id)
  const environment = await prisma.environment.create({
    data: { userId: user.id, name: 'My environment', repos: [{ fullName: 'example/test', baseBranch: 'main' }] },
  })
  const agent = await prisma.providerCredential.create({
    data: { userId: user.id, kind: 'AGENT', provider: 'claude-code', label: 'Test agent', secret: 'fixture', hint: 'fixture' },
  })
  const sandbox = await prisma.providerCredential.create({
    data: { userId: user.id, kind: 'SANDBOX', provider: 'beam', label: 'Test sandbox', secret: 'fixture', hint: 'fixture' },
  })
  await prisma.slackIdentityLink.create({
    data: { installationId, slackTeamId: teamId, slackUserId, userId: user.id, defaultEnvironmentId: environment.id },
  })
  return { user, agent, sandbox, environment }
}

try {
  await prisma.slackInstallation.create({
    data: {
      id: installationId,
      slackTeamId: teamId,
      appId,
      botUserId: 'U9999',
      dmEnabled: true,
      grantedScopes: [...SLACK_REQUIRED_BOT_SCOPES],
      secret: encryptSlackBotCredential(installationId, teamId, {
        botToken: 'fixture-token',
        teamId,
        scope: SLACK_REQUIRED_BOT_SCOPES.join(' '),
        tokenType: 'bot',
      }),
      channelRules: { create: { slackChannelId: channelId, enabled: true, allowSteering: true } },
    },
  })
  const owner = await makeUser(person)
  const neighbor = await makeUser(otherPerson)
  let channelError
  let failCardUpdate = false
  let historyResponse
  let rateLimitHistory = false
  const downloadableFile = 'FVALID62'
  const oversizedFile = 'FLARGE62'
  const ignoredFile = 'FIGNORED62'

  globalThis.fetch = async (url, options) => {
    const endpoint = new URL(String(url))
    if (endpoint.hostname === 'api.github.com') {
      if (endpoint.pathname === '/repos/example/test/installation') return Response.json({ id: 1 })
      if (endpoint.pathname === '/app/installations/1/access_tokens') return Response.json({ token: 'fixture-installation' })
      assert.equal(endpoint.pathname, '/repos/example/test')
      return Response.json({ owner: { login: 'example' }, name: 'test', full_name: 'example/test', default_branch: 'main' })
    }
    if (endpoint.hostname === 'files.slack.com') {
      assert.equal(options.headers.Authorization, 'Bearer fixture-token')
      assert.equal(options.redirect, 'error')
      assert.match(endpoint.pathname, new RegExp(downloadableFile))
      calls.push({ name: 'file-download', body: {} })
      return new Response('proof')
    }
    assert.equal(endpoint.hostname, 'slack.com', 'test must never reach a sandbox provider')
    const name = endpoint.pathname.split('/').at(-1)
    const body = options?.body ? JSON.parse(options.body) : {}
    calls.push({ name, body })
    if (name === 'conversations.info') {
      if (channelError) return Response.json({ ok: false, error: channelError })
      return Response.json({
        ok: true,
        channel: { id: endpoint.searchParams.get('channel'), is_member: true, is_channel: true, is_private: false },
      })
    }
    if (name === 'conversations.replies') {
      assert.equal(endpoint.searchParams.get('channel'), channelId)
      assert.equal(endpoint.searchParams.get('limit'), '15')
      if (rateLimitHistory) return Response.json({ ok: false, error: 'ratelimited' }, { status: 429, headers: { 'Retry-After': '1' } })
      return Response.json({ ok: true, ...historyResponse })
    }
    if (name === 'files.info') {
      const id = endpoint.searchParams.get('file')
      assert.ok(id === downloadableFile || id === oversizedFile, 'Only selected, in-thread files can be fetched')
      return Response.json({
        ok: true,
        file: {
          id,
          name: id === downloadableFile ? 'proof.txt' : 'large.txt',
          size: id === downloadableFile ? 5 : 6 * 1024 * 1024,
          mimetype: 'text/plain',
          mode: 'hosted',
          channels: [channelId],
          url_private_download: `https://files.slack.com/files-pri/${id}/download/file.txt`,
        },
      })
    }
    if (name === 'chat.getPermalink') {
      const ts = endpoint.searchParams.get('message_ts')
      return Response.json({
        ok: true,
        channel: channelId,
        permalink: `https://fixture.slack.com/archives/${channelId}/p${ts.replace('.', '')}`,
      })
    }
    if (name === 'chat.update' && failCardUpdate) {
      failCardUpdate = false
      return Response.json({ ok: false, error: 'ratelimited' }, { status: 429, headers: { 'Retry-After': '1' } })
    }
    if (name === 'chat.postMessage') return Response.json({ ok: true, ts: `1771234567.${String(calls.length).padStart(6, '0')}` })
    if (name === 'views.open') return Response.json({ ok: true, view: { id: `V${calls.length}` } })
    return Response.json({ ok: true })
  }

  const mentionTs = '1771111111.000001'
  assert.equal(await post('events', mention(mentionTs), false), 401)
  assert.deepEqual(await Promise.all([post('events', mention(mentionTs)), post('events', mention(mentionTs))]), [200, 200])
  await until(() => findReply('Connect GitHub first', channelId))
  assert.equal(await prisma.slackTaskRequest.count({ where: { installationId, requestKey: `message:${channelId}:${mentionTs}` } }), 1)
  assert.equal(await prisma.slackTaskBinding.count({ where: { installationId } }), 0)
  assert.equal(await prisma.sandbox.count({ where: { userId: owner.user.id } }), 0)

  const dmTs = '1771111111.000002'
  assert.equal(
    await post('events', event({ type: 'message', channel_type: 'im', channel: dmId, user: person, ts: dmTs, text: 'Run a test' })),
    200,
  )
  assert.equal((await until(() => findReply('Connect GitHub first', dmId, dmTs))).name, 'chat.postMessage')

  const shortcutTs = '1771111111.000003'
  const rootTs = '1771111111.000004'
  const shortcut = {
    type: 'message_action',
    callback_id: 'ask_lunal',
    team: { id: teamId },
    api_app_id: appId,
    channel: { id: channelId },
    user: { id: person },
    trigger_id: 'test-trigger',
    message: { ts: shortcutTs, thread_ts: rootTs, text: 'A selected bot report &amp; alert', bot_id: 'B1234', subtype: 'bot_message' },
  }
  assert.equal(await post('interactions', shortcut, false), 401)
  assert.equal(await post('interactions', shortcut), 200)
  const modal = (await until(() => calls.find(({ name, body }) => name === 'views.update' && body.view.submit))).body.view
  assert.match(JSON.stringify(modal), /A selected bot report & alert/)
  assert.equal(await prisma.task.count({ where: { userId: owner.user.id } }), 0)
  const submit = {
    type: 'view_submission',
    team: { id: teamId },
    api_app_id: appId,
    user: { id: person },
    view: {
      callback_id: modal.callback_id,
      private_metadata: modal.private_metadata,
      state: {
        values: {
          prompt: { value: { value: 'Add a regression test' } },
          environment: { value: { selected_option: { value: '0' } } },
          agent: { value: { selected_option: { value: '0' } } },
        },
      },
    },
  }
  assert.equal(await post('interactions', submit), 200)
  await until(() => findReply('Connect GitHub first', channelId, rootTs))
  assert.equal(await post('interactions', submit), 200)
  assert.equal(calls.filter(({ body }) => body.thread_ts === rootTs && body.text?.includes('Connect GitHub first')).length, 1)

  const chooserTs = '1771111111.000007'
  await prisma.slackIdentityLink.update({
    where: { slackTeamId_slackUserId: { slackTeamId: teamId, slackUserId: person } },
    data: { defaultEnvironmentId: null },
  })
  assert.equal(await post('events', mention(chooserTs)), 200)
  const picker = await until(() => findReply('Choose an environment', channelId))
  const pendingId = picker.body.blocks.find(({ type }) => type === 'actions').elements[0].value
  assert.equal(
    await post('interactions', {
      type: 'block_actions',
      team: { id: teamId },
      user: { id: person },
      api_app_id: appId,
      trigger_id: 'picker-trigger',
      actions: [{ action_id: 'lunal_choose_route', value: pendingId }],
    }),
    200,
  )
  const pickerView = (
    await until(() => calls.find(({ name, body }) => name === 'views.update' && body.view.private_metadata?.startsWith(pendingId)))
  ).body.view
  await prisma.slackInstallation.update({ where: { id: installationId }, data: { policyVersion: { increment: 1 } } })
  assert.equal(await post('interactions', { ...submit, view: { ...submit.view, private_metadata: pickerView.private_metadata } }), 200)
  await until(() => findReply('workspace policy changed', channelId))
  assert.equal(await prisma.task.count({ where: { userId: owner.user.id } }), 0)

  // Existing bound chat. Archive the fixture to prevent any agent or sandbox calls.
  const task = await prisma.task.create({
    data: {
      userId: owner.user.id,
      repoFullName: 'example/test',
      title: 'Test binding',
      archivedAt: new Date(),
      sandboxCredentialId: owner.sandbox.id,
      agentCredentialId: owner.agent.id,
      chats: { create: { number: 0 } },
    },
    include: { chats: true },
  })
  const data = {
    installationId,
    channelId,
    threadTs: rootTs,
    ownerId: owner.user.id,
    taskId: task.id,
    chatId: task.chats[0].id,
  }
  const bindings = await Promise.all([
    prisma.slackTaskBinding.createMany({ data, skipDuplicates: true }),
    prisma.slackTaskBinding.createMany({ data, skipDuplicates: true }),
  ])
  assert.equal(
    bindings.reduce((sum, result) => sum + result.count, 0),
    1,
  )
  // The create above has the shape used by a core predating thread controls.
  assert.equal((await prisma.slackTaskBinding.findUniqueOrThrow({ where: { taskId: task.id } })).activeThreadTs, rootTs)
  assert.equal(await post('events', mention('1771111111.000005', otherPerson, rootTs)), 200)
  await until(() => findReply('another Lunal task owner', channelId, rootTs))
  assert.equal(await post('events', mention('1771111111.000006', person, rootTs)), 200)
  await until(() => findReply('Unarchive this task', channelId, rootTs))
  assert.equal(await prisma.taskMessage.count({ where: { taskId: task.id } }), 0)

  // Deleting the chat frees its Slack thread. The other user's different
  // thread can start with their personal environment and credential.
  await prisma.taskChat.delete({ where: { id: task.chats[0].id } })
  assert.equal(await prisma.slackTaskBinding.count({ where: { installationId, threadTs: rootTs } }), 0)
  const otherTask = await prisma.task.create({
    data: {
      userId: owner.user.id,
      repoFullName: 'example/test',
      title: 'Mismatch check',
      archivedAt: new Date(),
      sandboxCredentialId: owner.sandbox.id,
      agentCredentialId: owner.agent.id,
      chats: { create: { number: 0 } },
    },
    include: { chats: true },
  })
  await assert.rejects(
    prisma.slackTaskBinding.create({
      data: {
        installationId,
        channelId,
        threadTs: '1771111111.009999',
        ownerId: owner.user.id,
        taskId: task.id,
        chatId: otherTask.chats[0].id,
      },
    }),
    (error) => error?.code === 'P2003',
  )
  await prisma.task.delete({ where: { id: otherTask.id } })
  const override = await prisma.environment.create({
    data: { userId: owner.user.id, name: 'R&D', repos: [{ fullName: 'example/test', baseBranch: 'main' }] },
  })
  const personal = owner.environment
  await prisma.slackIdentityLink.update({
    where: { slackTeamId_slackUserId: { slackTeamId: teamId, slackUserId: person } },
    data: { defaultEnvironmentId: personal.id },
  })
  await prisma.slackChannelRule.update({
    where: { installationId_slackChannelId: { installationId, slackChannelId: channelId } },
    data: { defaultEnvironmentId: personal.id, defaultAgentCredentialId: owner.agent.id },
  })
  await prisma.slackInstallation.update({
    where: { id: installationId },
    data: {
      defaultAgentCredentialId: owner.agent.id,
      defaultModel: 'admin-only-model',
      threadContextEnabled: true,
      grantedScopes: [...SLACK_REQUIRED_BOT_SCOPES, 'channels:history'],
    },
  })
  const fixtureId = Number.parseInt(tag.slice(0, 6), 16)
  for (const [index, fixture] of [owner, neighbor].entries()) {
    await prisma.gitHubConnection.create({
      data: {
        userId: fixture.user.id,
        githubUserId: fixtureId * 2 + index,
        login: `fixture-${index}`,
        secret: encrypt(JSON.stringify({ accessToken: 'fixture-github' }), `github-connection:${fixture.user.id}`),
      },
    })
  }
  const ownerTs = '1771111111.000008'
  const neighborTs = '1771111111.000009'
  historyResponse = {
    messages: [
      { ts: rootTs, text: 'Thread root' },
      { ts: ownerTs, thread_ts: rootTs, text: 'Prompt already included' },
    ],
  }
  const ownerStart = mention(ownerTs, person, rootTs)
  ownerStart.event.text = '<@U9999> env="R&amp;D" Check a &amp;&amp; b with <https://example.test|docs>'
  assert.deepEqual(
    await Promise.all([post('events', ownerStart), post('events', ownerStart), post('events', mention(neighborTs, otherPerson))]),
    [200, 200, 200],
  )
  await until(() => findReply('Lunal task started', channelId, rootTs))
  await until(() => findReply('Lunal task started', channelId, neighborTs))
  const readTask = (threadTs) =>
    prisma.slackTaskBinding.findUnique({
      where: { installationId_channelId_activeThreadTs: { installationId, channelId, activeThreadTs: threadTs } },
      include: { task: { include: { messages: true } }, chat: true },
    })
  const own = await readTask(rootTs)
  const theirs = await readTask(neighborTs)
  assert.equal(own.task.environmentId, override.id)
  assert.equal(own.task.agentCredentialId, owner.agent.id)
  assert.equal(own.chat.taskId, own.taskId)
  assert.match(own.task.messages.find(({ role }) => role === 'USER').content, /Check a && b with docs \(https:\/\/example.test\)/)
  assert.equal(theirs.task.environmentId, neighbor.environment.id)
  assert.equal(theirs.task.agentCredentialId, neighbor.agent.id)
  assert.notEqual(theirs.task.model, 'admin-only-model')
  assert.equal(await prisma.task.count({ where: { userId: owner.user.id } }), 2)
  assert.equal(await prisma.task.count({ where: { userId: neighbor.user.id } }), 1)
  // The fixture sandbox credential cannot provision. The committed task and
  // binding are nevertheless real, and no provider receives a call.
  await until(async () => (await readTask(rootTs))?.task.status === 'FAILED')
  await until(async () => (await readTask(neighborTs))?.task.status === 'FAILED')
  await prisma.task.delete({ where: { id: theirs.taskId } })
  assert.equal(await readTask(neighborTs), null)

  const fileTs = '1771111111.000010'
  assert.equal(
    await post(
      'events',
      event({ type: 'message', subtype: 'file_share', channel_type: 'im', channel: dmId, user: person, ts: fileTs, text: '' }),
    ),
    200,
  )
  await until(() => findReply('Include a written prompt', dmId, fileTs))

  const importRoot = '1771111111.000096'
  const importSelected = '1771111111.000097'
  const importRecent = '1771111111.000098'
  await prisma.slackInstallation.update({
    where: { id: installationId },
    data: {
      threadContextEnabled: true,
      fileImportEnabled: true,
      grantedScopes: [...SLACK_REQUIRED_BOT_SCOPES, 'channels:history', 'files:read'],
      policyVersion: { increment: 1 },
    },
  })
  historyResponse = {
    messages: [
      { ts: importRoot, text: 'Root context xoxb-fake-not-a-token https://files.slack.com/files-pri/private' },
      {
        ts: importSelected,
        thread_ts: importRoot,
        text: 'Selected message',
        files: [
          { id: downloadableFile, name: 'proof.txt' },
          { id: oversizedFile, name: 'large.txt' },
        ],
      },
      { ts: importRecent, thread_ts: importRoot, text: 'Later reply', files: [{ id: ignoredFile, name: 'ignored.txt' }] },
      { ts: '1771111111.000099', thread_ts: rootTs, text: 'Unrelated thread' },
    ],
  }
  rateLimitHistory = true
  assert.equal(
    await post('interactions', {
      ...shortcut,
      trigger_id: 'context-test-trigger',
      message: { ts: importSelected, thread_ts: importRoot, text: 'Selected message' },
    }),
    200,
  )
  const limited = await until(() =>
    calls.find(({ name, body }) => name === 'views.update' && JSON.stringify(body.view).includes('Slack is rate-limiting requests')),
  )
  assert.equal(limited.body.view.submit.text, 'Use available context')
  assert.equal(await readTask(importRoot), null)
  const retry = limited.body.view.blocks.find(({ type }) => type === 'actions').elements[0]
  rateLimitHistory = false
  await delay(1050)
  assert.equal(
    await post('interactions', {
      type: 'block_actions',
      team: { id: teamId },
      user: { id: person },
      api_app_id: appId,
      trigger_id: 'context-retry',
      view: { id: limited.body.view_id, hash: 'review-hash' },
      actions: [retry],
    }),
    200,
  )
  const importModal = (
    await until(() =>
      calls.find(({ name, body }) => name === 'views.update' && body.view.blocks.some((block) => block.block_id === 'files')),
    )
  ).body.view
  assert.notEqual(importModal.private_metadata, limited.body.view.private_metadata)
  assert.equal(
    await post('interactions', {
      ...submit,
      view: { ...submit.view, private_metadata: limited.body.view.private_metadata },
    }),
    200,
  )
  assert.match(JSON.stringify(importModal), /Later reply/)
  assert.doesNotMatch(JSON.stringify(importModal), /Unrelated thread|files\.slack\.com|xoxb-/)
  assert.equal(await readTask(importRoot), null)
  const selectFiles = (...ids) => ({
    ...submit,
    view: {
      ...submit.view,
      private_metadata: importModal.private_metadata,
      state: { values: { ...submit.view.state.values, files: { value: { selected_options: ids.map((value) => ({ value })) } } } },
    },
  })
  assert.equal(await post('interactions', selectFiles('FOTHER62')), 200)
  assert.equal(calls.filter(({ name }) => name === 'files.info').length, 0)
  assert.equal(await post('interactions', selectFiles(downloadableFile, oversizedFile)), 200)
  const partial = await until(() => findReply('exceeds the 5 MB per-file limit', channelId, importRoot))
  assert.equal(await readTask(importRoot), null)
  const confirmation = {
    type: 'block_actions',
    team: { id: teamId },
    user: { id: person },
    api_app_id: appId,
    trigger_id: 'context-continue',
    actions: partial.body.blocks
      .find(({ type }) => type === 'actions')
      .elements.filter(({ action_id }) => action_id === 'lunal_continue_with_files'),
  }
  assert.equal(await post('interactions', { ...confirmation, user: { id: otherPerson } }), 200)
  assert.equal(await readTask(importRoot), null)
  assert.deepEqual(await Promise.all([post('interactions', confirmation), post('interactions', confirmation)]), [200, 200])
  const imported = await until(() => readTask(importRoot))
  const message = imported.task.messages.find(({ role }) => role === 'USER')
  assert.equal(message.content, 'Add a regression test')
  assert.deepEqual(message.slackContext, {
    channelId,
    threadTs: importRoot,
    threadUrl: `https://fixture.slack.com/archives/${channelId}/p${importRoot.replace('.', '')}`,
    messages: [
      { ts: importRoot, text: 'Root context [Slack credential] [private Slack file URL]', speaker: 'Slack author' },
      { ts: importSelected, text: 'Selected message', speaker: 'Slack author' },
      { ts: importRecent, text: 'Later reply', speaker: 'Slack author' },
    ],
  })
  const [file] = await prisma.taskAttachment.findMany({ where: { messageId: message.id } })
  assert.equal(Buffer.from(file.data).toString(), 'proof')
  assert.equal(await prisma.taskAttachment.count({ where: { messageId: message.id } }), 1)
  await until(async () => (await readTask(importRoot))?.task.status === 'FAILED')
  await prisma.task.delete({ where: { id: imported.taskId } })
  assert.equal(await prisma.taskAttachment.count({ where: { messageId: message.id } }), 0)

  // The first valid start owns one card. Controls always target that card, chat and owner.
  const active = await until(async () => {
    const linked = await readTask(rootTs)
    return linked?.cardTs && linked
  })
  const cardEdits = () => calls.filter(({ name, body }) => name === 'chat.update' && body.ts === active.cardTs)
  const cardActions = (body) => body.blocks.find(({ type }) => type === 'actions').elements
  const latestCard = () => cardEdits().at(-1)?.body ?? findReply('Lunal task started', channelId, rootTs).body
  const button = (actionId) => cardActions(latestCard()).find(({ action_id }) => actionId === action_id)
  const control = (action, userId = person, channel = channelId) => ({
    type: 'block_actions',
    team: { id: teamId },
    user: { id: userId },
    api_app_id: appId,
    trigger_id: `control-${randomUUID()}`,
    channel: { id: channel },
    container: { type: 'message', message_ts: active.cardTs },
    actions: [action],
  })

  assert.equal(await post('interactions', control(button('lunal_mute'), otherPerson)), 200)
  assert.equal(await post('interactions', control(button('lunal_mute'), person, 'CWRONG63')), 200)
  await delay(75)
  assert.equal((await readTask(rootTs)).mutedAt, null)

  const ownerLink = { slackTeamId_slackUserId: { slackTeamId: teamId, slackUserId: person } }
  await prisma.slackIdentityLink.update({ where: ownerLink, data: { status: 'UNLINKED', version: { increment: 1 } } })
  assert.equal(await post('interactions', control(button('lunal_mute'))), 200)
  await delay(75)
  assert.equal((await readTask(rootTs)).mutedAt, null)
  await prisma.slackIdentityLink.update({ where: ownerLink, data: { status: 'ACTIVE', version: { increment: 1 } } })

  const oldFollowUp = button('lunal_follow_up')
  const channelRule = { installationId_slackChannelId: { installationId, slackChannelId: channelId } }
  const changeSteering = (allowSteering) =>
    prisma.slackChannelRule.update({
      where: channelRule,
      data: { allowSteering, policyVersion: { increment: 1 } },
    })
  await changeSteering(false)
  await syncSlackThreadCard(active.taskId, { chatId: active.chatId })
  assert.equal(button('lunal_follow_up'), undefined)
  assert.equal(await post('interactions', control(oldFollowUp)), 200)
  await until(() =>
    calls.find(
      ({ name, body }) =>
        name === 'views.update' && JSON.stringify(body.view).includes('Follow-up steering is disabled for this Slack channel.'),
    ),
  )

  const otherChat = await prisma.taskChat.create({ data: { taskId: active.taskId, number: 1, status: 'RUNNING' } })
  const beforeOtherChat = cardEdits().length
  await syncSlackThreadCard(active.taskId, { chatId: otherChat.id })
  assert.equal(cardEdits().length, beforeOtherChat)

  const startFixtureRun = async () => {
    await prisma.taskChat.update({ where: { id: active.chatId }, data: { status: 'RUNNING' } })
    return prisma.taskMessage.create({
      data: { taskId: active.taskId, chatId: active.chatId, role: 'AGENT', status: 'RUNNING', createdAt: new Date() },
    })
  }
  const oldRun = await startFixtureRun()
  await syncSlackThreadCard(active.taskId, { chatId: active.chatId })
  const staleStop = button('lunal_stop')
  assert.ok(staleStop.value.endsWith(oldRun.id))
  await prisma.taskMessage.update({ where: { id: oldRun.id }, data: { status: 'DONE' } })
  const nextRun = await startFixtureRun()
  await syncSlackThreadCard(active.taskId, { chatId: active.chatId })
  const newerStop = button('lunal_stop')
  assert.ok(newerStop.value.endsWith(nextRun.id))
  assert.equal(await post('interactions', control(staleStop)), 200)
  await until(() => findReply('That run has already ended.', channelId, rootTs))
  assert.equal((await prisma.taskMessage.findUniqueOrThrow({ where: { id: nextRun.id } })).status, 'RUNNING')

  const muted = control(button('lunal_mute'))
  failCardUpdate = true
  assert.equal(await post('interactions', muted), 200)
  await until(() => findReply('The Slack card could not refresh.', channelId, rootTs))
  assert.ok((await readTask(rootTs)).mutedAt)
  assert.equal((await readTask(rootTs)).controlVersion, 1)
  assert.equal(await post('interactions', muted), 200)
  await until(() => findReply('Use the latest Lunal card.', channelId, rootTs))
  assert.ok(cardEdits().filter(({ body }) => body.text.startsWith('Slack updates muted')).length >= 2)
  assert.equal((await readTask(rootTs)).controlVersion, 1)
  assert.equal(await post('interactions', control(button('lunal_stop'))), 200)
  await until(async () => (await prisma.taskMessage.findUniqueOrThrow({ where: { id: nextRun.id } })).status === 'DONE')
  assert.equal((await prisma.taskChat.findUniqueOrThrow({ where: { id: otherChat.id } })).status, 'RUNNING')

  const priorMutedEdits = cardEdits().length
  await syncSlackThreadCard(active.taskId, { chatId: active.chatId })
  assert.equal(cardEdits().length, priorMutedEdits)
  assert.equal(await post('interactions', control(button('lunal_unmute'))), 200)
  await until(() => cardEdits().find(({ body }) => body.text.startsWith('Stopped')))
  assert.equal((await readTask(rootTs)).mutedAt, null)

  // The Follow up button opens a prompt-only form and targets the existing chat.
  await changeSteering(true)
  await syncSlackThreadCard(active.taskId, { chatId: active.chatId })
  const beforeFollowUp = calls.length
  assert.equal(await post('interactions', control(button('lunal_follow_up'))), 200)
  const followUpView = (
    await until(() =>
      calls.slice(beforeFollowUp).find(({ name, body }) => name === 'views.update' && body.view.submit?.text === 'Send follow-up'),
    )
  ).body.view
  assert.equal(
    await post('interactions', {
      ...submit,
      view: {
        ...submit.view,
        private_metadata: followUpView.private_metadata,
        state: { values: { prompt: { value: { value: 'Continue from the current task' } } } },
      },
    }),
    200,
  )
  await until(() => findReply('Follow-up started a new turn in the same Lunal chat.', channelId, rootTs))
  const keptChat = await prisma.taskMessage.findFirst({ where: { taskId: active.taskId, content: 'Continue from the current task' } })
  assert.equal(keptChat.chatId, active.chatId)
  await until(async () => (await prisma.taskChat.findUniqueOrThrow({ where: { id: active.chatId } })).status === 'FAILED')

  await checkSlackLiveSteer({
    server,
    binding: active,
    owner,
    until,
    steer: async () => {
      const beforeLiveSteer = calls.length
      assert.equal(
        await post('interactions', {
          ...shortcut,
          trigger_id: 'live-steer-quote',
          message: { ts: '1771111111.000102', thread_ts: rootTs, text: 'Fixture Slack quote' },
        }),
        200,
      )
      const modal = (
        await until(() =>
          calls.slice(beforeLiveSteer).find(({ name, body }) => name === 'views.update' && body.view.submit?.text === 'Send follow-up'),
        )
      ).body.view
      assert.equal(
        await post('interactions', {
          ...submit,
          view: {
            ...submit.view,
            private_metadata: modal.private_metadata,
            state: { values: { prompt: { value: { value: 'Summarize the selected message' } } } },
          },
        }),
        200,
      )
      await until(() => findReply('Follow-up sent to the running agent.', channelId, rootTs))
    },
  })

  assert.equal(await post('interactions', control(button('lunal_disconnect'))), 200)
  await until(() => cardEdits().find(({ body }) => body.text.startsWith('Slack thread disconnected')))
  assert.equal(await readTask(rootTs), null)
  assert.equal(
    await prisma.slackTaskBinding.findUnique({
      where: { installationId_channelId_threadTs: { installationId, channelId, threadTs: rootTs } },
    }),
    null,
    'A legacy core must not be able to steer the disconnected task',
  )
  assert.equal(toTaskDto(await getTask(owner.user.id, active.taskId)).slackOrigin.connected, false)

  const restartTs = '1771111111.000109'
  assert.equal(await post('events', mention(restartTs, person, rootTs)), 200)
  const restart = await until(() => findReply('This thread was disconnected. Start a new Lunal task here?', channelId, rootTs))
  assert.equal(await readTask(rootTs), null)
  const restartAction = cardActions(restart.body)[0]
  assert.equal(
    await post('interactions', {
      ...control(restartAction),
      trigger_id: 'confirm-replacement-task',
    }),
    200,
  )
  const restartModal = (
    await until(() =>
      calls.find(({ name, body }) => name === 'views.update' && body.view.private_metadata?.startsWith(restartAction.value)),
    )
  ).body.view
  const restartSubmission = { ...submit, view: { ...submit.view, private_metadata: restartModal.private_metadata } }
  assert.deepEqual(await Promise.all([post('interactions', restartSubmission), post('interactions', restartSubmission)]), [200, 200])
  const replacement = await until(() => readTask(rootTs))
  assert.notEqual(replacement.taskId, active.taskId)
  assert.equal(await prisma.slackTaskBinding.count({ where: { installationId, channelId, activeThreadTs: rootTs } }), 1)
  assert.ok(await prisma.task.findUnique({ where: { id: active.taskId } }))
  await until(async () => (await prisma.taskChat.findUniqueOrThrow({ where: { id: replacement.chatId } })).status === 'FAILED')
  // The start acknowledgement runs independently of sandbox setup and can
  // arrive after a fast fixture failure. Drain it before testing a new event.
  await until(async () => (await readTask(rootTs))?.cardTs)

  const dmCardTask = await prisma.task.create({
    data: {
      userId: owner.user.id,
      repoFullName: 'example/test',
      title: 'DM controls fixture',
      sandboxCredentialId: owner.sandbox.id,
      agentCredentialId: owner.agent.id,
      chats: { create: { number: 0 } },
    },
    include: { chats: true },
  })
  const dmRoot = '1771111111.000099'
  await prisma.slackTaskBinding.create({
    data: {
      installationId,
      taskId: dmCardTask.id,
      chatId: dmCardTask.chats[0].id,
      ownerId: owner.user.id,
      slackOwnerUserId: person,
      channelId: dmId,
      threadTs: dmRoot,
      activeThreadTs: dmRoot,
    },
  })
  const restoredScopes = (await prisma.slackInstallation.findUniqueOrThrow({ where: { id: installationId } })).grantedScopes
  await prisma.slackInstallation.update({
    where: { id: installationId },
    data: { grantedScopes: restoredScopes.filter((scope) => scope !== 'commands') },
  })
  const beforeDmCard = calls.length
  await syncSlackThreadCard(dmCardTask.id, { create: true })
  const dmCard = findReply('Lunal task started', dmId, dmRoot)
  const dmCardTs = (await prisma.slackTaskBinding.findUniqueOrThrow({ where: { taskId: dmCardTask.id } })).cardTs
  const dmMute = {
    ...control(
      cardActions(dmCard.body).find(({ action_id }) => action_id === 'lunal_mute'),
      person,
      dmId,
    ),
    container: { type: 'message', message_ts: dmCardTs },
  }
  assert.equal(await post('interactions', dmMute), 200)
  await until(() => findReply('Slack updates are muted.', dmId, dmRoot))
  assert.equal(
    calls.slice(beforeDmCard).some(({ name }) => name === 'conversations.info'),
    false,
  )
  await prisma.task.delete({ where: { id: dmCardTask.id } })
  const beforeDeleted = calls.length
  assert.equal(await post('interactions', dmMute), 200)
  await delay(50)
  assert.equal(
    calls.slice(beforeDeleted).some(({ name }) => name === 'chat.update'),
    false,
  )
  await prisma.slackInstallation.update({ where: { id: installationId }, data: { grantedScopes: restoredScopes } })

  const missingTs = '1771111111.000011'
  const callsBeforeMissing = calls.length
  const tasksBeforeMissing = await prisma.task.count({ where: { userId: owner.user.id } })
  channelError = 'channel_not_found'
  assert.equal(await post('events', mention(missingTs)), 200)
  await until(() => calls.slice(callsBeforeMissing).some(({ name }) => name === 'conversations.info'))
  await delay(50)
  assert.equal(
    calls.slice(callsBeforeMissing).some(({ name }) => name === 'chat.postEphemeral' || name === 'chat.postMessage'),
    false,
  )
  assert.equal(await prisma.task.count({ where: { userId: owner.user.id } }), tasksBeforeMissing)
  channelError = 'token_revoked'
  assert.equal(await post('events', mention('1771111111.000012')), 200)
  await until(
    async () => (await prisma.slackInstallation.findUniqueOrThrow({ where: { id: installationId } })).status === 'RECONNECT_REQUIRED',
  )

  console.log('PASS: signed Slack task starts, context import, thread controls, follow-up routing, restart confirmation, and revocation')
} finally {
  globalThis.fetch = origFetch
  await new Promise((resolve) => server.close(resolve))
  await prisma.slackInstallation.deleteMany({ where: { id: installationId } })
  await prisma.user.deleteMany({ where: { id: { in: users } } })
  await prisma.$disconnect()
}
