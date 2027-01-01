import { posix } from 'node:path'
import { z } from 'zod'
import { badRequest, conflict, HttpError } from '../lib/http-error.js'
import { prisma } from '../lib/prisma.js'
import { taskSandbox } from './task-service.js'
import { callSandbox } from './daemon-service.js'
import { getRepoAccess } from './github-service.js'
import { authEnv, quote, sandboxRepos, tail, type SandboxRepo } from './repo-service.js'

/*
 * Source control for a task's repos: the branch, how far it
 * is ahead of what's pushed, recent commits, and committing and pushing.
 * Everything runs as git in the sandbox, through its daemon.
 */

const LOG_LIMIT = 50
/** Separates fields and records in git output: characters commit messages don't contain. */
const FIELD = '\x1f'
const RECORD = '\x1e'

const taskRepos = async (userId: string, taskId: string, options: { forWrite?: boolean } = {}) => {
  const task = await prisma.task.findFirst({ where: { id: taskId, userId }, include: { sandbox: true } })
  if (!task) throw new HttpError(404, 'not_found', 'Task not found.')
  if (options.forWrite && task.status === 'RUNNING') throw conflict('task_running', 'Wait for the task to finish first.')
  // Saved and removed while idle: brought back, work and all.
  const sandbox =
    task.sandbox && task.sandbox.status !== 'TERMINATED' && task.sandbox.status !== 'ERROR'
      ? task.sandbox
      : await taskSandbox(userId, taskId)
  if (!sandbox.repoPath) throw conflict('no_files', 'The repo isn’t cloned yet.')
  return { sandboxId: sandbox.id, root: sandbox.repoPath, repos: sandboxRepos(sandbox) }
}

const run = async (userId: string, sandboxId: string, command: string, env?: Record<string, string>, timeoutMs = 30_000) =>
  callSandbox(userId, sandboxId, 'exec', { command, env, timeoutMs }, { timeoutMs: timeoutMs + 10_000 })

const commitSchema = z.object({
  hash: z.string(),
  short: z.string(),
  subject: z.string(),
  author: z.string(),
  /** Unix seconds. */
  time: z.number(),
  /** Branches and tags pointing at it, like "HEAD -> main", "origin/main". */
  refs: z.array(z.string()),
})
export type Commit = z.infer<typeof commitSchema>

/** One repo's state: what the Source Control and Graph views show. */
const repoState = async (userId: string, sandboxId: string, root: string, repo: SandboxRepo) => {
  const script = [
    `cd ${quote(repo.path)} || exit 1`,
    'echo "$(git rev-parse --abbrev-ref HEAD 2>/dev/null)"',
    'echo "$(git rev-parse --abbrev-ref --symbolic-full-name @{u} 2>/dev/null)"',
    // Ahead of the upstream, or before the first push, of the branch the work started from.
    `if git rev-parse -q --verify @{u} >/dev/null 2>&1; then git rev-list --left-right --count HEAD...@{u}; else echo "$(git rev-list --count ${quote(`origin/${repo.baseBranch}`)}..HEAD 2>/dev/null || echo 0) 0"; fi`,
    // Branches, tags, stashes and remotes, for the pickers; then what's in progress.
    `echo "$(git for-each-ref --format='%(refname:short)' refs/heads | tr '\\n' '${FIELD}')"`,
    `echo "$(git for-each-ref --format='%(refname:short)' refs/remotes | grep -v '/HEAD$' | tr '\\n' '${FIELD}')"`,
    `echo "$(git tag --list --sort=-creatordate | head -n 200 | tr '\\n' '${FIELD}')"`,
    `echo "$(git stash list --format='%gs' | tr '\\n' '${FIELD}')"`,
    `echo "$(git remote | tr '\\n' '${FIELD}')"`,
    'if [ -d "$(git rev-parse --git-path rebase-merge)" ] || [ -d "$(git rev-parse --git-path rebase-apply)" ]; then echo rebase; elif git rev-parse -q --verify MERGE_HEAD >/dev/null; then echo merge; else echo; fi',
    `git log -n ${LOG_LIMIT} --format='%H${FIELD}%h${FIELD}%s${FIELD}%an${FIELD}%at${FIELD}%D${RECORD}' 2>/dev/null`,
  ].join('\n')
  const result = await run(userId, sandboxId, script)
  const [
    branch = '',
    upstream = '',
    counts = '0 0',
    heads = '',
    remotes = '',
    tags = '',
    stashes = '',
    remoteNames = '',
    inProgress = '',
    ...rest
  ] = result.stdout.split('\n')
  const list = (line: string) => line.split(FIELD).filter(Boolean)
  const [ahead = 0, behind = 0] = counts.trim().split(/\s+/).map(Number)
  const commits = rest
    .join('\n')
    .split(RECORD)
    .map((record) => record.trim())
    .filter(Boolean)
    .map((record) => {
      const [hash = '', short = '', subject = '', author = '', time = '0', refs = ''] = record.split(FIELD)
      return commitSchema.parse({
        hash,
        short,
        subject,
        author,
        time: Number(time),
        refs: refs ? refs.split(', ').filter(Boolean) : [],
      })
    })
  return {
    fullName: repo.fullName,
    /** The repo's folder relative to the files root ("" when the root is the repo). */
    folder: posix.relative(root, repo.path),
    branch,
    upstream: upstream || null,
    ahead: Number.isFinite(ahead) ? ahead : 0,
    behind: Number.isFinite(behind) ? behind : 0,
    branches: list(heads),
    remoteBranches: list(remotes),
    tags: list(tags),
    /** Newest first: index 0 is stash@{0}. */
    stashes: list(stashes),
    remotes: list(remoteNames),
    /** A merge or rebase waiting to be finished or aborted. */
    inProgress: (inProgress.trim() || null) as 'merge' | 'rebase' | null,
    commits,
  }
}

export const getGitState = async (userId: string, taskId: string) => {
  const { sandboxId, root, repos } = await taskRepos(userId, taskId)
  return { repos: await Promise.all(repos.map((repo) => repoState(userId, sandboxId, root, repo))) }
}

const findRepo = (repos: SandboxRepo[], fullName: string) => {
  const repo = repos.find((candidate) => candidate.fullName === fullName)
  if (!repo) throw badRequest('unknown_repo', 'That repo isn’t part of this task.')
  return repo
}

/*
 * Git operations, as the Source Control view runs them. Names and messages reach git only as
 * environment variables ("$NAME"), never pasted into the script. Commands
 * that talk to GitHub get a repo-scoped token as an HTTP header for that one
 * run, through git's GIT_CONFIG_* variables: never written to disk.
 */

const name = z.string().trim().min(1).max(200)
const stashIndex = z.number().int().min(0).max(1000)

export const gitOperation = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('commit'),
    message: z.string().max(10_000).default(''),
    amend: z.boolean().default(false),
    /** After committing: push, or pull then push (sync). */
    then: z.enum(['none', 'push', 'sync']).default('none'),
  }),
  z.object({ op: z.literal('undoCommit') }),
  z.object({ op: z.literal('pull'), rebase: z.boolean().default(false) }),
  z.object({ op: z.literal('push'), force: z.boolean().default(false) }),
  z.object({ op: z.literal('sync') }),
  z.object({ op: z.literal('fetch') }),
  z.object({ op: z.literal('checkout'), ref: name }),
  z.object({ op: z.literal('createBranch'), name, from: name.optional() }),
  z.object({ op: z.literal('renameBranch'), name }),
  z.object({ op: z.literal('deleteBranch'), name, force: z.boolean().default(false) }),
  z.object({ op: z.literal('merge'), ref: name }),
  z.object({ op: z.literal('rebase'), ref: name }),
  z.object({ op: z.literal('abort') }),
  z.object({ op: z.literal('stageAll') }),
  z.object({ op: z.literal('unstageAll') }),
  z.object({ op: z.literal('discardAll') }),
  z.object({
    op: z.literal('stash'),
    message: z.string().max(500).default(''),
    untracked: z.boolean().default(true),
    staged: z.boolean().default(false),
  }),
  z.object({ op: z.literal('stashApply'), index: stashIndex.default(0), pop: z.boolean().default(false) }),
  z.object({ op: z.literal('stashDrop'), index: stashIndex.default(0) }),
  z.object({ op: z.literal('stashClear') }),
  z.object({ op: z.literal('createTag'), name, message: z.string().max(2000).default('') }),
  z.object({ op: z.literal('deleteTag'), name }),
  z.object({ op: z.literal('pushTags') }),
  z.object({ op: z.literal('addRemote'), name, url: z.string().trim().min(1).max(500) }),
  z.object({ op: z.literal('removeRemote'), name }),
])
export type GitOperation = z.infer<typeof gitOperation>

/** Pushing the current branch: to its upstream, or published to origin under its name. */
const PUSH = (force: boolean) =>
  `if git rev-parse -q --verify @{u} >/dev/null 2>&1; then git push ${force ? '--force-with-lease' : ''}; else git push -u origin HEAD; fi`
const PULL = (rebase: boolean) =>
  `git rev-parse -q --verify @{u} >/dev/null 2>&1 || { echo "This branch isn't on GitHub yet: publish it first." >&2; exit 4; }\ngit pull ${rebase ? '--rebase' : '--no-rebase'}`

/** The script for an operation, its variables, and whether it talks to GitHub (needing push access, or just read). */
const script = (operation: GitOperation): { lines: string[]; env?: Record<string, string>; remote?: 'pull' | 'push' } => {
  switch (operation.op) {
    case 'commit': {
      const lines = [
        // What's staged if anything is, otherwise every change.
        'git diff --cached --quiet && git add -A',
        operation.amend
          ? operation.message.trim()
            ? 'git commit --amend -F - <<<"$MESSAGE"'
            : 'git commit --amend --no-edit'
          : 'git diff --cached --quiet && { echo "There are no changes to commit." >&2; exit 3; }\ngit commit -F - <<<"$MESSAGE"',
      ]
      if (operation.then === 'sync') lines.push(PULL(false))
      if (operation.then !== 'none') lines.push(PUSH(false))
      if (!operation.amend && !operation.message.trim()) throw badRequest('empty_message', 'Write a commit message.')
      return { lines, env: { MESSAGE: operation.message.trim() }, remote: operation.then === 'none' ? undefined : 'push' }
    }
    case 'undoCommit':
      return { lines: ['git reset --soft HEAD~1'] }
    case 'pull':
      return { lines: [PULL(operation.rebase)], remote: 'pull' }
    case 'push':
      return { lines: [PUSH(operation.force)], remote: 'push' }
    case 'sync':
      return { lines: [PULL(false), PUSH(false)], remote: 'push' }
    case 'fetch':
      return { lines: ['git fetch --all --prune --tags'], remote: 'pull' }
    case 'checkout':
      // A remote branch ("origin/x") checks out as a local "x" tracking it.
      return {
        lines: [
          'if git show-ref --verify -q "refs/heads/$REF"; then git switch "$REF"',
          // Its local branch if there's one already, else a new one tracking it.
          'elif git show-ref --verify -q "refs/remotes/$REF"; then',
          '  if git show-ref --verify -q "refs/heads/${REF#*/}"; then git switch "${REF#*/}"; else git switch --track "$REF"; fi',
          'else git switch --detach "$REF"; fi',
        ],
        env: { REF: operation.ref },
      }
    case 'createBranch':
      return {
        lines: [
          'git check-ref-format --branch "$NAME" >/dev/null',
          operation.from ? 'git switch -c "$NAME" "$FROM"' : 'git switch -c "$NAME"',
        ],
        env: { NAME: operation.name, FROM: operation.from ?? '' },
      }
    case 'renameBranch':
      return { lines: ['git check-ref-format --branch "$NAME" >/dev/null', 'git branch -m "$NAME"'], env: { NAME: operation.name } }
    case 'deleteBranch':
      return { lines: [`git branch ${operation.force ? '-D' : '-d'} -- "$NAME"`], env: { NAME: operation.name } }
    case 'merge':
      return { lines: ['git merge --no-edit "$REF"'], env: { REF: operation.ref } }
    case 'rebase':
      return { lines: ['git rebase "$REF"'], env: { REF: operation.ref } }
    case 'abort':
      return {
        lines: [
          'if [ -d "$(git rev-parse --git-path rebase-merge)" ] || [ -d "$(git rev-parse --git-path rebase-apply)" ]; then git rebase --abort',
          'elif git rev-parse -q --verify MERGE_HEAD >/dev/null; then git merge --abort',
          'elif git rev-parse -q --verify CHERRY_PICK_HEAD >/dev/null; then git cherry-pick --abort',
          'else echo "Nothing to abort." >&2; exit 3; fi',
        ],
      }
    case 'stageAll':
      return { lines: ['git add -A'] }
    case 'unstageAll':
      return { lines: ['git restore --staged :/ 2>/dev/null || git rm --cached -rq :/'] }
    case 'discardAll':
      return { lines: ['git restore --worktree :/', 'git clean -fdq'] }
    case 'stash':
      return {
        lines: [
          `git stash push ${operation.staged ? '--staged' : operation.untracked ? '--include-untracked' : ''} ${operation.message.trim() ? '-m "$MESSAGE"' : ''}`,
        ],
        env: { MESSAGE: operation.message.trim() },
      }
    case 'stashApply':
      return { lines: [`git stash ${operation.pop ? 'pop' : 'apply'} "stash@{$INDEX}"`], env: { INDEX: String(operation.index) } }
    case 'stashDrop':
      return { lines: ['git stash drop "stash@{$INDEX}"'], env: { INDEX: String(operation.index) } }
    case 'stashClear':
      return { lines: ['git stash clear'] }
    case 'createTag':
      return {
        lines: [
          'git check-ref-format "refs/tags/$NAME"',
          operation.message.trim() ? 'git tag -a "$NAME" -m "$MESSAGE"' : 'git tag "$NAME"',
        ],
        env: { NAME: operation.name, MESSAGE: operation.message.trim() },
      }
    case 'deleteTag':
      return { lines: ['git tag -d "$NAME"'], env: { NAME: operation.name } }
    case 'pushTags':
      return { lines: ['git push origin --tags'], remote: 'push' }
    case 'addRemote':
      return { lines: ['git remote add "$NAME" "$URL"'], env: { NAME: operation.name, URL: operation.url } }
    case 'removeRemote':
      return { lines: ['git remote remove "$NAME"'], env: { NAME: operation.name } }
  }
}

/**
 * Runs a git operation on one of the task's repos. Returns git's output, for
 * the Git Output log; a failure is an error carrying it.
 */
export const runGit = async (userId: string, taskId: string, input: { repo: string; operation: GitOperation }) => {
  const { sandboxId, repos } = await taskRepos(userId, taskId, { forWrite: true })
  const repo = findRepo(repos, input.repo)
  const { lines, env = {}, remote } = script(input.operation)
  // An empty project has no GitHub repo: only a remote the user gave it, with whatever sign-in git has there.
  if (remote && repo.local) {
    lines.unshift(`[ -n "$(git remote)" ] || { echo "This project isn’t on GitHub yet." >&2; exit 3; }`)
    env.GIT_TERMINAL_PROMPT = '0'
  } else if (remote) {
    const access = await getRepoAccess(userId, repo.fullName, remote)
    // GitHub auth as an HTTP header for this run only (git's GIT_CONFIG_* variables).
    Object.assign(env, {
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
      GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${authEnv(access).GIT_AUTH}`,
      GIT_TERMINAL_PROMPT: '0',
    })
  }
  const result = await run(userId, sandboxId, ['set -e', `cd ${quote(repo.path)}`, ...lines].join('\n'), env, remote ? 5 * 60_000 : 60_000)
  const output = [result.stdout, result.stderr]
    .filter((text) => text.trim())
    .join('\n')
    .trim()
  if (result.exitCode !== 0) {
    if (result.exitCode === 3) throw conflict('nothing_to_do', tail(result.stderr.trim() || 'Nothing to do.'))
    throw new HttpError(422, 'git_failed', tail(output || 'Git failed.'))
  }
  return { output }
}

/** Files root-relative paths name, as paths inside the repo; refuses anything outside it. */
const repoPaths = (repo: SandboxRepo, root: string, paths: string[]) => {
  const folder = posix.relative(root, repo.path)
  return paths.map((path) => {
    const clean = posix.normalize(path).replace(/^\/+/, '')
    const inside = folder ? (clean.startsWith(`${folder}/`) ? clean.slice(folder.length + 1) : null) : clean
    if (!inside || inside.startsWith('..') || inside.includes('\n')) throw badRequest('invalid_path', `${path} isn’t in ${repo.fullName}.`)
    return inside
  })
}

/** Runs a batched git script with validated repo-relative paths passed in `$LUNAL_PATHS` (one per line). */
const runForPaths = async (userId: string, taskId: string, input: { repo: string; paths: string[] }, scriptLines: string[]) => {
  const { sandboxId, root, repos } = await taskRepos(userId, taskId, { forWrite: true })
  const repo = findRepo(repos, input.repo)
  const paths = repoPaths(repo, root, input.paths)
  if (!paths.length) return { ok: true }
  const result = await run(userId, sandboxId, [`cd ${quote(repo.path)} || exit 1`, ...scriptLines].join('\n'), {
    LUNAL_PATHS: paths.join('\n'),
  })
  if (result.exitCode !== 0) throw new HttpError(422, 'git_failed', tail(result.stderr || result.stdout))
  return { ok: true }
}

/** Shell script to stage or unstage all paths in `$LUNAL_PATHS` in a single git invocation. */
export const stageScript = (stage: boolean) => {
  const input = "printf '%s\\n' \"$LUNAL_PATHS\" | tr '\\n' '\\0'"
  const fromStdin = '--pathspec-from-file=- --pathspec-file-nul'
  // Even with NUL delimiters, Git interprets names like [id].tsx as patterns by default.
  const literal = 'export GIT_LITERAL_PATHSPECS=1'
  if (stage) return [literal, `${input} | git add -A ${fromStdin}`]
  return [
    literal,
    'if git rev-parse -q --verify HEAD >/dev/null 2>&1; then',
    `  ${input} | git restore --staged ${fromStdin}`,
    'else',
    `  ${input} | git rm --cached -rq --ignore-unmatch ${fromStdin}`,
    'fi',
  ]
}

/** Restore tracked paths in bulk. Only clean paths we know are untracked. */
export const discardScript = () => [
  // A failed ls-files must never look like an empty index.
  'set -eo pipefail',
  'export GIT_LITERAL_PATHSPECS=1',
  'D=$(mktemp -d)',
  'trap \'rm -rf "$D"\' EXIT',
  'printf \'%s\\n\' "$LUNAL_PATHS" > "$D/all"',
  "tr '\\n' '\\0' < \"$D/all\" | xargs -0 git ls-files -z -- | tr '\\0' '\\n' > \"$D/tracked\"",
  // A directory with tracked children is a restore target, never a recursive clean.
  String.raw`awk '
    BEGIN { seen["."]=1 }
    FILENAME == tracked {
      seen[$0]=1
      p=$0
      while (sub(/\/[^\/]*$/, "", p)) seen[p]=1
      next
    }
    { sub(/\/$/, "") }
    $0 == "" { next }
    $0 in seen { print > t; next }
    { print > u }
  ' tracked="$D/tracked" t="$D/t" u="$D/u" "$D/tracked" "$D/all"`,
  'if [ -s "$D/t" ]; then tr \'\\n\' \'\\0\' < "$D/t" | git restore --worktree --pathspec-from-file=- --pathspec-file-nul; fi',
  'if [ -s "$D/u" ]; then tr \'\\n\' \'\\0\' < "$D/u" | xargs -0 git clean -fdq --; fi',
]

/** Stages or unstages files (the + and − on a row). */
export const stageFiles = (userId: string, taskId: string, input: { repo: string; paths: string[]; stage: boolean }) =>
  runForPaths(userId, taskId, input, stageScript(input.stage))

/** Throws away unstaged changes: tracked files go back to their staged or committed state, new files are deleted. */
export const discardFiles = (userId: string, taskId: string, input: { repo: string; paths: string[] }) =>
  runForPaths(userId, taskId, input, discardScript())

const MAX_VERSION_BYTES = 1024 * 1024

/**
 * A file as git has it, for the diff view: at HEAD (the last commit) or in
 * the index (staged). `content` is null when it isn't there (a new file),
 * or when it's binary or too large to show.
 */
export const readGitVersion = async (userId: string, taskId: string, input: { path: string; ref: 'HEAD' | 'index' }) => {
  const { sandboxId, root, repos } = await taskRepos(userId, taskId)
  const clean = posix.normalize(input.path).replace(/^\/+/, '')
  // The innermost repo holding the path.
  const repo = repos
    .filter((candidate) => {
      const folder = posix.relative(root, candidate.path)
      return !folder || clean.startsWith(`${folder}/`)
    })
    .sort((a, b) => b.path.length - a.path.length)[0]
  if (!repo) throw badRequest('invalid_path', `${input.path} isn’t in a repo.`)
  const [inside] = repoPaths(repo, root, [clean])
  const result = await run(
    userId,
    sandboxId,
    [
      `cd ${quote(repo.path)} || exit 1`,
      input.ref === 'HEAD' ? 'spec="HEAD:$P"' : 'spec=":$P"',
      'git cat-file -e "$spec" 2>/dev/null || { echo missing; exit 0; }',
      'size=$(git cat-file -s "$spec")',
      `[ "$size" -gt ${MAX_VERSION_BYTES} ] && { echo large; exit 0; }`,
      'echo ok',
      `git cat-file -p "$spec" | base64 | tr -d '\\n'`,
    ].join('\n'),
    { P: inside! },
  )
  if (result.exitCode !== 0) throw new HttpError(422, 'git_failed', tail(result.stderr || result.stdout))
  const [status = '', data = ''] = result.stdout.split('\n')
  if (status === 'missing') return { exists: false, content: null, binary: false, tooLarge: false }
  if (status === 'large') return { exists: true, content: null, binary: false, tooLarge: true }
  const buffer = Buffer.from(data, 'base64')
  if (buffer.subarray(0, 8000).includes(0)) return { exists: true, content: null, binary: true, tooLarge: false }
  return { exists: true, content: buffer.toString('utf8'), binary: false, tooLarge: false }
}
