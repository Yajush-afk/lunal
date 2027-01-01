// The page's words and links. Most copy edits happen here.

export const tagline = 'An open-source platform to run your coding agents in the cloud on your own subscriptions.'

// Link previews and search results. The image is public/og.png (scripts/og.mjs
// renders it); the alt text says what is on it.
export const title = 'Lunal: run Claude Code, Codex and Gemini in the cloud'
export const description =
  'Run Claude Code, Codex, Gemini and 10+ coding agents in the background, each in its own cloud sandbox, on your own subscriptions. Open source and self-hostable.'
export const ogAlt = 'Lunal: open-source platform to run your coding agents in the cloud on your own subscriptions.'
export const xHandle = '@uselunal'
// The page's colour in the browser's chrome, and the preview image's background.
export const themeColor = '#131315'

export const repo = 'lunal-cloud/lunal'
export const github = `https://github.com/${repo}`
export const discord = 'https://discord.gg/3jJSy3HWX9'
export const x = 'https://x.com/uselunal'
export const appStore = 'https://apps.apple.com/in/app/lunal-cloud-coding-agents/id6853563014'
export const instagram = 'https://www.instagram.com/uselunal'
export const facebook = 'https://www.facebook.com/profile.php?id=61597937787655'
export const linkedin = 'https://www.linkedin.com/company/uselunal/'
// The web app: app.lunal.cloud in production, localhost:3000 in dev (set by
// PUBLIC_APP_URL in landing/.env). "Try on Web" goes here, and so does the
// sign-in and dashboard hand-off for "Buy lifetime".
export const appUrl = import.meta.env.PUBLIC_APP_URL || 'https://app.lunal.cloud'
export const tryUrl = appUrl
// Where the app checks who's a student: signs them in first, then Settings → Plan.
export const studentUrl = `${appUrl}/students`

// The landing page is at the site root. Section links include it so they also
// work from other pages (the changelog).
export const home = '/'
// With the trailing slash: that is where each page lives, so no redirect.
export const changelog = '/changelog/'
export const pricing = '/pricing/'
export const students = '/students/'
export const download = '/download/'
export const terms = '/terms/'
export const privacy = '/privacy/'
export const refund = '/refund/'
export const deleteAccount = '/delete-account/'
// The core API. The pricing page reads the live Self-host price from it.
export const api = import.meta.env.PUBLIC_API_URL || 'https://api.lunal.cloud/api'

// Buying: the button checks Clerk's session (the same instance as the app, so
// the sign-in is shared across lunal.cloud). Signed out goes to the app's login
// and back; signed in goes to the checkout for their country (Tiun's or
// Polar's). The key is public, as in web/.env.production.
export const clerkKey = import.meta.env.PUBLIC_CLERK_PUBLISHABLE_KEY || 'pk_live_Y2xlcmsubHVuYWwuY2xvdWQk'
// Set it when the app's VITE_CLERK_PROXY_URL is, to the same address, or the sign-in isn't shared.
export const clerkProxyUrl = import.meta.env.PUBLIC_CLERK_PROXY_URL || ''

// PostHog's write-only project key, public like the ones above: counts visits,
// on lunal.cloud only (scripts/analytics.ts). The app uses the same one.
export const posthogKey = 'phc_osS9w9NuVrAVq6nFFrwWpxBqa7admMZHaBMUQbkth8BG'

// The Self-host price the page is built with, in cents: the charged price
// (Polar's or Tiun's) and the crossed-out one (the database's selfhost.originalCents).
// The page swaps in the live pair from the API when it answers.
export const selfHostPrice = { amount: 499, currency: 'usd', original: 4999 }

// What the Self-host plan gives: the same list as the app's plan dialog
// (web/src/components/billing/PlanDialog.tsx, SELF_HOST_PERKS). Keep them in step.
export const selfHostPerks = [
  'Unlimited tasks',
  'Connect any coding agent',
  'Connect any sandbox provider',
  'Terminal, previews, computer use, etc.',
  'Work saved and restored',
  'Early access to new features',
  'Free lifetime updates',
  'Pay once',
  'Priority support',
]

// The home page's FAQ. Every answer is shown, nothing opens or closes.
export const faq = [
  {
    q: 'How is Lunal different from Claude Code on the web or Codex cloud?',
    a: "Those run one company's agent on that company's machines. Lunal runs any of them side by side, in the sandbox provider you choose, on the subscriptions you already pay for. And it's open source.",
  },
  {
    q: 'What is Lunal?',
    a: 'Lunal runs your coding agents in cloud sandboxes, on your own subscriptions and keys. Start a few tasks, close your laptop, and come back to diffs.',
  },
  {
    q: 'Which agents and sandboxes can I use?',
    a: '24 sandbox providers and 13+ coding agents, including Claude Code, Codex and Gemini. Nearly every other agent works too, through the ACP Registry.',
  },
  {
    q: 'Do I pay Lunal for my agents and sandboxes?',
    a: 'No. Lunal charges nothing extra for them. Log in with the subscriptions you already have, even several at once, and your agents run on those. Your API keys are stored encrypted.',
  },
  {
    q: 'Is Lunal free for students?',
    a: 'Yes. Students get the Self-host plan free for a year, with a school email or a student ID, and can renew it while they study. See lunal.cloud/students.',
  },
  {
    q: 'What happens to my work when a sandbox stops?',
    a: 'With snapshots enabled, your uncommitted changes and agent sessions are restored. You can pick up where you left off, review the diff and push your commit.',
  },
  {
    q: 'Can I run more than one agent at a time?',
    a: 'Yes. Put several agents in one sandbox, each in its own chat, so one can fix a bug while another writes tests. Or give one agent several sandboxes, such as one per repo.',
  },
  {
    q: 'Can I preview my app in a browser?',
    a: 'Yes. Open your running app at localhost inside the sandbox browser, and use DevTools to inspect elements, read console logs and check network requests.',
  },
  {
    q: 'Can my agent use a desktop to test my app?',
    a: 'Yes. The sandbox has a full desktop. Your agent can click, type and open apps to try your app out, and you can watch the same screen live.',
  },
]

export const nav = [
  { label: 'Agents', href: `${home}#agents` },
  { label: 'Features', href: `${home}#features` },
  { label: 'Pricing', href: pricing },
  { label: 'Students', href: students },
  { label: 'Changelog', href: changelog },
]
