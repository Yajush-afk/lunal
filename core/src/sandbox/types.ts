/**
 * Provider-agnostic sandbox contract. Each provider adapter (E2B, Daytona,
 * Modal, Vercel, ...) implements `SandboxProvider`; the rest of the app only
 * talks to this interface.
 *
 * Adapters are stateless: every call receives the user's decrypted
 * credentials, so no provider client or key outlives a single operation.
 */

export type SandboxState = 'STARTING' | 'RUNNING' | 'STOPPED' | 'TERMINATED' | 'ERROR'

/** One input in the provider's "connect" form. */
export interface CredentialField {
  key: string
  label: string
  /** Rendered as a password input and never echoed back. */
  secret: boolean
  required: boolean
  placeholder?: string
  help?: string
  /** Renders a select instead of a text input. */
  /** `keysUrl`: where to get a key when this option is picked (a provider), in place of the connector's. */
  options?: { value: string; label: string; keysUrl?: string }[]
  /** Something long pasted whole, like a login file: a text box, up to 32 KB. */
  long?: boolean
  /** Shown (and sent) only while another field has one of these values: the base URL of a custom provider. */
  showWhen?: { field: string; values: string[] }
}

/** What the credential layer needs from anything users connect keys for (sandbox providers, agents). */
export interface ConnectorInfo {
  id: string
  name: string
  fields: CredentialField[]
  /** The secret field whose last 4 chars are shown as the credential hint. */
  primaryField: string
}

export interface Connector {
  info: ConnectorInfo
  /** Cheap authenticated call. Throws ProviderError('auth') when rejected. */
  verify(credentials: Credentials): Promise<void>
  /** What Settings shows to tell keys apart; otherwise the primary field's last 4 characters. */
  hint?(credentials: Credentials): string
  /** The biggest sandbox this account may start, where the provider says (null: no limit given). */
  sizeLimits?(credentials: Credentials): Promise<SizeLimits>
  /**
   * Before a sandbox is made: throws a ProviderError when this account can't
   * run Lunal's at all (Daytona's lower tiers cut the internet the daemon needs).
   * Says nothing when it can't tell: only a known problem stops a start.
   */
  preflight?(credentials: Credentials): Promise<void>
}

export interface SizeLimits {
  maxCpus: number | null
  maxMemoryGB: number | null
  /** The only machines this account may start, where the provider lists them (Instabox's free plan: 4 CPU / 8 GB). */
  allowed?: Machine[]
  /** Operating systems the provider runs but this account's plan doesn't, each with why, short ("Needs Pro plan"). */
  lockedPlatforms?: Partial<Record<Exclude<SandboxOs, 'linux'>, string>>
}

/** Machine sizes users pick per task, smallest first; each provider maps them to its own resources. */
export const MACHINE_SIZES = ['xsmall', 'small', 'medium', 'large', 'xlarge'] as const
export type MachineSize = (typeof MACHINE_SIZES)[number]

/** What each size is: 4 GB of memory per CPU. Providers that can match it exactly do. */
export const MACHINE_SPECS: Record<MachineSize, { cpus: number; memoryGB: number }> = {
  xsmall: { cpus: 1, memoryGB: 4 },
  small: { cpus: 2, memoryGB: 8 },
  medium: { cpus: 4, memoryGB: 16 },
  large: { cpus: 8, memoryGB: 32 },
  xlarge: { cpus: 16, memoryGB: 64 },
}

/** A machine as a provider runs it. */
export interface Machine {
  cpus: number
  memoryGB: number
}

export interface SizeOption extends Machine {
  id: MachineSize
  /** Why it can't be picked here; absent when it can. */
  unavailable?: string
}

/**
 * All sizes on a provider: as specified, or as `adapt` maps a size to what
 * the provider runs, or the reason it can't run it.
 */
export const sizeOptions = (
  adapt: (id: MachineSize) => { cpus: number; memoryGB: number } | string = (id) => MACHINE_SPECS[id],
): SizeOption[] =>
  MACHINE_SIZES.map((id) => {
    const adapted = adapt(id)
    if (typeof adapted === 'string') {
      return { id, cpus: MACHINE_SPECS[id].cpus, memoryGB: MACHINE_SPECS[id].memoryGB, unavailable: adapted }
    }
    return { id, cpus: adapted.cpus, memoryGB: adapted.memoryGB }
  })

/** Locks the sizes bigger than an account's limits. */
export const withinLimits = (sizes: SizeOption[], limits: SizeLimits): SizeOption[] =>
  sizes.map((size) => {
    if (size.unavailable) return size
    // Short: it's shown as a badge beside the size.
    if (limits.allowed && !limits.allowed.some((machine) => machine.cpus === size.cpus && machine.memoryGB === size.memoryGB)) {
      return { ...size, unavailable: 'Not on your plan' }
    }
    const tooBig =
      (limits.maxCpus !== null && size.cpus > limits.maxCpus) || (limits.maxMemoryGB !== null && size.memoryGB > limits.maxMemoryGB)
    if (!tooBig) return size
    const max = [limits.maxCpus !== null && `${limits.maxCpus} CPU`, limits.maxMemoryGB !== null && `${limits.maxMemoryGB} GB`]
      .filter(Boolean)
      .join(' / ')
    // Short: it's shown as a badge beside the size.
    return { ...size, unavailable: `Plan max ${max}` }
  })

/** The smallest size a provider turned down as too big for an account, and its words for why. */
export interface SizeCap {
  cpus: number
  memoryGB: number
  reason: string
  /** When it was turned down (ISO). */
  at: string
}

/** The badge on a size the provider already turned down for this account. */
export const OVER_ACCOUNT_LIMIT = 'Over your account limit'

/** Locks the sizes at least as big as one the provider turned down for this account. */
export const withinCap = (sizes: SizeOption[], cap: SizeCap | null): SizeOption[] =>
  cap
    ? sizes.map((size) =>
        size.unavailable || size.cpus < cap.cpus || size.memoryGB < cap.memoryGB
          ? size
          : // Short: it's shown as a badge beside the size. The provider's words are in cap.reason.
            { ...size, unavailable: OVER_ACCOUNT_LIMIT },
      )
    : sizes

/** The operating systems a sandbox can run. Every provider runs Linux; some also offer others (`ProviderInfo.platforms`). */
export const SANDBOX_OSES = ['linux', 'macos', 'windows'] as const
export type SandboxOs = (typeof SANDBOX_OSES)[number]

/** An operating system besides Linux that a provider's sandboxes can run, and how it differs. */
export interface PlatformInfo {
  os: Exclude<SandboxOs, 'linux'>
  /** The sizes it runs, of the provider's `sizes`. Absent: one fixed machine (`fixedLabel`). */
  sizes?: MachineSize[]
  /** The one machine it runs when the size is fixed, as the size menu shows it ("Mac, 24 GB"). */
  fixedLabel?: string
  /** False where it can't pause when idle, though the provider's Linux sandboxes can: Lunal saves its work and removes it instead. */
  pauseWhenIdle?: boolean
  /** What to know before picking it, short: its plan and price ("Pro plan · $0.50/hour, 24-hour minimum"). */
  note: string
}

export interface ProviderInfo extends ConnectorInfo {
  description: string
  website: string
  /** Where the user gets their API key. */
  keysUrl: string
  /** What `template` means for this provider, shown as the input label. */
  templateLabel: string
  defaultTemplate: string
  capabilities: {
    /** Ports must be declared at creation to get preview URLs. */
    portsAtCreate: boolean
    /** Can pause when idle and resume on use, keeping its disk (and memory, where supported). */
    pauseWhenIdle: boolean
    /** Can save a sandbox as a snapshot that new sandboxes start from. */
    snapshots: boolean
  }
  /** Every size, each with whether it can be picked; empty when the size is fixed. */
  sizes: SizeOption[]
  /** The one machine every sandbox gets, when the size is fixed (an E2B template). */
  fixedSize?: Machine
  /** Operating systems besides Linux its sandboxes can run. */
  platforms?: PlatformInfo[]
  /**
   * The longest a sandbox can live, for one with a fixed lifetime (no
   * `keepAwake`, can't pause): task sandboxes get all of it, and Lunal saves
   * their work before it ends.
   */
  maxLifetimeMs?: number
}

export type Credentials = Record<string, string>

export interface CreateSandboxInput {
  /** Our sandbox id; adapters tag the provider sandbox with it for traceability. */
  sandboxId: string
  template?: string
  /** A snapshot (from `snapshot`) to start from instead of the template. */
  snapshot?: string
  /** One of the provider's `sizes`; its default size when left out. */
  size?: MachineSize
  /** The operating system, one of the provider's `platforms`; Linux when left out. */
  os?: Exclude<SandboxOs, 'linux'>
  env?: Record<string, string>
  /**
   * How long the provider keeps it alive before stopping/killing it. With
   * `pauseWhenIdle`, how long it may sit idle before pausing.
   */
  timeoutMs: number
  /** Pause at the timeout instead of killing it. Only for providers with that capability. */
  pauseWhenIdle?: boolean
  /** Ports to expose (needed up front by some providers). */
  ports?: number[]
  /** Tags/labels/metadata set on the provider-side sandbox. */
  labels: Record<string, string>
}

export interface CreatedSandbox {
  externalId: string
  state: SandboxState
  /** The template it actually started from, when the adapter fell back from the one asked for. */
  template?: string
}

export interface ExecInput {
  command: string
  cwd?: string
  env?: Record<string, string>
  timeoutMs: number
}

export interface ExecResult {
  exitCode: number
  stdout: string
  /** Some providers (Daytona) merge stderr into stdout. */
  stderr: string
}

export interface PreviewUrl {
  url: string
  /** Some providers require this, sent in `tokenHeader`, to open the URL. */
  token?: string
  tokenHeader?: string
}

export interface BrowserUrl {
  url: string
  /** When it stops working (a signed one), if it does. */
  expiresAt?: number
}

/** How long a provider keeps a paused sandbox. */
export interface PausedFor {
  from: Date
  until: Date
}

export interface SandboxProvider extends Connector {
  info: ProviderInfo
  create(credentials: Credentials, input: CreateSandboxInput): Promise<CreatedSandbox>
  getState(credentials: Credentials, externalId: string): Promise<SandboxState>
  /** Runs one command and waits for it. Only for starting the daemon: everything else goes through it. */
  exec(credentials: Credentials, externalId: string, input: ExecInput): Promise<ExecResult>
  /** The provider's own URL for a port. Optional: Lunal's previews go through the daemon on every provider. */
  getPreviewUrl?(credentials: Credentials, externalId: string, port: number): Promise<PreviewUrl>
  /**
   * A URL for a port a browser can open with nothing more (no header), for
   * terminals and the desktop straight from the daemon. Opens the port if it
   * isn't, and gives the same URL when asked again; never opens or changes any
   * other. Null when this sandbox has none (a private one, or the port wasn't
   * opened when it was made). Core checks that it carries WebSockets. Optional.
   */
  getBrowserUrl?(credentials: Credentials, externalId: string, port: number): Promise<BrowserUrl | null>
  /**
   * A link to the machine's own screen, for a browser to frame and control
   * with nothing more, working for `ttlMs`: for Windows and macOS sandboxes,
   * which Lunal's own desktop (Linux) can't run on. Null when this key can't
   * make one.
   */
  screenLink?(credentials: Credentials, externalId: string, ttlMs: number): Promise<string | null>
  /** Ends every link to the screen, and what's connected through them. */
  endScreenLinks?(credentials: Credentials, externalId: string): Promise<void>
  /** Permanently destroys the sandbox. Must succeed if it is already gone. */
  destroy(credentials: Credentials, externalId: string): Promise<void>
  /**
   * For sandboxes that pause when idle: keeps it running (resuming it if
   * paused) for `timeoutMs` from now, then lets it pause. May shorten an
   * earlier, longer deadline. True when it wasn't up and is now, where the
   * adapter can tell: connections from before a pause are dead.
   */
  keepAwake?(credentials: Credentials, externalId: string, timeoutMs: number): Promise<boolean | void>
  /**
   * For sandboxes that don't pause on their own: pauses it now, keeping its
   * memory and disk, and `keepAwake` resumes it. Lunal calls it once the
   * owner's idle time has passed. Must succeed if it's already paused.
   */
  pause?(credentials: Credentials, externalId: string): Promise<void>
  /**
   * For providers that delete a sandbox left paused too long: when this one
   * was paused and when it's deleted, or null while it isn't paused. Waking
   * and pausing it again must start that time over: Lunal does so before it
   * runs out (`renewPausedSandboxes`).
   */
  pausedFor?(credentials: Credentials, externalId: string): Promise<PausedFor | null>
  /**
   * Saves the sandbox's disk (and on some providers its memory) as a snapshot
   * new sandboxes can start from. The sandbox may be stopped or paused by it:
   * callers throw it away afterwards. Returns the snapshot's id.
   */
  snapshot?(credentials: Credentials, externalId: string, name: string): Promise<string>
  /** Deletes a snapshot. Must succeed if it is already gone. */
  deleteSnapshot?(credentials: Credentials, snapshotId: string): Promise<void>
}

export type ProviderErrorKind =
  | 'auth'
  | 'not_found'
  | 'invalid_request'
  | 'rate_limited'
  | 'quota_exceeded'
  | 'timeout'
  | 'unavailable'
  /** This machine couldn't look up the provider's address (DNS). */
  | 'dns'
  /** The account's sandboxes can't reach the internet, which Lunal's daemon needs to connect. */
  | 'network_limited'
  | 'unknown'

/** Normalized error every adapter throws, whatever its SDK throws. */
export class ProviderError extends Error {
  constructor(
    readonly kind: ProviderErrorKind,
    message: string,
    readonly provider: string,
    override readonly cause?: unknown,
  ) {
    super(message)
    this.name = 'ProviderError'
  }
}
