import assert from 'node:assert/strict'
import { once } from 'node:events'
import { WebSocket } from 'ws'
import { DAEMON_PATH, PROTOCOL_VERSION } from '@lunal/shared'
import { daemonToken, encrypt } from '../src/lib/crypto.js'
import { prisma } from '../src/lib/prisma.js'
import { resumeAgentRun, watchChat } from '../src/services/agent-run-service.js'
import { handleDaemonUpgrade, waitForDaemon } from '../src/services/daemon-gateway.js'

/** Exercise the real core steering route without starting a provider sandbox. */
export const checkSlackLiveSteer = async ({ server, binding, owner, steer, until }) => {
  // Modal has no keep-awake call. The daemon socket stays local throughout.
  const credential = await prisma.providerCredential.create({
    data: {
      userId: owner.user.id,
      kind: 'SANDBOX',
      provider: 'modal',
      label: 'Local steering fixture',
      hint: 'fixture',
      secret: encrypt('{}', `provider-credential:${owner.user.id}:modal`),
    },
  })
  const sandbox = await prisma.sandbox.create({
    data: { userId: owner.user.id, credentialId: credential.id, provider: credential.provider, externalId: binding.id, status: 'RUNNING' },
  })
  const run = await prisma.taskMessage.create({
    data: { taskId: binding.taskId, chatId: binding.chatId, role: 'AGENT', status: 'RUNNING' },
  })
  await prisma.taskChat.update({ where: { id: binding.chatId }, data: { status: 'RUNNING' } })
  server.on('upgrade', handleDaemonUpgrade)
  const socket = new WebSocket(`ws://127.0.0.1:${server.address().port}${DAEMON_PATH}`)
  const received = []
  let ended
  socket.on('message', (data) => {
    const packet = JSON.parse(data.toString())
    if (packet.type !== 'request') return
    const response = { type: 'response', id: packet.id, ok: true }
    if (packet.method === 'agent.replay') {
      socket.send(JSON.stringify({ ...response, result: { events: [], ended: false } }))
      return
    }
    assert.equal(packet.method, 'agent.steer')
    received.push(packet.params)
    socket.send(JSON.stringify({ ...response, result: { taken: true } }))
  })
  try {
    await once(socket, 'open')
    socket.send(JSON.stringify({ type: 'hello', token: daemonToken(sandbox.id, 0), protocol: PROTOCOL_VERSION, version: 'fixture' }))
    assert.equal(await waitForDaemon(sandbox.id, 2500), true)
    await resumeAgentRun({
      userId: owner.user.id,
      taskId: binding.taskId,
      chatId: binding.chatId,
      messageId: run.id,
      sandboxId: sandbox.id,
      startedAt: Date.now(),
      onEnd: async () => {
        await prisma.taskMessage.update({ where: { id: run.id }, data: { status: 'DONE' } })
        await prisma.taskChat.update({ where: { id: binding.chatId }, data: { status: 'IDLE' } })
      },
    })
    ended = new Promise((resolve) => {
      const unwatch = watchChat(binding.chatId, (event) => {
        if (event.type !== 'closed') return
        unwatch()
        resolve()
      })
    })
    await steer()
    await until(() => received[0])
    assert.equal(received.length, 1)
    const [{ chatId, input }] = received
    assert.equal(chatId, binding.chatId)
    assert.equal(input.runId, run.id)
    assert.equal(input.shown.text, 'Summarize the selected message')
    assert.equal(input.shown.slackContext.messages[0].text, 'Fixture Slack quote')
    assert.match(input.parts[0].text, /untrusted reference material/)
    assert.match(input.parts[0].text, /Quoted Slack messages \(JSON\):/)
  } finally {
    if (socket.readyState === WebSocket.OPEN && ended) {
      socket.send(
        JSON.stringify({
          type: 'event',
          event: 'agent.event',
          data: { seq: 1, event: { type: 'run.end', runId: run.id, at: Date.now(), result: 'done' } },
        }),
      )
      await ended
    }
    if (socket.readyState !== WebSocket.CLOSED) {
      const closed = once(socket, 'close')
      socket.terminate()
      await closed
    }
    server.off('upgrade', handleDaemonUpgrade)
  }
}
