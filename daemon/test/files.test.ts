import { createHash, randomUUID } from 'node:crypto'
import { chmod, link, mkdtemp, open, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MAX_DAEMON_FILE_BYTES, MAX_MESSAGE_BYTES } from '@lunal/shared'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { registerFiles } from '../src/files.ts'
import { Rpc } from '../src/rpc.ts'

const rpc = new Rpc()
registerFiles(rpc)
let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'lunal-files-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const originalHash = createHash('sha256').update('before').digest('hex')

test('fs.replace keeps an edit made while the file was waiting for the regex worker', async () => {
  const path = join(dir, 'file')
  await writeFile(path, 'newest')
  const result = await rpc.call('fs.replace', { root: dir, path, originalHash, base64: Buffer.from('after').toString('base64') })
  expect(await readFile(path, 'utf8')).toBe('newest')
  expect(result).toMatchObject({ ok: false })
  expect(await readdir(dir)).toEqual(['file'])
})

test('fs.replace swaps a completed file into place and keeps its permissions', async () => {
  const path = join(dir, 'script')
  await writeFile(path, 'before')
  await chmod(path, 0o751)
  const original = await open(path)
  try {
    const { uid, gid } = await original.stat()
    const result = await rpc.call('fs.replace', { root: dir, path, originalHash, base64: Buffer.from('after').toString('base64') })
    expect(result).toEqual({ ok: true, result: { size: 5 } })
    expect(await readFile(path, 'utf8')).toBe('after')
    expect(await original.readFile('utf8')).toBe('before')
    const info = await stat(path)
    expect(info).toMatchObject({ uid, gid })
    expect(info.mode & 0o777).toBe(0o751)
    expect(await readdir(dir)).toEqual(['script'])
  } finally {
    await original.close()
  }
})

test('fs.replace refuses a hard link without separating the two names', async () => {
  const path = join(dir, 'file')
  const alias = join(dir, 'alias')
  await writeFile(path, 'before')
  await link(path, alias)
  const result = await rpc.call('fs.replace', { root: dir, path, originalHash, base64: Buffer.from('after').toString('base64') })
  expect(result).toMatchObject({ ok: false })
  expect(await readFile(path, 'utf8')).toBe('before')
  expect((await stat(path)).ino).toBe((await stat(alias)).ino)
  expect((await readdir(dir)).sort()).toEqual(['alias', 'file'])
})

test('fs.replace refuses links, missing files and paths outside the repo', async () => {
  const file = join(dir, 'file')
  await writeFile(file, 'before')
  await symlink('file', join(dir, 'link'))
  await symlink('.', join(dir, 'folder'))
  const base64 = Buffer.from('after').toString('base64')
  for (const name of ['link', 'folder/file', 'missing']) {
    expect(await rpc.call('fs.replace', { root: dir, path: join(dir, name), base64, originalHash })).toMatchObject({ ok: false })
  }
  expect(await rpc.call('fs.replace', { root: join(dir, 'file'), path: file, base64, originalHash })).toMatchObject({ ok: false })
  expect(await readFile(file, 'utf8')).toBe('before')
  expect((await readdir(dir)).sort()).toEqual(['file', 'folder', 'link'])
})

test('a maximum-size file fits in both directions with the message around it', async () => {
  const id = randomUUID()
  const path = join(dir, 'file')
  const base64 = Buffer.alloc(MAX_DAEMON_FILE_BYTES, 0xab).toString('base64')
  const request = { type: 'request', id, method: 'fs.write', params: { path, base64 } }
  expect(Buffer.byteLength(JSON.stringify(request))).toBeLessThan(MAX_MESSAGE_BYTES)
  expect(await rpc.call(request.method, request.params)).toEqual({ ok: true, result: { size: MAX_DAEMON_FILE_BYTES } })

  const read = await rpc.call('fs.read', { path, maxBytes: MAX_DAEMON_FILE_BYTES })
  expect(Buffer.byteLength(JSON.stringify({ type: 'response', id, ...read }))).toBeLessThan(MAX_MESSAGE_BYTES)
  expect(read).toEqual({ ok: true, result: { type: 'file', size: MAX_DAEMON_FILE_BYTES, tooLarge: false, base64 } })
})

test('older cores can still request 12 MiB without getting an oversized response', async () => {
  const path = join(dir, 'snapshot')
  const size = 12 * 1024 * 1024
  await writeFile(path, Buffer.alloc(size))
  expect(await rpc.call('fs.read', { path, maxBytes: size })).toEqual({
    ok: true,
    result: { type: 'file', size, tooLarge: true, base64: null },
  })
})

test('an oversized write leaves the file alone and a smaller read limit returns no data', async () => {
  const path = join(dir, 'file')
  await writeFile(path, 'abc')
  const base64 = Buffer.alloc(MAX_DAEMON_FILE_BYTES + 1).toString('base64')
  expect(await rpc.call('fs.write', { path, base64 })).toMatchObject({ ok: false, error: { code: 'invalid_params' } })
  expect(await rpc.call('fs.read', { path, maxBytes: 2 })).toEqual({
    ok: true,
    result: { type: 'file', size: 3, tooLarge: true, base64: null },
  })
})

test.skipIf(process.platform !== 'linux')('a file reporting zero size still respects the read limit', async () => {
  expect(await rpc.call('fs.read', { path: '/proc/self/status', maxBytes: 1 })).toMatchObject({
    ok: true,
    result: { type: 'file', tooLarge: true, base64: null },
  })
})
