import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, linkSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { expect, test, vi } from 'vitest'
import { HttpError } from '../src/lib/http-error.js'

const callSandbox = vi.fn()
vi.mock('../src/services/daemon-service.ts', () => ({ callSandbox }))
vi.mock('../src/services/repo-service.ts', () => ({ quote: vi.fn(), tail: vi.fn() }))
vi.mock('../src/services/file-service.ts', () => ({
  repoOf: async () => ({ sandboxId: 'box', root: '/repo' }),
  cleanPath: (path: string) => path,
  absolute: (root: string, path: string) => `${root}/${path}`,
  MAX_FILE_BYTES: 1024,
}))

const { IN_SANDBOX_REPLACE_SCRIPT, replaceInFiles, searchQuery } = await import('../src/services/search-service.ts')

test.each([
  ['cat', '$1:$2', '$1:$2', true],
  ['cat', '$0:$$:$&', '$0:$:cat', true],
  ['(c)(at)', '$2-$1-$$1', 'at-c-$1', true],
  ['(?<start>c)at', '$1:$2:$3:$4', 'c:$2:$3:$4', true],
  ['(?<start>c)at', "$<start>:$`:$'", "$<start>:$`:$'", true],
  ['(c)(x)?at', '$1[$2]$3', 'c[]$3', true],
  ['(c)at', '$10:$01', 'c0:c', true],
  ['cat', '$1:$$:$&', '$1:$$:$&', false],
] as const)('Replace All with %s and %s writes %s (regex: %s)', async (query, replace, expected, regex) => {
  callSandbox.mockReset()
  // Force the fallback, then replay the exact same inputs in the sandbox script.
  if (regex) callSandbox.mockResolvedValueOnce({ exitCode: 127, stdout: '' })
  callSandbox.mockResolvedValueOnce({ type: 'file', base64: Buffer.from('a cat and a cat').toString('base64') })

  const result = await replaceInFiles('user', 'task', { ...searchQuery.parse({ query, regex }), replace, paths: ['pets.txt'] })

  expect(result).toEqual({ files: 1, replaced: 2 })
  expect(callSandbox).toHaveBeenCalledTimes(regex ? 3 : 2)
  expect(callSandbox).toHaveBeenCalledWith('user', 'box', 'fs.read', { path: '/repo/pets.txt', maxBytes: 1024 })
  const [, , method, write] = callSandbox.mock.calls.at(-1)!
  expect(method).toBe('fs.replace')
  expect(write.root).toBe('/repo')
  expect(write.path).toBe('/repo/pets.txt')
  const wanted = `a ${expected} and a ${expected}`
  expect(Buffer.from(write.base64, 'base64').toString()).toBe(wanted)

  const env = regex ? callSandbox.mock.calls[0]![3].env : { LUNAL_SOURCE: query, LUNAL_REPLACE: replace, LUNAL_PATHS: '["pets.txt"]' }
  const dir = mkdtempSync(join(tmpdir(), 'lunal-replace-'))
  try {
    const path = join(dir, 'pets.txt')
    writeFileSync(path, 'a cat and a cat')
    execFileSync(process.execPath, ['-e', IN_SANDBOX_REPLACE_SCRIPT], {
      cwd: dir,
      env: { ...env, LUNAL_ROOT: dir },
    })
    expect(readFileSync(path, 'utf8')).toBe(wanted)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the sandbox treats every path as a single name, even with a newline', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lunal-discovery-'))
  try {
    for (const name of ['one', 'two', 'one\ntwo']) writeFileSync(join(dir, name), 'cat')
    execFileSync(process.execPath, ['-e', IN_SANDBOX_REPLACE_SCRIPT], {
      cwd: dir,
      env: { LUNAL_ROOT: dir, LUNAL_SOURCE: 'cat', LUNAL_REPLACE: 'dog', LUNAL_PATHS: JSON.stringify(['one\ntwo']) },
    })
    expect(readFileSync(join(dir, 'one\ntwo'), 'utf8')).toBe('dog')
    expect(readFileSync(join(dir, 'one'), 'utf8')).toBe('cat')
    expect(readFileSync(join(dir, 'two'), 'utf8')).toBe('cat')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

const input = { ...searchQuery.parse({ query: 'cat' }), replace: 'cat!' }

test('a small literal edit needs no login shell or JS runtime', async () => {
  callSandbox.mockReset()
  callSandbox.mockResolvedValueOnce({ type: 'file', base64: Buffer.from('cat').toString('base64') })
  callSandbox.mockResolvedValueOnce({ size: 4 })
  const result = await replaceInFiles('user', 'task', { ...input, paths: ['file'] })
  expect(result).toEqual({ files: 1, replaced: 1 })
  expect(callSandbox.mock.calls.map((call) => call[2])).toEqual(['fs.read', 'fs.replace'])
})

test('an old daemon can use the sandbox script when it rejects every atomic write as unsupported', async () => {
  callSandbox.mockReset()
  callSandbox.mockResolvedValueOnce({ type: 'file', base64: Buffer.from('cat').toString('base64') })
  callSandbox.mockResolvedValueOnce({ type: 'missing' })
  callSandbox.mockRejectedValueOnce(new HttpError(502, 'daemon_unknown_method', 'Unknown method'))
  const report = { files: 1, replaced: 1, changed: ['file'], failed: ['gone'] }
  callSandbox.mockResolvedValueOnce({ exitCode: 0, stdout: '\n__LUNAL_REPLACE__\n0:1\n1:-\n' })
  const result = await replaceInFiles('user', 'task', { ...input, paths: ['file', 'gone'] })
  expect(result).toEqual(report)
  expect(callSandbox.mock.calls.map((call) => call[2])).toEqual(['fs.read', 'fs.read', 'fs.replace', 'exec'])
})

test('a timed-out write may have landed and is never replayed', async () => {
  callSandbox.mockReset()
  callSandbox.mockResolvedValueOnce({ type: 'file', base64: Buffer.from('cat').toString('base64') })
  callSandbox.mockRejectedValueOnce(new HttpError(504, 'daemon_timeout', 'Timed out'))
  const result = await replaceInFiles('user', 'task', { ...input, paths: ['file'] })
  expect(result).toEqual({ files: 0, replaced: 0, changed: [], failed: ['file'] })
  expect(callSandbox.mock.calls.map((call) => call[2])).toEqual(['fs.read', 'fs.replace'])
})

test('a timeout before the first file leaves the whole selection unfinished', async () => {
  callSandbox.mockReset()
  callSandbox.mockResolvedValueOnce({ exitCode: null, timedOut: true, stdout: 'login banner' })
  const paths = ['a', 'b']
  const result = await replaceInFiles('user', 'task', { ...input, regex: true, paths })
  expect(result).toEqual({ files: 0, replaced: 0, changed: [], failed: paths })
  expect(callSandbox).toHaveBeenCalledTimes(1)
})

test('finished files can report out of order and a cut-off count is not a success', async () => {
  callSandbox.mockReset()
  callSandbox.mockResolvedValueOnce({ exitCode: null, timedOut: true, stdout: '\n__LUNAL_REPLACE__\n3:2\n1:0\n0:1\n2:1' })
  const result = await replaceInFiles('user', 'task', { ...input, regex: true, paths: ['a', 'b', 'c', 'd'] })
  expect(result).toEqual({ files: 2, replaced: 3, changed: ['a', 'd'], failed: ['c'] })
  expect(callSandbox).toHaveBeenCalledTimes(1)
})

test('a partially written batch is never replayed, even if the daemon changed', async () => {
  callSandbox.mockReset()
  callSandbox.mockImplementation(async (_user, _box, method, { path }) => {
    if (method === 'fs.read') return { type: 'file', base64: Buffer.from('cat').toString('base64') }
    if (path === '/repo/second') throw new HttpError(502, 'daemon_unknown_method', 'Unknown method')
    return { size: 4 }
  })
  await expect(replaceInFiles('user', 'task', { ...input, paths: ['first', 'second'] })).resolves.toEqual({
    files: 1,
    replaced: 1,
    changed: ['first'],
    failed: ['second'],
  })
  expect(callSandbox.mock.calls.map((call) => call[2])).toEqual(['fs.read', 'fs.read', 'fs.replace', 'fs.replace'])
})

test('the fallback sends each regex result back to the file it came from', async () => {
  const paths = Array.from({ length: 18 }, (_, i) => String(i))
  const written = new Map<string, string>()
  callSandbox.mockReset()
  callSandbox.mockResolvedValueOnce({ exitCode: 127, stdout: '' })
  callSandbox.mockImplementation(async (_user, _box, method, { path, base64 }) => {
    if (method === 'fs.read') return { type: 'file', base64: Buffer.from(path).toString('base64') }
    written.set(path, Buffer.from(base64, 'base64').toString())
  })
  const result = await replaceInFiles('user', 'task', { ...input, paths, query: '(\\d+)', regex: true, replace: 'file-$1' })
  expect(result).toEqual({ files: paths.length, replaced: paths.length })
  for (const name of paths) expect(written.get(`/repo/${name}`)).toBe(`/repo/file-${name}`)
})

test('the five seconds belong to each regex, even when a batch takes longer', async () => {
  vi.useFakeTimers()
  let available = Date.now()
  const slow = vi.spyOn(Worker.prototype, 'postMessage').mockImplementation(function (this: Worker, text) {
    available = Math.max(available, Date.now()) + 400
    setTimeout(() => this.emit('message', { hits: 1, next: text + '!' }), available - Date.now())
  })
  try {
    const paths = Array.from({ length: 16 }, (_, i) => String(i))
    callSandbox.mockReset()
    callSandbox.mockResolvedValueOnce({ exitCode: 127, stdout: '' })
    callSandbox.mockResolvedValue({ type: 'file', base64: Buffer.from('cat').toString('base64') })
    const result = replaceInFiles('user', 'task', { ...input, regex: true, paths })
    await vi.advanceTimersByTimeAsync(6_400)
    await expect(result).resolves.toEqual({ files: 16, replaced: 16 })
    expect(callSandbox.mock.calls.filter((call) => call[2] === 'fs.replace')).toHaveLength(16)
  } finally {
    slow.mockRestore()
    vi.useRealTimers()
  }
})

test('a stalled regex stops reading new batches and reports every unfinished file', async () => {
  vi.useFakeTimers()
  const stalled = vi.spyOn(Worker.prototype, 'postMessage').mockImplementation(() => {})
  try {
    const paths = Array.from({ length: 34 }, (_, i) => String(i))
    callSandbox.mockReset()
    callSandbox.mockResolvedValueOnce({ exitCode: 127, stdout: '' })
    callSandbox.mockResolvedValue({ type: 'file', base64: Buffer.from('cat').toString('base64') })
    const result = replaceInFiles('user', 'task', { ...input, regex: true, paths })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(stalled).toHaveBeenCalledTimes(1)
    await expect(result).resolves.toEqual({ files: 0, replaced: 0, changed: [], failed: paths })
    expect(callSandbox.mock.calls.slice(1).map((call) => call[2])).toEqual(Array(16).fill('fs.read'))
  } finally {
    stalled.mockRestore()
    vi.useRealTimers()
  }
})

test.each([false, true])('a replacement too large in UTF-8 never reaches the daemon (regex: %s)', async (regex) => {
  callSandbox.mockReset()
  if (regex) callSandbox.mockResolvedValueOnce({ exitCode: 127, stdout: '' })
  const writes: string[] = []
  callSandbox.mockImplementation(async (_user, _box, method, { path }) => {
    if (method === 'fs.read') return { type: 'file', base64: Buffer.from('x'.repeat(path.endsWith('big') ? 900 : 1)).toString('base64') }
    writes.push(path)
  })
  const result = await replaceInFiles('user', 'task', { ...input, regex, query: 'x', replace: '🦊'.repeat(4000), paths: ['big', 'ok'] })
  expect(writes).toEqual(['/repo/ok'])
  expect(result).toEqual({ files: 1, replaced: 1, changed: ['ok'], failed: ['big'] })
})

test.each(['signal', '127', 'deadline'])('the sandbox reports completed files before an interruption (%s)', async (kind) => {
  const dir = mkdtempSync(join(tmpdir(), 'lunal-interrupt-'))
  try {
    const paths = ['first', 'none', 'slow', 'last']
    for (const name of paths) writeFileSync(join(dir, name), name === 'none' ? 'dog' : 'cat cat')
    callSandbox.mockReset()
    callSandbox.mockImplementationOnce(async (_user, _box, _method, { env }) => {
      const interrupt = `
        const io = require('node:fs');
        const read = io.readFileSync;
        const now = Date.now();
        io.readFileSync = (file, ...args) => {
          if (String(file).endsWith('slow')) {
            if (process.env.INTERRUPT === 'signal') process.kill(process.pid, 'SIGKILL');
            if (process.env.INTERRUPT === '127') process.exit(127);
            Date.now = () => now + 30000;
          }
          return read(file, ...args);
        };
      `
      const { status, stdout, stderr } = spawnSync(process.execPath, ['-e', interrupt + IN_SANDBOX_REPLACE_SCRIPT], {
        cwd: dir,
        encoding: 'utf8',
        env: { ...env, LUNAL_ROOT: dir, INTERRUPT: kind },
        timeout: 5000,
      })
      expect(stderr).toBe('')
      expect(status).toBe(kind === 'signal' ? null : kind === '127' ? 127 : 0)
      return { exitCode: status, stdout: 'login banner' + stdout, stderr, timedOut: status === null }
    })
    const result = await replaceInFiles('user', 'task', { ...input, regex: true, paths })
    expect(result).toEqual({ files: 1, replaced: 2, changed: ['first'], failed: ['slow', 'last'] })
    expect(callSandbox).toHaveBeenCalledTimes(1)
    expect(paths.map((name) => readFileSync(join(dir, name), 'utf8'))).toEqual(['cat! cat!', 'dog', 'cat cat', 'cat cat'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a failed fallback write or read leaves the rest of the batch and the next batch usable', async () => {
  const paths = Array.from({ length: 18 }, (_, index) => `file-${index}`)
  const failed = ['file-1', 'file-3', 'file-16']
  const changed = paths.filter((path) => !failed.includes(path))
  callSandbox.mockReset()
  callSandbox.mockResolvedValueOnce({ exitCode: 127, stdout: '' })
  callSandbox.mockImplementation(async (_user, _box, method, { path }) => {
    if (method === 'fs.read') {
      if (path === '/repo/file-3') throw new Error('read failed')
      return { type: 'file', base64: Buffer.from('cat cat').toString('base64') }
    }
    if (path === '/repo/file-1' || path === '/repo/file-16') throw new Error('write failed')
  })
  const result = await replaceInFiles('user', 'task', { ...input, paths })
  expect(result).toEqual({ files: 15, replaced: 30, changed, failed })
  expect(callSandbox).not.toHaveBeenCalledWith('user', 'box', 'fs.write', expect.anything())
})

test('an unreadable or invalid file is reported even if nothing was saved', async () => {
  callSandbox.mockReset()
  callSandbox.mockResolvedValueOnce({ type: 'file', base64: Buffer.from([0xff, 99, 97, 116]).toString('base64') })
  callSandbox.mockRejectedValueOnce(new Error('read failed'))
  const paths = ['invalid', 'unreadable']
  await expect(replaceInFiles('user', 'task', { ...input, paths })).resolves.toEqual({
    files: 0,
    replaced: 0,
    changed: [],
    failed: paths,
  })
  expect(callSandbox).toHaveBeenCalledTimes(2)
})

test('a file edited while the sandbox is saving keeps the newer edit', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lunal-edit-'))
  try {
    const path = join(dir, 'file')
    writeFileSync(path, 'cat')
    const edit = `
      const io = require('node:fs');
      const write = io.writeFileSync;
      io.writeFileSync = (...args) => {
        write(...args);
        write('file', 'newer edit');
      };
    `
    const stdout = execFileSync(process.execPath, ['-e', edit + IN_SANDBOX_REPLACE_SCRIPT], {
      cwd: dir,
      encoding: 'utf8',
      env: { LUNAL_ROOT: dir, LUNAL_SOURCE: 'cat', LUNAL_REPLACE: 'dog', LUNAL_PATHS: '["file"]' },
    })
    expect(readFileSync(path, 'utf8')).toBe('newer edit')
    expect(stdout).toBe('\n__LUNAL_REPLACE__\n0:-\n')
    expect(readdirSync(dir)).toEqual(['file'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test.each(['write', 'sync', 'rename'])('the sandbox keeps the original on a failed %s and reports the other changes', (operation) => {
  const dir = mkdtempSync(join(tmpdir(), 'lunal-partial-'))
  try {
    const paths = ['first', 'full', 'last']
    for (const name of paths) writeFileSync(join(dir, name), 'cat cat')
    chmodSync(join(dir, 'first'), 0o751)
    const failSecond = `
      const io = require('node:fs');
      const write = io.writeFileSync;
      const originalSync = io.fsync;
      const rename = io.renameSync;
      const operation = process.env.FAIL;
      let calls = 0;
      io.writeFileSync = (file, data, options) => {
        if (operation !== 'write' || ++calls !== 2) return write(file, data, options);
        write(file, data.slice(0, 1), options);
        throw new Error('disk full');
      };
      io.fsync = (fd, done) => {
        if (operation === 'sync' && ++calls === 2) return done(new Error('sync failed'));
        originalSync(fd, done);
      };
      io.renameSync = (from, to) => {
        if (operation === 'rename' && to.endsWith('full')) throw new Error('rename failed');
        rename(from, to);
      };
    `
    const stdout = execFileSync(process.execPath, ['-e', failSecond + IN_SANDBOX_REPLACE_SCRIPT], {
      cwd: dir,
      env: { FAIL: operation, LUNAL_ROOT: dir, LUNAL_SOURCE: 'cat', LUNAL_REPLACE: 'dog', LUNAL_PATHS: JSON.stringify(paths) },
      encoding: 'utf8',
    })
    expect(stdout.trim().split('\n').sort()).toEqual(['0:2', '1:-', '2:2', '__LUNAL_REPLACE__'])
    expect(paths.map((name) => readFileSync(join(dir, name), 'utf8'))).toEqual(['dog dog', 'cat cat', 'dog dog'])
    expect(readdirSync(dir).sort()).toEqual(paths)
    expect(statSync(join(dir, 'first')).mode & 0o777).toBe(0o751)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the sandbox leaves invalid UTF-8, hard links and symlinks alone', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lunal-links-'))
  try {
    const bytes = Buffer.from([0xff, 99, 97, 116])
    writeFileSync(join(dir, 'bad'), bytes)
    writeFileSync(join(dir, 'target'), 'cat')
    writeFileSync(join(dir, 'hard'), 'cat')
    linkSync(join(dir, 'hard'), join(dir, 'alias'))
    symlinkSync('target', join(dir, 'link'))
    symlinkSync('.', join(dir, 'folder'))
    const paths = ['bad', 'link', 'folder/target', 'hard']
    const stdout = execFileSync(process.execPath, ['-e', IN_SANDBOX_REPLACE_SCRIPT], {
      cwd: dir,
      env: { LUNAL_ROOT: dir, LUNAL_SOURCE: 'cat', LUNAL_REPLACE: 'dog', LUNAL_PATHS: JSON.stringify(paths) },
      encoding: 'utf8',
    })
    expect(stdout).toBe('\n__LUNAL_REPLACE__\n0:-\n1:-\n2:-\n3:-\n')
    expect(readFileSync(join(dir, 'bad'))).toEqual(bytes)
    expect(readFileSync(join(dir, 'hard'), 'utf8')).toBe('cat')
    expect(statSync(join(dir, 'hard')).ino).toBe(statSync(join(dir, 'alias')).ino)
    expect(readFileSync(join(dir, 'target'), 'utf8')).toBe('cat')
    expect(statSync(join(dir, 'link')).ino).toBe(statSync(join(dir, 'target')).ino)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the fallback keeps discovered paths intact and writes each file once', async () => {
  callSandbox.mockReset()
  callSandbox.mockResolvedValueOnce({ exitCode: 0, stdout: 'login banner\0one\ntwo\0' })
  callSandbox.mockResolvedValueOnce({ type: 'file', base64: Buffer.from('cat').toString('base64') })
  await expect(replaceInFiles('user', 'task', input)).resolves.toEqual({ files: 1, replaced: 1 })
  expect(callSandbox).toHaveBeenCalledWith('user', 'box', 'fs.read', { path: '/repo/one\ntwo', maxBytes: 1024 })
  expect(callSandbox.mock.calls[2]![3].path).toBe('/repo/one\ntwo')
})

test.each([
  { exitCode: 0, stdout: 'incomplete' },
  { exitCode: 2, stdout: 'partial\0' },
])('never writes a partial file list from ripgrep', async (result) => {
  callSandbox.mockReset()
  callSandbox.mockResolvedValueOnce(result)
  await expect(replaceInFiles('user', 'task', input)).rejects.toMatchObject({ code: 'replace_failed' })
  expect(callSandbox).toHaveBeenCalledTimes(1)
})

test.each(['', '__LUNAL_REPLACE__invalid', '__LUNAL_REPLACE__{"files":-1,"replaced":"two"}'])(
  'rejects an invalid sandbox result %j',
  async (stdout) => {
    callSandbox.mockReset()
    callSandbox.mockResolvedValueOnce({ exitCode: 0, stdout })
    await expect(replaceInFiles('user', 'task', { ...input, regex: true, paths: ['file'] })).rejects.toMatchObject({
      code: 'replace_failed',
    })
    expect(callSandbox).toHaveBeenCalledTimes(1)
  },
)

test('the fallback reads duplicate paths once even when the list is too long for a shell variable', async () => {
  callSandbox.mockReset()
  callSandbox.mockResolvedValue({ type: 'missing' })
  const paths = Array.from({ length: 40 }, (_, i) => 'a/'.repeat(1600) + i)
  await expect(replaceInFiles('user', 'task', { ...input, paths: [...paths, paths[0]!] })).resolves.toEqual({
    files: 0,
    replaced: 0,
    changed: [],
    failed: paths,
  })
  expect(callSandbox).toHaveBeenCalledTimes(paths.length)
  expect(callSandbox.mock.calls.every((call) => call[2] === 'fs.read')).toBe(true)
})
