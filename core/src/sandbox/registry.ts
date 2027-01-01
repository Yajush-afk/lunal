import { promigenceProvider } from './providers/promigence.js'
import { blaxelProvider } from './providers/blaxel.js'
import { cubicleProvider } from './providers/cubicle.js'
import { daytonaProvider } from './providers/daytona.js'
import { freestyleProvider } from './providers/freestyle.js'
import { koyebProvider } from './providers/koyeb.js'
import { modalProvider } from './providers/modal.js'
import { morphProvider } from './providers/morph.js'
import { spritesProvider } from './providers/sprites.js'
import { upstashProvider } from './providers/upstash.js'
import { tensorlakeProvider } from './providers/tensorlake.js'
import { maritimeProvider } from './providers/maritime.js'
import { beamProvider } from './providers/beam.js'
import { codesandboxProvider } from './providers/codesandbox.js'
import { northflankProvider } from './providers/northflank.js'
import { createosProvider } from './providers/createos.js'
import { superserveProvider } from './providers/superserve.js'
import { boatProvider } from './providers/boat.js'
import { langsmithProvider } from './providers/langsmith.js'
import { unikraftProvider } from './providers/unikraft.js'
import { isloProvider } from './providers/islo.js'
import { instaboxProvider } from './providers/instabox.js'
import { agent37Provider } from './providers/agent37.js'
import { vercelProvider } from './providers/vercel.js'
import type { SandboxProvider } from './types.js'

/**
 * Every supported provider, in the order Settings lists them: alphabetical, by name. Adding one =
 * write an adapter and list it here. Any Linux machine with a way to run a
 * command works: the daemon is installed at start where the image lacks it.
 */
// E2B is off for now: its template has one fixed size, as this E2B team can't
// build resizable ones. Its adapter (providers/e2b.ts) is kept: listing
// e2bProvider here again turns it back on.
const providers: SandboxProvider[] = [
  agent37Provider,
  beamProvider,
  blaxelProvider,
  boatProvider,
  codesandboxProvider,
  createosProvider,
  cubicleProvider,
  daytonaProvider,
  freestyleProvider,
  instaboxProvider,
  isloProvider,
  koyebProvider,
  langsmithProvider,
  maritimeProvider,
  modalProvider,
  morphProvider,
  northflankProvider,
  promigenceProvider,
  spritesProvider,
  superserveProvider,
  tensorlakeProvider,
  unikraftProvider,
  upstashProvider,
  vercelProvider,
]

const byId = new Map(providers.map((provider) => [provider.info.id, provider]))

export const listProviders = () => providers.map((provider) => provider.info)

export const getProvider = (id: string): SandboxProvider | undefined => byId.get(id)
