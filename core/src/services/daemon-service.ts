import { DAEMON_TERMINAL_PORT, HEARTBEAT_MS, type DaemonMethod, type DaemonMethods } from '@lunal/shared'
import { LIGHT_DESKTOP } from './windows-desktop.js'
import { desktopAuthorization } from './desktop-access.js'
import { AUTHORIZATION_VAR, SCREEN_SETUP, SCREEN_SETUP_TIMEOUT_MS, startScreen } from './windows-screen.js'
import { env } from '../config/env.js'
import { daemonToken } from '../lib/crypto.js'
import { HttpError } from '../lib/http-error.js'
import { prisma } from '../lib/prisma.js'
import { daemonManifest } from './daemon-binary.js'
import { callDaemon, daemonSeenAt, daemonStatus, daemonWasPaused, waitForDaemon } from './daemon-gateway.js'
import { bumpTokenVersion, currentTokenVersion } from './sandbox-tokens.js'
import { renewGitLogin } from './git-login.js'
import { checkQuietSandbox, execOnProvider, withSandboxAwake, type HeldSandbox } from './sandbox-service.js'

/*
 * Gets a sandbox's daemon running and connected. Core starts it with one
 * provider exec, handing it this server's URL and the sandbox's token, then
 * waits for it to dial in. Everything after that goes through the daemon.
 *
 * The binary is baked into our sandbox image (sandbox-image/Dockerfile). When
 * CI has published binaries (daemon-binary.ts), the start script also checks
 * the one it has against them, and downloads the right one for the machine
 * when it's missing or out of date: so any Linux image works, and an old
 * sandbox or snapshot gets today's daemon.
 */

export const BINARY = 'lunal-daemon'
export const DAEMON_LOG = '/tmp/lunal-daemon.log'
const LOG = DAEMON_LOG
/** Where a downloaded daemon goes: the image's own user may not write to /usr/local/bin. */
export const INSTALL_DIR = '$HOME/.lunal/bin'
/** A daemon already running (a resumed sandbox) gets this long to reconnect on its own. */
const RECONNECT_GRACE_MS = 8_000
/** A resumed daemon may need to miss several heartbeats before it sees its old socket is dead. */
const PAUSE_RECONNECT_GRACE_MS = HEARTBEAT_MS * 5
/** A freshly started daemon gets this long to connect. */
const CONNECT_TIMEOUT_MS = 20_000

/**
 * Installs or updates the daemon when a published one is given (LUNAL_SHA_*,
 * LUNAL_DOWNLOAD), then starts it unless one is running. With RESTART=1, or
 * after an update, replaces a running one (it may be dialing a URL that
 * changed). Prints what it did, last. On macOS and Windows (Git Bash) it's
 * always downloaded, and Node is installed for the agents where there's none.
 */
const START_SCRIPT = `
OS="$(uname -s)"
case "$OS" in
  Darwin) PLATFORM=darwin ;;
  MINGW*|MSYS*|CYGWIN*) PLATFORM=windows ;;
  *) PLATFORM=linux ;;
esac
case "$(uname -m)" in
  x86_64|amd64) ARCH=x64 ;;
  aarch64|arm64) ARCH=arm64 ;;
  *) echo "Lunal's daemon doesn't run on $(uname -m) machines." >&2; exit 126 ;;
esac
TARGET="$PLATFORM-$ARCH"
# Instabox's Windows turns off Git Bash's path conversion, which curl.exe (/c/Users/…) and tasklist (//FI) below rely on.
[ "$PLATFORM" = windows ] && unset MSYS2_ARG_CONV_EXCL MSYS_NO_PATHCONV
# Its screen turns off after ten idle minutes, and would open black in the Desktop view.
[ "$PLATFORM" = windows ] && powercfg -x monitor-timeout-ac 0 >/dev/null 2>&1
# Its firewall closes every port: the daemon's own is opened, for terminals and the desktop straight to the browser.
if [ "$PLATFORM" = windows ] && ! netsh advfirewall firewall show rule name=Lunal >/dev/null 2>&1; then
  netsh advfirewall firewall add rule name=Lunal dir=in action=allow protocol=TCP localport=${DAEMON_TERMINAL_PORT} >/dev/null 2>&1
fi
${LIGHT_DESKTOP}
if [ "$PLATFORM" = windows ]; then light_desktop >/dev/null 2>&1 < /dev/null & fi
case "$TARGET" in
  linux-x64) WANT="$LUNAL_SHA_LINUX_X64"; WANT_MUSL="$LUNAL_SHA_LINUX_X64_MUSL" ;;
  linux-arm64) WANT="$LUNAL_SHA_LINUX_ARM64"; WANT_MUSL="$LUNAL_SHA_LINUX_ARM64_MUSL" ;;
  darwin-arm64) WANT="$LUNAL_SHA_DARWIN_ARM64" ;;
  darwin-x64) WANT="$LUNAL_SHA_DARWIN_X64" ;;
  windows-x64) WANT="$LUNAL_SHA_WINDOWS_X64" ;;
  *) echo "Lunal's daemon doesn't run on $OS $(uname -m) machines." >&2; exit 126 ;;
esac
# Alpine and other musl systems can't start a glibc binary ("No such file or directory"): they get the musl build.
if [ "$PLATFORM" = linux ] && ls /lib/ld-musl-* >/dev/null 2>&1; then
  if [ -n "$LUNAL_DOWNLOAD" ] && [ -z "$WANT_MUSL" ]; then echo "This sandbox's image uses musl (Alpine), and no daemon for it is published yet." >&2; exit 126; fi
  TARGET="$TARGET-musl"; WANT="$WANT_MUSL"
fi
# No image of ours has it built in on macOS or Windows: it's always downloaded there.
if [ "$PLATFORM" != linux ] && { [ -z "$LUNAL_DOWNLOAD" ] || [ -z "$WANT" ]; }; then
  echo "No Lunal daemon for $OS is published on this server yet." >&2; exit 126
fi
NAME=${BINARY}
[ "$PLATFORM" = windows ] && NAME=${BINARY}.exe
DIR="${INSTALL_DIR}"
BIN=""
if [ -x "$DIR/$NAME" ]; then BIN="$DIR/$NAME"; elif command -v $NAME >/dev/null 2>&1; then BIN="$(command -v $NAME)"; fi
sha() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -c1-64; else shasum -a 256 "$1" | cut -c1-64; fi; }
if [ -n "$WANT" ] && [ -n "$LUNAL_DOWNLOAD" ]; then
  HAVE=""
  [ -n "$BIN" ] && HAVE="$(sha "$BIN")"
  if [ "$HAVE" != "$WANT" ]; then
    mkdir -p "$DIR"
    TMP="$DIR/$NAME.download"
    # One try: a fresh link, then the file. curl's own --retry skips TLS and connection
    # errors, so a blip (an "unexpected eof" in the handshake) is retried here instead.
    fetch_daemon() {
      # On Windows a folder by this name can be left behind, which curl can't write over.
      rm -rf "$TMP"
      if command -v curl >/dev/null 2>&1; then
        # The header goes in on stdin (printf is built in): on curl's command line, anything in the sandbox could list it.
        LINK="$(printf 'Authorization: Bearer %s\\n' "$LUNAL_TOKEN" | curl -fsS --connect-timeout 15 -H @- "$LUNAL_DOWNLOAD/$TARGET")" &&
          curl -fsSL --connect-timeout 15 -o "$TMP" "$LINK"
      elif command -v wget >/dev/null 2>&1; then
        # wget can't take a header from stdin, so here the token is on its command line while it runs.
        LINK="$(wget -qO- --timeout=15 --header="Authorization: Bearer $LUNAL_TOKEN" "$LUNAL_DOWNLOAD/$TARGET")" &&
          wget -q --timeout=15 -O "$TMP" "$LINK"
      else
        echo "This sandbox has neither curl nor wget to download Lunal's daemon." >&2; exit 127
      fi
    }
    TRIED=0
    until fetch_daemon 2>"$TMP.err"; do
      TRIED=$((TRIED + 1))
      if [ "$TRIED" -ge 4 ]; then cat "$TMP.err" >&2; rm -f "$TMP.err"; echo "Couldn't download Lunal's daemon." >&2; exit 1; fi
      sleep "$TRIED"
    done
    rm -f "$TMP.err"
    if [ "$(sha "$TMP")" != "$WANT" ]; then rm -f "$TMP"; echo "The downloaded daemon didn't match its checksum." >&2; exit 1; fi
    # Windows can't replace a running program's file: stop it first (it's restarted below anyway).
    [ "$PLATFORM" = windows ] && taskkill //F //IM "$NAME" >/dev/null 2>&1 && sleep 1
    chmod 0755 "$TMP" && mv -f "$TMP" "$DIR/$NAME"
    BIN="$DIR/$NAME"
    RESTART=1
  fi
fi
[ -n "$BIN" ] || { echo "$NAME isn't installed in this sandbox's image." >&2; exit 127; }
# Agents install with npm, which a Mac or Windows machine may not have: Node goes in Lunal's own folder.
if [ "$PLATFORM" != linux ]; then
  NODE_DIR="$HOME/.lunal/node"
  if [ "$PLATFORM" = windows ]; then NODE_BIN="$NODE_DIR"; else NODE_BIN="$NODE_DIR/bin"; fi
  export PATH="$NODE_BIN:$PATH"
  if [ -x "$NODE_BIN/npm" ] || [ -f "$NODE_BIN/npm.cmd" ]; then export NPM_CONFIG_PREFIX="$NODE_DIR"; fi
  if ! command -v npm >/dev/null 2>&1; then
    case "$TARGET" in windows-x64) PACKAGE=win-x64.zip ;; *) PACKAGE="$TARGET.tar.gz" ;; esac
    NODE_URL=https://nodejs.org/dist/latest-v22.x
    LINE="$(curl -fsSL --connect-timeout 15 "$NODE_URL/SHASUMS256.txt" | grep " node-v[0-9.]*-$PACKAGE\\$")" || { echo "Couldn't find Node to install." >&2; exit 1; }
    FILE="\${LINE##* }"
    mkdir -p "$HOME/.lunal" && curl -fsSL --retry 4 --retry-all-errors --connect-timeout 15 -o "$HOME/.lunal/$FILE" "$NODE_URL/$FILE" || { echo "Couldn't download Node." >&2; exit 1; }
    if [ "$(sha "$HOME/.lunal/$FILE")" != "\${LINE%% *}" ]; then rm -f "$HOME/.lunal/$FILE"; echo "Node's download didn't match its checksum." >&2; exit 1; fi
    rm -rf "$NODE_DIR" "$NODE_DIR.unpack" && mkdir -p "$NODE_DIR.unpack"
    if [ "$PLATFORM" = windows ]; then
      powershell -NoProfile -Command "Expand-Archive -Force -Path '$(cygpath -w "$HOME/.lunal/$FILE")' -DestinationPath '$(cygpath -w "$NODE_DIR.unpack")'" >/dev/null || { echo "Couldn't unpack Node." >&2; exit 1; }
    else
      tar -xzf "$HOME/.lunal/$FILE" -C "$NODE_DIR.unpack" || { echo "Couldn't unpack Node." >&2; exit 1; }
    fi
    mv "$NODE_DIR.unpack"/node-v* "$NODE_DIR" && rm -rf "$NODE_DIR.unpack" "$HOME/.lunal/$FILE"
    export NPM_CONFIG_PREFIX="$NODE_DIR"
  fi
fi
is_running() {
  if [ "$PLATFORM" = windows ]; then tasklist //FI "IMAGENAME eq $NAME" //NH 2>/dev/null | grep -qi "$NAME"
  elif command -v pgrep >/dev/null 2>&1; then pgrep -x "$NAME" >/dev/null 2>&1
  else return 1; fi
}
if [ "$RESTART" != 1 ] && is_running; then echo running; exit 0; fi
if [ "$PLATFORM" = windows ]; then taskkill //F //IM "$NAME" >/dev/null 2>&1 && sleep 1; else pkill -x "$NAME" 2>/dev/null && sleep 0.3; fi
if [ "$PLATFORM" = windows ]; then
  # Windows' SSH server ends what a session started when it closes. A process WMI starts outside the session,
  # with none of its variables: a script it runs sets them, then deletes itself (it holds the token).
  LAUNCH="$DIR/start.sh"
  { export -p | grep -E ' (LUNAL_URL|LUNAL_TOKEN|IS_SANDBOX|PATH|NPM_CONFIG_PREFIX)='; echo 'rm -f "$0"'; printf 'exec %q > %q 2>&1 < /dev/null\\n' "$BIN" "${LOG}"; } > "$LAUNCH"
  COMMAND="\\"$(cygpath -w "$(command -v bash)")\\" \\"$(cygpath -w "$LAUNCH")\\""
  powershell -NoProfile -Command "\\$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = '$COMMAND' }; exit \\$r.ReturnValue" >/dev/null ||
    { rm -f "$LAUNCH"; nohup "$BIN" > ${LOG} 2>&1 < /dev/null & }
elif command -v setsid >/dev/null 2>&1; then setsid nohup "$BIN" > ${LOG} 2>&1 < /dev/null &
else nohup "$BIN" > ${LOG} 2>&1 < /dev/null &
fi
echo started
`

/** Where sandboxes download the daemon: this server's daemon route, over http(s). */
const downloadBase = (build?: string) => {
  const url = new URL(env.SANDBOX_API_URL!)
  url.protocol = url.protocol === 'wss:' ? 'https:' : url.protocol === 'ws:' ? 'http:' : url.protocol
  const base = `${url.origin}${url.pathname.replace(/\/$/, '')}/daemon/binary`
  return build ? `${base}/${build}` : base
}

const start = async (userId: string, sandboxId: string, restart: boolean) => {
  if (!env.SANDBOX_API_URL) {
    throw new HttpError(503, 'sandbox_api_url_missing', 'Set SANDBOX_API_URL so sandboxes can reach this server.')
  }
  const manifest = await daemonManifest()
  // A replaced daemon gets a fresh token, which retires the old one (and any copy of it). A start that
  // may find one running keeps the current version, so that one can still connect.
  const version = restart ? await bumpTokenVersion(sandboxId) : await currentTokenVersion(sandboxId)
  const result = await execOnProvider(userId, sandboxId, {
    command: START_SCRIPT,
    env: {
      LUNAL_URL: env.SANDBOX_API_URL,
      LUNAL_TOKEN: daemonToken(sandboxId, version),
      RESTART: restart ? '1' : '0',
      // Tells the agents they run in a sandbox. Claude Code won't skip permission checks as
      // root without it, and some providers (Modal) run sandboxes as root whatever the image says.
      IS_SANDBOX: '1',
      ...(manifest && {
        LUNAL_DOWNLOAD: downloadBase(manifest.versioned ? manifest.build : undefined),
        LUNAL_SHA_LINUX_X64: manifest.sha256['linux-x64'] ?? '',
        LUNAL_SHA_LINUX_ARM64: manifest.sha256['linux-arm64'] ?? '',
        LUNAL_SHA_LINUX_X64_MUSL: manifest.sha256['linux-x64-musl'] ?? '',
        LUNAL_SHA_LINUX_ARM64_MUSL: manifest.sha256['linux-arm64-musl'] ?? '',
        LUNAL_SHA_DARWIN_ARM64: manifest.sha256['darwin-arm64'] ?? '',
        LUNAL_SHA_DARWIN_X64: manifest.sha256['darwin-x64'] ?? '',
        LUNAL_SHA_WINDOWS_X64: manifest.sha256['windows-x64'] ?? '',
      }),
    },
    // Room for a download on a slow link (and Node's, on a Mac or Windows).
    timeoutMs: 240_000,
  })
  if (result.exitCode === 127) {
    throw new HttpError(
      422,
      'daemon_missing',
      (result.stderr || result.stdout).trim().split('\n').at(-1) || 'This sandbox has no Lunal daemon.',
    )
  }
  if (result.exitCode === 126) {
    throw new HttpError(422, 'daemon_unsupported', result.stderr.trim() || 'Lunal’s daemon doesn’t run on this machine.')
  }
  if (result.exitCode !== 0) {
    throw new HttpError(
      502,
      'daemon_start_failed',
      `Couldn’t start the Lunal daemon: ${(result.stderr || result.stdout).trim().slice(-500)}`,
    )
  }
  return result.stdout.trim().split('\n').at(-1) === 'running' ? 'running' : 'started'
}

/** The daemon's own log, for an error message when it doesn't connect. */
const logTail = async (userId: string, sandboxId: string) => {
  const result = await execOnProvider(userId, sandboxId, { command: `tail -c 800 ${LOG} 2>/dev/null`, timeoutMs: 15_000 }).catch(() => null)
  return result?.stdout.trim() ?? ''
}

const connect = async (userId: string, sandboxId: string) => {
  if (daemonStatus(sandboxId).connected) return
  const how = await start(userId, sandboxId, false)
  const grace = daemonWasPaused(sandboxId) ? PAUSE_RECONNECT_GRACE_MS : RECONNECT_GRACE_MS
  if (await waitForDaemon(sandboxId, how === 'running' ? grace : CONNECT_TIMEOUT_MS)) return
  // Running but not connecting: likely dialing an old URL. Start it over.
  if (how === 'running') {
    await start(userId, sandboxId, true)
    if (await waitForDaemon(sandboxId, CONNECT_TIMEOUT_MS)) {
      // Started over with a new token version, which retired the git helper's token: give it a new one.
      void renewGitLogin(userId, sandboxId).catch(() => {})
      return
    }
  }
  const log = await logTail(userId, sandboxId)
  throw new HttpError(
    504,
    'daemon_unreachable',
    `The sandbox couldn’t connect to ${env.SANDBOX_API_URL}. Check that SANDBOX_API_URL is reachable from the internet.${log ? `\n\n${log}` : ''}`,
  )
}

/** Windows screens being started, by sandbox: a second start would stop the first one's. */
const screens = new Map<string, Promise<DaemonMethods['exec']['result']>>()

/** Starts a Windows sandbox's own screen streaming, unless it is. What it prints: windows-screen.ts. */
export const runScreen = (userId: string, sandboxId: string) => {
  const inflight = screens.get(sandboxId)
  if (inflight) return inflight
  const command = startScreen(`${INSTALL_DIR}/${BINARY}.exe`)
  const env = { [AUTHORIZATION_VAR]: desktopAuthorization(sandboxId) }
  const job = callSandbox(userId, sandboxId, 'exec', { command, timeoutMs: 30_000, env }, { timeoutMs: 40_000 }).finally(() =>
    screens.delete(sandboxId),
  )
  screens.set(sandboxId, job)
  return job
}

/**
 * Gets a Windows sandbox what its screen needs, and starts it, so it's there
 * when the desktop is opened: with nobody watching it only waits. Not waited for.
 */
export const prepareScreen = async (sandboxId: string) => {
  const sandbox = await prisma.sandbox.findUnique({ where: { id: sandboxId }, select: { os: true, userId: true } })
  if (sandbox?.os !== 'windows') return
  const { exitCode } = await callDaemon(
    sandboxId,
    'exec',
    { command: SCREEN_SETUP, timeoutMs: SCREEN_SETUP_TIMEOUT_MS },
    { timeoutMs: SCREEN_SETUP_TIMEOUT_MS + 10_000 },
  )
  if (exitCode === 0) await runScreen(sandbox.userId, sandboxId)
}

/** Connects in flight, by sandbox: concurrent callers share one. */
const connecting = new Map<string, Promise<void>>()

/** Makes sure the sandbox's daemon is connected, starting it if needed. Resumes a paused sandbox. */
export const ensureDaemon = (userId: string, sandboxId: string) => {
  if (daemonStatus(sandboxId).connected) return Promise.resolve()
  const inflight = connecting.get(sandboxId)
  if (inflight) return inflight
  const job = connect(userId, sandboxId).finally(() => connecting.delete(sandboxId))
  void job.then(() => prepareScreen(sandboxId)).catch(() => {})
  connecting.set(sandboxId, job)
  return job
}

/** A call without an answer for this long: the daemon is asked if it's still there. */
const NO_ANSWER_MS = 3_000
/** And gets this long to say anything at all. */
const PING_TIMEOUT_MS = 2_000
/**
 * Calls sent again when a pause cut them off. It may have got through just
 * before, or still arrive when the sandbox resumes, so only ones that do no
 * harm twice: the daemon turns away a run it already has.
 */
const SAFE_TWICE: ReadonlySet<DaemonMethod> = new Set<DaemonMethod>(['agent.start', 'fs.list', 'fs.read'])

/** For a call that gets no answer: a busy daemon still answers this; a silent one's sandbox may have been paused. */
const checkSilent = async (userId: string, sandboxId: string) => {
  const askedAt = Date.now()
  await callDaemon(sandboxId, 'health', undefined, { timeoutMs: PING_TIMEOUT_MS }).catch(() => {})
  if (daemonStatus(sandboxId).connected && daemonSeenAt(sandboxId) < askedAt) await checkQuietSandbox(userId, sandboxId)
}

/**
 * Calls a method on the sandbox's daemon, connecting it first if needed.
 * Keeps a sandbox that pauses when idle awake while it runs. `held`: the
 * sandbox as a run holds it, so nothing is read from the database first.
 */
export const callSandbox = async <M extends DaemonMethod>(
  userId: string,
  sandboxId: string,
  method: M,
  params: DaemonMethods[M]['params'],
  options: { timeoutMs?: number; held?: HeldSandbox | null } = {},
): Promise<DaemonMethods[M]['result']> => {
  const timeoutMs = options.timeoutMs ?? 30_000
  const call = async () => {
    await ensureDaemon(userId, sandboxId)
    const silent = setTimeout(() => void checkSilent(userId, sandboxId).catch(() => {}), NO_ANSWER_MS)
    return callDaemon(sandboxId, method, params, { timeoutMs }).finally(() => clearTimeout(silent))
  }
  const run = () => (options.held ? options.held.awake(timeoutMs, call) : withSandboxAwake(userId, sandboxId, timeoutMs, call))
  try {
    return await run()
  } catch (error) {
    if (!(error instanceof HttpError && error.code === 'sandbox_paused' && SAFE_TWICE.has(method))) throw error
    return run()
  }
}
