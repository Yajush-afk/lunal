import { createHash } from 'node:crypto'
import { Worker } from 'node:worker_threads'
import { MAX_DAEMON_FILE_BYTES } from '@lunal/shared'
import { z } from 'zod'
import { badRequest, HttpError } from '../lib/http-error.js'
import { callSandbox } from './daemon-service.js'
import { absolute, cleanPath, MAX_FILE_BYTES, repoOf } from './file-service.js'
import { quote, tail } from './repo-service.js'

/*
 * Go to File and Search, with ripgrep in the sandbox: it skips
 * .git and what .gitignore ignores, by default.
 */

const MAX_INDEX = 50_000
const MAX_MATCHES = 2_000
const MAX_REPLACE_FILES = 500
const FILE_BATCH = 16
/** Longest preview of a matching line, cut around the first match. */
const PREVIEW = 240

const exec = (userId: string, sandboxId: string, command: string, env?: Record<string, string>) =>
  callSandbox(userId, sandboxId, 'exec', { command, env, timeoutMs: 30_000 }, { timeoutMs: 40_000 })

/** Every file, for Quick Open (⌘P). */
export const fileIndex = async (userId: string, taskId: string) => {
  const { sandboxId, root } = await repoOf(userId, taskId)
  const result = await exec(
    userId,
    sandboxId,
    `cd ${quote(root)} && rg --files --hidden -g '!.git/' 2>/dev/null | head -n ${MAX_INDEX + 1}`,
  )
  const paths = result.stdout.split('\n').filter(Boolean)
  return { paths: paths.slice(0, MAX_INDEX).sort(), truncated: paths.length > MAX_INDEX }
}

/** Query strings say "true"; JSON bodies send true. */
const flag = z.preprocess((value) => value === true || value === 'true' || value === '1', z.boolean())

export const searchQuery = z.object({
  query: z.string().min(1).max(1000),
  regex: flag,
  matchCase: flag,
  wholeWord: flag,
  /** Comma-separated globs: "files to include" / "files to exclude". */
  include: z.string().max(1000).default(''),
  exclude: z.string().max(1000).default(''),
})
export type SearchQuery = z.infer<typeof searchQuery>

const globs = (list: string, negate: boolean) =>
  list
    .split(',')
    .map((glob) => glob.trim())
    .filter(Boolean)
    // "src" means everything under it.
    .map((glob) => (glob.includes('*') || glob.includes('.') ? glob : `${glob.replace(/\/$/, '')}/**`))
    .map((glob) => `-g ${quote(`${negate ? '!' : ''}${glob}`)}`)
    .join(' ')

/** The rg flags for a query; the pattern itself goes in as $Q. */
const rgFlags = (query: SearchQuery) =>
  [
    '--hidden',
    "-g '!.git/'",
    query.matchCase ? '-s' : '-i',
    query.wholeWord ? '-w' : '',
    query.regex ? '' : '-F',
    globs(query.include, false),
    globs(query.exclude, true),
  ]
    .filter(Boolean)
    .join(' ')

const rgMatch = z.object({
  type: z.literal('match'),
  data: z.object({
    path: z.object({ text: z.string() }),
    lines: z.object({ text: z.string().optional() }),
    line_number: z.number(),
    submatches: z.array(z.object({ start: z.number(), end: z.number() })),
  }),
})

/** rg gives byte offsets; JS strings count UTF-16 units. */
const charIndex = (text: string, byte: number) => Buffer.from(text).subarray(0, byte).toString('utf8').length

/** Searches the files: each with its matching lines, the matches as [start, end) in the preview. */
export const searchFiles = async (userId: string, taskId: string, query: SearchQuery) => {
  const { sandboxId, root } = await repoOf(userId, taskId)
  const result = await exec(
    userId,
    sandboxId,
    `cd ${quote(root)} && rg --json --max-columns 2000 ${rgFlags(query)} -e "$Q" 2>&1 | head -n ${MAX_MATCHES * 2 + 500}`,
    { Q: query.query },
  )
  const files = new Map<string, { path: string; matches: { line: number; column: number; text: string; ranges: [number, number][] }[] }>()
  let count = 0
  let truncated = false
  for (const line of result.stdout.split('\n')) {
    if (!line.startsWith('{')) {
      // A bad regex: rg says why.
      if (line.includes('regex parse error') || line.includes('error parsing')) throw badRequest('invalid_regex', tail(result.stdout))
      continue
    }
    let parsed: z.infer<typeof rgMatch>
    try {
      const match = rgMatch.safeParse(JSON.parse(line))
      if (!match.success) continue
      parsed = match.data
    } catch {
      continue
    }
    if (count >= MAX_MATCHES) {
      truncated = true
      break
    }
    const raw = (parsed.data.lines.text ?? '').replace(/\r?\n$/, '')
    let ranges = parsed.data.submatches.map(({ start, end }) => [charIndex(raw, start), charIndex(raw, end)] as [number, number])
    if (!ranges.length) continue
    let text = raw
    const column = ranges[0]![0] + 1
    // Long lines: a window around the first match.
    if (text.length > PREVIEW) {
      const from = Math.max(0, ranges[0]![0] - 40)
      text = (from ? '…' : '') + text.slice(from, from + PREVIEW)
      const shift = from ? from - 1 : 0
      ranges = ranges.map(([a, b]) => [a - shift, b - shift] as [number, number]).filter(([a]) => a >= 0 && a < text.length)
    }
    const path = parsed.data.path.text.replace(/^\.\//, '')
    const file = files.get(path) ?? { path, matches: [] }
    file.matches.push({ line: parsed.data.line_number, column, text, ranges })
    files.set(path, file)
    count += ranges.length
  }
  return { files: [...files.values()], count, truncated }
}

/** Replace All uses JS regular expressions. Some ripgrep patterns have different semantics. */
const jsPattern = (query: SearchQuery) => {
  let source = query.regex ? query.query : query.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (query.wholeWord) source = `\\b(?:${source})\\b`
  try {
    return new RegExp(source, query.matchCase ? 'gm' : 'gim')
  } catch {
    throw badRequest('invalid_regex', 'That regular expression isn’t valid.')
  }
}

/** Keep this self-contained. The sandbox and the fallback run the same replacement code. */
const replaceText = (text: string, pattern: RegExp, replacement: string, regex: boolean, maxBytes: number) => {
  let hits = 0
  let inserted = 0
  // Regex mode expands $$, $& and numbered captures ($1–$99).
  // We deliberately leave $<name>, $` and $' literal, unlike String.replace.
  // Plain text mode inserts the entire replacement as typed.
  const next = text.replace(pattern, (match, ...args) => {
    hits++
    // Bound expansion before building a huge string. UTF-8 can take more than
    // one byte per code unit, so also check the complete byte count below.
    if (!regex || !replacement.includes('$')) {
      inserted += replacement.length
      if (inserted > maxBytes) throw new RangeError('Replacement too large')
      return replacement
    }
    // After the captures, JS passes the offset, the entire file and, for named groups, a groups object.
    const captureCount = args.length - (typeof args.at(-1) === 'object' ? 3 : 2)
    const captures = args.slice(0, captureCount)
    let expanded = 0
    const capture = (value: string) => {
      expanded += value.length
      if (inserted + expanded > maxBytes) throw new RangeError('Replacement too large')
      return value
    }
    const value = replacement.replace(/\$(\$|&|\d{1,2})/g, (token, ref: string) => {
      if (ref === '$') return '$'
      if (ref === '&') return capture(match)
      const index = Number(ref)
      if (index > 0 && index <= captureCount) return capture(captures[index - 1] ?? '')
      // With just one capture, $10 means $1 followed by a literal 0.
      const firstDigit = Number(ref[0])
      if (ref.length === 2 && firstDigit > 0 && firstDigit <= captureCount) return capture(captures[firstDigit - 1] ?? '') + ref[1]
      return token
    })
    inserted += value.length
    if (inserted > maxBytes) throw new RangeError('Replacement too large')
    return value
  })
  return Buffer.byteLength(next) <= maxBytes ? { hits, next } : null
}

// Both paths keep the confirmation order. Zero means no match, null means the file failed.
const replacementSummary = (paths: string[], hits: (number | null)[]) => {
  const changed = paths.filter((_, i) => (hits[i] ?? 0) > 0)
  const failed = paths.filter((_, i) => hits[i] == null)
  const replaced = hits.reduce<number>((sum, n) => sum + (n ?? 0), 0)
  return { files: changed.length, replaced, ...(failed.length && { changed, failed }) }
}

// A single worker handles one file at a time. Start its timer on dispatch,
// so a file queued behind a slow match still gets its own five seconds.
const regexWorker = (worker: Worker) => {
  type Output = ReturnType<typeof replaceText>
  let stopped = false
  let finish: ((result: Output) => void) | undefined
  let pending = Promise.resolve<Output>(null)
  const stop = () => {
    if (stopped) return
    stopped = true
    finish?.(null)
    void worker.terminate()
  }
  worker.once('error', stop)
  worker.once('exit', stop)
  worker.on('message', (result: Output) => finish?.(result))
  const run = (text: string, timeout = 5_000) => {
    pending = pending.then(() => {
      if (stopped || timeout <= 0) return null
      return new Promise<Output>((resolve) => {
        const timer = setTimeout(stop, Math.min(timeout, 5_000))
        finish = (result) => {
          clearTimeout(timer)
          finish = undefined
          resolve(result)
        }
        worker.postMessage(text)
      })
    })
    return pending
  }
  return {
    run,
    stop,
    get stopped() {
      return stopped
    },
  }
}

const REGEX_SCRIPT = `
  const { parentPort, workerData } = require('node:worker_threads');
  const replaceText = ${replaceText.toString()};
  parentPort.on('message', (text) => {
    try {
      parentPort.postMessage(replaceText(text, workerData.pattern, workerData.replacement, true, ${MAX_DAEMON_FILE_BYTES}));
    } catch {
      parentPort.postMessage(null);
    }
  });
`

const REPLACE_MARKER = '\n__LUNAL_REPLACE__\n'

/**
 * Run next to the files in the sandbox. Leave time for shutdown before the
 * 30 s command limit. Flush each result immediately so a kill can't hide
 * earlier saves. Only indices and counts cross stdout, never file names.
 */
export const IN_SANDBOX_REPLACE_SCRIPT = `
const fs = require('node:fs');
const sync = require('node:util').promisify(fs.fsync);
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const deadline = Date.now() + 25_000;
const root = fs.realpathSync(process.env.LUNAL_ROOT || '.');
const pattern = new RegExp(process.env.LUNAL_SOURCE, process.env.LUNAL_FLAGS || 'gm');
const replacement = process.env.LUNAL_REPLACE ?? '';
const maxBytes = Number(process.env.LUNAL_MAX_BYTES || 1048576);
const paths = JSON.parse(process.env.LUNAL_PATHS);
const replaceText = ${replaceText.toString()};
const regexWorker = ${regexWorker.toString()};
const worker = process.env.LUNAL_REGEX === '1'
  ? regexWorker(new (require('node:worker_threads').Worker)(${JSON.stringify(REGEX_SCRIPT)}, { eval: true, workerData: { pattern, replacement } }))
  : null;
async function replaceFile(rel) {
  const full = path.resolve(root, rel);
  const name = path.relative(root, full);
  if (!name || path.isAbsolute(name) || name === '..' || name.startsWith('..' + path.sep)) return null;
  const st = fs.lstatSync(full);
  if (!st.isFile() || st.nlink > 1 || st.size > maxBytes || fs.realpathSync(full) !== full) return null;
  const buf = fs.readFileSync(full);
  if (buf.length > maxBytes || buf.subarray(0, 8000).includes(0)) return null;
  const text = buf.toString('utf8');
  if (!buf.equals(Buffer.from(text))) return null;
  const change = worker
    ? await worker.run(text, deadline - Date.now())
    : replaceText(text, pattern, replacement, false, ${MAX_DAEMON_FILE_BYTES});
  if (!change || Date.now() >= deadline) return null;
  if (!change.hits) return 0;
  fs.accessSync(full, fs.constants.W_OK);
  const temp = path.join(path.dirname(full), '.lunal-' + randomUUID() + '.tmp');
  const fd = fs.openSync(temp, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, change.next, 'utf8');
      if (process.platform !== 'win32') {
        const { uid, gid } = fs.fstatSync(fd);
        if (uid !== st.uid || gid !== st.gid) fs.fchownSync(fd, st.uid, st.gid);
      }
      fs.fchmodSync(fd, st.mode & 0o777);
      await sync(fd);
    } finally {
      fs.closeSync(fd);
    }
    const current = fs.lstatSync(full);
    if (current.ino !== st.ino || current.ctimeMs !== st.ctimeMs || current.nlink > 1 || current.size !== st.size) {
      throw new Error('File changed while saving');
    }
    fs.renameSync(temp, full);
  } catch (error) {
    fs.unlinkSync(temp);
    throw error;
  }
  return change.hits;
}
async function run() {
  try {
    fs.writeSync(1, ${JSON.stringify(REPLACE_MARKER)});
    // Overlap disk flushes for literal edits. There is only one regex worker.
    const batch = worker ? 1 : ${FILE_BATCH};
    for (let i = 0; i < paths.length && !worker?.stopped && Date.now() < deadline; i += batch) {
      await Promise.all(paths.slice(i, i + batch).map(async (rel, offset) => {
        const hits = await replaceFile(rel).catch(() => null);
        fs.writeSync(1, (i + offset) + ':' + (hits ?? '-') + '\\n');
      }));
    }
  } finally {
    worker?.stop();
  }
}
run().catch(() => { process.exitCode = 1 });
`

const replaceViaFiles = async (
  userId: string,
  sandboxId: string,
  root: string,
  paths: string[],
  pattern: RegExp,
  input: { regex: boolean; replace: string },
) => {
  const results: (number | null)[] = []
  let unsupported = false
  const worker = input.regex
    ? regexWorker(new Worker(REGEX_SCRIPT, { eval: true, workerData: { pattern, replacement: input.replace } }))
    : null
  try {
    for (let i = 0; i < paths.length && !worker?.stopped; i += FILE_BATCH) {
      const batch = paths.slice(i, i + FILE_BATCH)
      const completed = await Promise.allSettled(
        batch.map(async (path) => {
          const full = absolute(root, path)
          const read = await callSandbox(userId, sandboxId, 'fs.read', { path: full, maxBytes: MAX_FILE_BYTES })
          if (read.type !== 'file' || read.base64 === null) return null
          const buffer = Buffer.from(read.base64, 'base64')
          if (buffer.length > MAX_FILE_BYTES || buffer.subarray(0, 8000).includes(0)) return null
          const text = buffer.toString('utf8')
          if (!buffer.equals(Buffer.from(text))) return null
          const change = worker ? await worker.run(text) : replaceText(text, pattern, input.replace, false, MAX_DAEMON_FILE_BYTES)
          if (!change) return null
          const { hits, next } = change
          if (!hits) return 0
          const originalHash = createHash('sha256').update(buffer).digest('hex')
          await callSandbox(userId, sandboxId, 'fs.replace', {
            root,
            path: full,
            originalHash,
            base64: Buffer.from(next).toString('base64'),
          })
          return hits
        }),
      )
      for (const result of completed) results.push(result.status === 'fulfilled' ? result.value : null)
      // Only retry in the sandbox when an old daemon explicitly refused every
      // write. A timeout or a partial success could otherwise apply an edit twice.
      if (batch.length === paths.length && !results.some(Boolean)) {
        const errors = completed.filter((r) => r.status === 'rejected')
        unsupported =
          errors.length > 0 && errors.every(({ reason }) => reason instanceof HttpError && reason.code === 'daemon_unknown_method')
      }
    }
    return { counts: replacementSummary(paths, results), unsupported }
  } finally {
    worker?.stop()
  }
}

// Collect the whole list before writing anything. rg exits 1 when there are no matches.
const listMatches = (root: string, input: SearchQuery) => `
cd ${quote(root)} || exit 2
set -o pipefail
printf '\\0'
{ rg -l --null ${rgFlags(input)} -e "$Q" . || [ "$?" = 1 ]; } | (
  count=0
  while IFS= read -r -d '' file; do
    (( ++count <= ${MAX_REPLACE_FILES} )) || exit 4
    printf '%s\\0' "$file" || exit 2
  done
)`

const tooManyFiles = () => badRequest('too_many_files', `Replace in at most ${MAX_REPLACE_FILES} files at once.`)

// Older clients omit paths. Get the complete list before any edits so we also
// know which files weren't reached if the command stops partway through.
const matchingPaths = async (userId: string, sandboxId: string, root: string, input: SearchQuery) => {
  const listed = await exec(userId, sandboxId, listMatches(root, input), { Q: input.query })
  if (listed.exitCode === 4) throw tooManyFiles()
  if (listed.exitCode !== 0 || !listed.stdout.endsWith('\0')) {
    throw new HttpError(502, 'replace_failed', 'Could not list all matching files.')
  }
  // The first NUL separates any login banner from the file names.
  return listed.stdout.split('\0').slice(1, -1)
}

const readReplaceResult = (paths: string[], stdout: string, exitCode: number | null) => {
  const start = stdout.lastIndexOf(REPLACE_MARKER)
  if (start === -1) {
    // A missing runtime is safe to retry only if the script never started.
    if (exitCode === 127) return null
    if (exitCode !== 0) return replacementSummary(paths, [])
    throw new HttpError(502, 'replace_failed', 'Invalid replacement result from the sandbox.')
  }
  const hits: (number | null)[] = []
  // Ignore an incomplete last line. Missing records count as failed, never as
  // zero matches. Use the original paths rather than trusting names from stdout.
  const lines = stdout.slice(start + REPLACE_MARKER.length).split('\n')
  for (const line of lines.slice(0, -1)) {
    const record = /^(\d+):(-|\d+)$/.exec(line)
    if (!record) break
    const index = Number(record[1])
    if (index >= paths.length || index in hits) break
    const count = record[2] === '-' ? null : Number(record[2])
    if (count !== null && (!Number.isSafeInteger(count) || count > MAX_FILE_BYTES + 1)) break
    hits[index] = count
  }
  return replacementSummary(paths, hits)
}

/** Replaces every match in the matching files (or just `paths`): Replace All. */
export const replaceInFiles = async (userId: string, taskId: string, input: SearchQuery & { replace: string; paths?: string[] }) => {
  const { sandboxId, root } = await repoOf(userId, taskId, { forWrite: true })
  const pattern = jsPattern(input)
  const selected = input.paths ?? (await matchingPaths(userId, sandboxId, root, input))
  const paths = [...new Set(selected.map(cleanPath).filter(Boolean))]
  if (paths.length > MAX_REPLACE_FILES) throw tooManyFiles()

  // One batch of literal edits costs two round trips and avoids starting a shell and JS runtime.
  const direct = paths.length <= FILE_BATCH && !input.regex ? await replaceViaFiles(userId, sandboxId, root, paths, pattern, input) : null
  let counts = direct?.counts
  const names = JSON.stringify(paths)
  // A single environment variable is limited to 128 KiB on typical Linux sandboxes.
  if ((!direct || direct.unsupported) && paths.length && Buffer.byteLength(names) < 120 * 1024) {
    // Bash resolves the workspace (including Git Bash's /c/... paths). Keep MSYS
    // from translating replacement text or regexes that look like paths. exec
    // makes sure the daemon's timeout applies to the JS process itself.
    const command = `
if command -v node >/dev/null 2>&1; then JS=node; elif command -v bun >/dev/null 2>&1; then JS=bun; else exit 127; fi
# Let Node flush a whole batch together, respecting an explicit thread pool size.
if [ "$LUNAL_REGEX" = 0 ]; then export UV_THREADPOOL_SIZE=\${UV_THREADPOOL_SIZE:-${FILE_BATCH}}; fi
cd "$LUNAL_ROOT" && LUNAL_ROOT=. MSYS2_ARG_CONV_EXCL='*' MSYS2_ENV_CONV_EXCL='LUNAL_' exec "$JS" -e ${quote(IN_SANDBOX_REPLACE_SCRIPT)}`
    const result = await exec(userId, sandboxId, command, {
      LUNAL_ROOT: root,
      LUNAL_SOURCE: pattern.source,
      LUNAL_FLAGS: pattern.flags,
      LUNAL_REGEX: input.regex ? '1' : '0',
      LUNAL_REPLACE: input.replace,
      LUNAL_MAX_BYTES: String(MAX_FILE_BYTES),
      LUNAL_PATHS: names,
    })
    counts = readReplaceResult(paths, result.stdout, result.exitCode) ?? counts
  }
  counts ??= (await replaceViaFiles(userId, sandboxId, root, paths, pattern, input)).counts
  if (!counts.files && !counts.failed?.length && input.paths) throw new HttpError(409, 'nothing_replaced', 'No matches left to replace.')
  return counts
}
