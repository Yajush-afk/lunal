/**
 * What each agent takes and what each sandbox is, in the few words that fit on
 * one line of onboarding. One that isn't here shows its own description, cut off.
 */
const SHORT: Record<string, string> = {
  'claude-code': 'Claude plan or API key',
  codex: 'ChatGPT plan or API key',
  opencode: 'ChatGPT, Copilot or any provider',
  gemini: 'Google account or API key',
  antigravity: 'Gemini API key',
  cursor: 'Cursor plan, with an API key',
  copilot: 'GitHub Copilot plan',
  pi: 'ChatGPT, Copilot or any provider',
  qwen: 'Model Studio API key',
  goose: 'Any model provider',
  kimi: 'Kimi plan or API key',
  kiro: 'Kiro Pro plan, with an API key',
  muse: 'Meta API key',
  'acp-registry': 'Any other agent that speaks ACP',

  agent37: 'Keeps its disk, sleeps when idle',
  beam: 'Containers with snapshots',
  blaxel: 'Resumes in milliseconds',
  boat: 'Made for coding agents',
  codesandbox: 'Resumes in seconds',
  createos: 'Pauses when idle',
  cubicle: 'Pauses with its memory',
  daytona: 'Dev machines with snapshots',
  e2b: 'Made for AI agents',
  freestyle: 'Fast Linux machines',
  instabox: 'Machines with Docker inside',
  islo: 'Keeps its disk, pauses when idle',
  koyeb: 'Scales to zero when idle',
  langsmith: 'Stops when idle, keeps its memory',
  maritime: 'Billed per second',
  modal: 'Fast containers, with GPUs',
  promigence: 'Saved Linux environments',
  morph: 'Branches in under a second',
  northflank: 'Runs in your own project',
  sprites: 'By Fly.io, with a 100 GB disk',
  superserve: 'Pauses when idle',
  tensorlake: 'Suspends with its memory',
  unikraft: 'Boots in milliseconds',
  upstash: 'Billed by active CPU time',
  vercel: 'Runs on your Vercel account',
}

export const shortLine = (item: { id: string; description: string }) => SHORT[item.id] ?? item.description
