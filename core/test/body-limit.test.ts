import express from 'express'
import { describe, expect, test } from 'vitest'
import {
  bodyLimitFor,
  configBodyLimitFor,
  ENVIRONMENT_LIMIT,
  FILE_LIMIT,
  JSON_LIMIT,
  PROMPT_LIMIT,
  SANDBOX_LIMIT,
} from '../src/middleware/body-limit.ts'
import { errorHandler } from '../src/middleware/error.ts'

const req = (method: string, path: string) => ({ method, path })

describe('API body limits', () => {
  test('file saves and prompts keep their larger limits', () => {
    expect(bodyLimitFor(req('PUT', '/tasks/t1/files/content'))).toBe(FILE_LIMIT)
    expect(bodyLimitFor(req('POST', '/tasks'))).toBe(PROMPT_LIMIT)
    expect(bodyLimitFor(req('POST', '/tasks/t1/messages'))).toBe(PROMPT_LIMIT)
  })

  test('only Replace All can send a large list of confirmed paths', () => {
    expect(bodyLimitFor(req('POST', '/tasks/t1/files/replace'))).toBe(FILE_LIMIT)
    expect(bodyLimitFor(req('POST', '/Tasks/t1/Files/Replace/'))).toBe(FILE_LIMIT)
    expect(bodyLimitFor(req('PUT', '/tasks/t1/files/replace'))).toBe(JSON_LIMIT)
    expect(bodyLimitFor(req('POST', '/tasks/t1/files/replace/other'))).toBe(JSON_LIMIT)
    expect(bodyLimitFor(req('POST', '/tasks/t1/files/search'))).toBe(JSON_LIMIT)
  })

  test('config writes get route-specific limits after auth', () => {
    expect(configBodyLimitFor(req('POST', '/environments'))).toBe(ENVIRONMENT_LIMIT)
    expect(configBodyLimitFor(req('POST', '/environments/'))).toBe(ENVIRONMENT_LIMIT)
    expect(configBodyLimitFor(req('PATCH', '/environments/e1'))).toBe(ENVIRONMENT_LIMIT)
    expect(configBodyLimitFor(req('POST', '/sandboxes'))).toBe(SANDBOX_LIMIT)
    expect(configBodyLimitFor(req('POST', '/sandboxes/'))).toBe(SANDBOX_LIMIT)
    expect(configBodyLimitFor(req('POST', '/Environments'))).toBe(ENVIRONMENT_LIMIT)
  })

  test('non-body config routes and other routes keep the default 100 KB', () => {
    expect(configBodyLimitFor(req('GET', '/environments'))).toBeNull()
    expect(configBodyLimitFor(req('DELETE', '/environments/e1'))).toBeNull()
    expect(configBodyLimitFor(req('PUT', '/environments/e1'))).toBeNull()
    expect(configBodyLimitFor(req('POST', '/sandboxes/sync'))).toBeNull()
    expect(bodyLimitFor(req('POST', '/settings'))).toBe(JSON_LIMIT)
    expect(bodyLimitFor(req('PATCH', '/tasks/t1'))).toBe(JSON_LIMIT)
    expect(bodyLimitFor(req('GET', '/tasks'))).toBe(JSON_LIMIT)
  })

  test.each([
    [ENVIRONMENT_LIMIT, 50],
    [SANDBOX_LIMIT, 20],
  ])('bodies over the %s cap are rejected with 413', async (limit, mb) => {
    const app = express()
    app.use(express.json({ limit, inflate: false }))
    app.post('/x', (_request, response) => void response.json({ ok: true }))
    app.use(errorHandler)
    const server = app.listen(0)
    try {
      const port = (server.address() as { port: number }).port
      const body = JSON.stringify({ text: 'x'.repeat(mb * 1024 * 1024 + 1_000) })
      const response = await fetch(`http://127.0.0.1:${port}/x`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
      })
      expect(response.status).toBe(413)
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  test('express.json over the limit reaches errorHandler as 413', async () => {
    const app = express()
    app.use(express.json({ limit: '1kb' }))
    app.post('/x', (_request, response) => void response.json({ ok: true }))
    app.use(errorHandler)
    const server = app.listen(0)
    try {
      const port = (server.address() as { port: number }).port
      const response = await fetch(`http://127.0.0.1:${port}/x`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'x'.repeat(2_000) }),
      })
      expect(response.status).toBe(413)
      expect(await response.json()).toEqual({ error: { code: 'payload_too_large', message: 'Request body is too large.' } })
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})
