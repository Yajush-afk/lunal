# Lunal design system

How Lunal looks and behaves: the rules the app follows, its tokens, and its recurring patterns.

The iOS and Android app follows the same system, adapted for touch: see section 5.

---

## 0. Lunal's own rules

What the app actually does. Where these differ from the general notes below, **these win**. Tokens live in `web/src/index.css`.

**Keep it simple**
- **No tray + card, no near-black backgrounds.** The dark gray tray (`--tray`) confuses people; don't put cards inside trays or controls on black. Exceptions, on purpose: the task box (composer) and the onboarding card, which copies it. For soft fills use `--wash` / `--wash-strong`: segmented tracks, chips, code, table headers, key rows, skeletons.
- **Settings groups are cards.** Each group of rows sits on one card: `bg-surface`, `rounded-xl` (12px), `shadow-card`. Rows inside are divided by hairlines and padded 16px in (`rowsClass` / `cardClass` in `components/settings/SettingsFrame.tsx`). The section title and description sit above the card, on the page. A row is title and description on the left, the control on the right (`SettingRow`).
- **Galleries sit on a card too**, padded 16px (the theme gallery).
- **All connectors (agents, sandbox providers) share one card**, a row each with hairlines between. Connected ones come first, each with its keys and usage under it; the rest are in alphabetical order. The 36px mark tile shows the real logo: agents via `AgentLogo`, every sandbox provider via `SandboxLogo` (Simple Icons where they have one; the rest from each provider's own SVG, or its icon traced, in `sandbox-marks.json`, without its background tile). Marks are drawn in their brand's colors (Claude's orange, Modal's green, E2B's orange, Upstash's green, Northflank's and Unikraft's gradients, Agent37's two greens…). A brand color too dark or too light for a mode gets a shade of itself there (Superserve's pale green turns darker in light mode, Boat's blue lighter in dark mode). Brands that are black and white (Vercel, Daytona, CodeSandbox, Koyeb, Freestyle, Blaxel, Tensorlake, Beam, CreateOS, Maritime, Instabox) take the text color. It falls back to the initial when there is no logo. A sandbox key with live sandboxes shows a green "2 running" chip.

**Corners** (see 2.4)
- Corners are kept a little tight throughout (see 2.4).
- Sidebar rows (nav, tasks, account) and the sidebar search field are **6px**. Don't change them with the rest of the scale.

**Sidebars**
- Menu rows are 32px with 6px corners, the same as sidebar rows.
- The account menu (the user row) has Settings, then **Appearance ›**, a side list of two rows, **Mode ›** and **Theme ›**, each showing its current value and opening its own side list: Light, Dark, System; and every color theme, with a small two-tone dot. A check marks the current one, and picking keeps the menu open. Then Support › (headset icon), then Sign out.
- **Signing out** (and deleting the account) shows the loader, then leaves for the website (lunal.cloud); a self-hosted app goes to its own sign-in page.
- Beside the account row, at the sidebar's foot (main and settings sidebars), a ghost **Feedback** icon button (chat bubble) opens a small menu upward: Send feedback (chat bubble) and Report a bug (bug). Each opens a dialog with one textarea, Cancel and Send (⌘Enter sends); a toast thanks you and it's saved server-side with the page it came from.
- While onboarding isn't finished (and isn't open), the sidebar's foot shows a **Finish onboarding** card above Get Self-host: `bg-surface`, 10px corners, `shadow-card` (stronger on hover), padded 12px; "Finish onboarding" (13px medium) with "2 of 5" faint on the right, then each step on its own line (12.5px, 8px apart): a 16px soft-green check once done (faint text), else an empty ringed circle (the next step medium, the rest muted). The whole card opens onboarding. 
- **How the main sidebar lists threads** is a choice in Settings → Appearance → **Sidebar** (Threads: List or By environment, `lib/sidebarThreads.ts`, kept in the browser), picked from two tiles like Mode's (3:2, two across in 300px, a 1.5px `--brand` ring on the chosen one), each a miniature sidebar in the current theme: bars for titles, a gray and a brand dot for the logos (List only), and the page's edge at the right. Beside tiles (here and Mode), a row's name and line sit at the top left, not centered. **List** is the default and is what the next points describe; By environment has its own below.
- The main sidebar's list is **Threads** (not Tasks), with no count beside group headings. The list starts 8px under the page links. Group headings (Pinned, Threads; running threads sit in Threads by recency with their spinner, no In progress group) keep their normal case (not uppercase): 12.5px, semibold, `text-fg-muted` (not full color), so they read as headings and not as rows. It loads 20 at a time: scrolling to the end adds 20 more, with a 16px spinner (`fg-subtle`) centered under the last row meanwhile; if that fails, "Couldn't load more" and a small **Refresh** button take its place on the same line and the threads stay. **Archived** shows after the last thread, once all are loaded. While the list scrolls, each group's heading (with Threads' filter, search and + buttons) **stays at the top** (sticky, `bg-sidebar`) and only the rows move under it; rows fade out for 24px just under the heading (about half a row, so a row going under it never looks sliced) (a `bg-sidebar` to transparent gradient), as they do at the list's bottom edge, but only once the list is scrolled (nothing above, no fade). Pinned and in-progress threads always show.
- **While threads load**, the **Threads** heading with its filter, search and + buttons shows at once, and only the rows below it wait: seven placeholder rows shaped like thread rows (a 10px title bar of varied width with a small age bar at the right, then a thinner, shorter bar for the line under it), `bg-wash-strong` / `bg-wash`, pulsing together.
- **No threads yet:** under the Threads heading, centered: a chat icon in `fg-subtle` (no tile behind it), then "No threads yet" (13px medium, `fg-muted`) and "Start one with New task" (12.5px, `fg-faint`).
- **Threads that couldn't load:** same place and look, with the Threads heading and its buttons kept: the error icon, "Couldn't load threads", the server's message (or "Couldn't reach the server. Check your connection.") and a small **Refresh** button (reload icon, a spinner while it loads). It also retries by itself every 10 seconds, the note staying put meanwhile. Only when there's nothing to show: a refresh that fails keeps the threads already listed.
- **By environment:** the same **Threads** and **Pinned** headings (and buttons, empty note and error), with threads under a row for their environment. Only environments with threads have a row, **the one used last first**; threads without one go under their repo (GitHub mark), after the environments, the same way. It loads 200 threads at a time.
- **Environment rows** read as headings, not as threads: 32px, a 16px layers icon, the name (13.5px medium, full color; its threads are regular), then a 12px chevron right after it, always there, turned down when open; 10px of room above each but the first. A click opens or shuts it, remembered in this browser; until then it's open. Open, it shows its 5 newest threads plus any running, then **Show more** (10 more each time), lined up with the titles (12.5px `fg-subtle`, full color on hover, never a background, a 12px down chevron after it). Shut, it shows only the thread you're on, and a spinner after the name while a hidden one runs.
- **A thread under its environment is one line** (32px), only the title and the age (or options on hover): the title lines up with the environment's name (its spinner, while running, sits under the environment's icon). No logos: the hover card has them. Pinned and archived rows stay two lines. While loading, seven 32px placeholder rows: environments (an icon square and a bar, `bg-wash-strong`) with threads indented under them (a `bg-wash` bar).
- **Filter by environment** (`components/layout/ThreadFilter.tsx`, both ways of listing): a filter icon button in the Threads heading, before search, from two environments up. Its menu ("Show threads from") lists the environments by name with a check on the picked ones, several at a time, staying open; a search field past 8, where Enter picks the first match; **Clear filter** at the end. While it's on, the button is on `bg-wash-strong` in full color, and a 32px `bg-wash` row under the heading (6px corners) has the layers icon, the names (12.5px medium, truncated) and a 24px clear button. It narrows Pinned, Threads and Archived, and is kept in the browser. Starting a task elsewhere adds its environment. Nothing in it: "No threads here", "Clear the filter to see the others".
- **Resizing the main sidebar** (and settings', the same column): drag its right edge (a 1px line shows on hover, drag and focus), use the arrow keys on it (24px a press), or double-click to go back to 256px. From 220px to 480px, never over 40% of the window; kept in the browser. It follows at once, with no animation; only opening and closing slides. Phones' drawer keeps its own width.
- The main sidebar's **New task** row shows its shortcut on the right as plain faint text ("⌘⇧O", 12px `fg-faint`), no keycaps.
- At the top of the main sidebar's pages (above New task, 10px below it) is a **Search** field that opens the command palette (⌘K): 32px, 6px corners, `bg-wash` with a hairline (like the settings sidebar's search), a search icon, "Search" in `fg-subtle`, and "⌘K" on the right as plain faint text (no keycaps); `bg-wash-strong` on hover. It's a button, not an input.
- **Thread search** is the command palette scoped to threads: a 24px ghost search icon button at the right of the **Threads** heading (and ⌘⇧K) opens it with a **Threads** chip before the field (× or Backspace in the empty field widens it to everything), followed by a + button that goes to the new task page (⌘⇧O in its tooltip).
- A row's look must not change its size. The active task is marked by `bg-wash-strong` and `text-foreground` only, **never a heavier weight**: bold text is wider and shifts.
- The settings sidebar header is a 28px back button (the arrow only, **background on hover only**: `hover:bg-wash-strong`), then "Settings" as a plain title, then the collapse button.

**Selection**
- Chosen tiles (mode, theme) get a **1.5px ring in the brand color**: `shadow-[0_0_0_1.5px_var(--brand)]`. Unchosen tiles have a hairline that strengthens on hover. The label under a chosen tile goes from `text-fg-subtle` to `text-foreground`.
- Color swatches are 24px circles: a 2px `ring-foreground` with a 2px offset when chosen, then a rainbow swatch that opens the color picker for any color. One component, `components/settings/SwatchPicker.tsx`, is used for both the dot color and the brand color.

**Color you can change** (Appearance, kept in the browser, put on before first paint)
- **Mode:** System, Light or Dark (next-themes). It is shown as small window previews; System is split half light, half dark.
- **Theme** (`web/src/lib/colorTheme.ts`): each theme is five colors per mode (background, sidebar, surface, foreground, accent). Every other token (borders, `fg-*`, washes, focus, `info`) is **mixed from those five** with `color-mix`, so a theme restyles the whole app. Adding a theme means adding the five colors per mode, nothing else. Themes without a light palette are marked `darkOnly`.
- **Brand color:** `--brand`, default raspberry `#E14B7D`. It is used for your own chat messages (`bg-brand/10` with a 30% brand edge), selection rings, and solid brand buttons. Text on a solid brand fill uses `text-on-brand` (`--on-brand`): white by default, near-black when someone picks a light brand color. It applies over any theme. Use `var(--brand)` for "yours / chosen", and `--accent` / `--info` for links and focus.
- **New task background:** dots (in a chosen color; the default), Christmas (only for those who pick it: it was everyone's for the 2026 season, and whoever still had it saved from then is back on the dots), a picture of your own (stored in R2; shown `object-cover`, behind everything, not clickable), or plain.
- **Christmas** (`SnowField.tsx`, `santa.ts`) is pixel art like the dots, on the clear page and behind its content: snow falls (blown aside by the cursor) and settles on the task box's top edge up to 17px deep, following its corners. A snow-capped brick chimney stands at the box's right end, and Santa's sleigh (two pairs of reindeer, one with a red nose; on a phone only that one) flies in from the left, levels out and glides to a stop a little way from it. **He can be picked up** (grab cursor) and dropped down the chimney, which a bouncing gold arrow points at from the moment he touches down: confetti bursts out, he slowly climbs back up, waves, hops to the sleigh and flies off to come round again. Dropped elsewhere he hops back; a click only sends him round. It's in front of the page only while he's out of the sleigh, and never takes a click meant for a control. The row above the box sits 18px off it, for the snow. Snow is white in dark mode and a cool gray-blue in light. With reduced motion it's a still picture: snowed on, Santa parked. **Each time he's dropped down it, a gift** (`ChristmasGift.tsx`, pixel art, 130px) rises from the window's bottom to its middle, over the page blurred and a little darkened (20% black, 35% in dark mode), and bobs there over "Click to open"; opened, its lid flies off with confetti and a small card (340px, tray around white) comes out: Furlo's icon, "Get 75% off Furlo", one line on what it is, the coupon code in a dashed mono field with a copy button, and **Get Furlo**. The ✕, Escape or a click elsewhere puts it away. Santa waits in the chimney until then (the snow keeps falling), so his climb out and flight off are seen in full.

**Beta**
- While the app is in beta, a small **Beta** pill (`components/shared/BetaTag.tsx`: `bg-wash-strong`, 11px, muted, like Last used) sits right after the Lunal name wherever it's shown: the sidebar and the sign-in page. Not in the phone app: the App Store doesn't take betas.

**Logo**
- On sign-in and onboarding the logo is the statue **cut out, with an outline all the way round** like a sticker (`components/shared/LunalLogo.tsx`): black in light mode, white in dark, never on a white tile of its own. 44px on sign-in, 36px on onboarding's GitHub step. **The sidebar keeps the logo on its white tile**, 24px with small rounded corners (`logo-48.webp`, `logo-72.webp`), centered on the name.

**Sign-in**
- The sign-in page tags the method this browser used last time (Apple, Google, GitHub or email) with a small **Last used** pill: `bg-wash-strong`, 11px, muted, perched on the button's top-right corner like a badge (opaque: the wash over `bg-surface`), or beside the Email label. Only on Sign in, not Sign up. A method counts once its sign-in succeeds (kept in the browser).

**Onboarding** (`components/onboarding/OnboardingScreen.tsx`)
- Onboarding lives at `/onboarding`, a page of the app: behind it is the new task page as it is (its background, dots or picture, and the task box), inert. On top, it looks and behaves like the app's dialogs: the light scrim (`--scrim`, no blur) over the **whole page** (sidebar included), the card centered in the window, fading and rising in (`opacity 0, y 8, scale .97`, 260ms), under any dialog a step opens. No own header or Sign out (the sidebar has those). A ghost × (Close) sits alone at the card's top right (12px in); nothing else on that line. The ×, Escape (unless a step's dialog is open) or a press anywhere outside the card closes onboarding to the new task page, and the app stops sending that account there (in that browser); the sidebar's Finish onboarding card reopens it where it was left. Until then new accounts are sent there before anything else (every signed-in page except GitHub's callback).
- Built like the task box: a dark tray (`bg-tray`, 16px corners, 4px padding, `shadow-popover`, 560px) around a white card (`bg-surface`, 16px corners, `shadow-card`), and **everything is on the card**, nothing on the tray: no progress bar or count (the sidebar card shows progress); padded 20px, the step's title (16px/22px semibold, like a dialog title), a 13px muted line and its content; then a footer with no hairline (`px-5 pb-5`): Back (secondary, small, no icon) on the left, step dots centered in the card (pinned to the middle, whatever the buttons' widths; six 6px dots, 6px apart; the current one a 16px `bg-foreground` pill, done ones `bg-fg-subtle`, the rest `bg-wash-strong`), Continue (primary, small) on the right, enabled once the step is done. Every step has the same height (300px for the step area; less on short screens), so the card never changes size; a longer step scrolls inside it. Steps swap with the blur-in (`opacity 0, y 6, blur 3px`).
- Everything on a step's card (tiles, choices, rows, lists) has a hairline and no shadow, and only its background changes on hover.
- Steps: **Where did you hear about Lunal?** (a two-column grid of choices, 40px, each with its 16px mark before the label (brand colors: YouTube red, Reddit and Hacker News orange, Google's four colors; X in the text color; AI assistant (a robot), friend and Other as muted line icons), 9px corners, `bg-surface-hover` on hover, the chosen one on `bg-wash-strong` with its usual hairline (no brand ring) with a check; Other is just a choice, no text field), **What will your agents work on?** (`GithubConnect.tsx`, onboarding only; the sidebar's list calls it Connect GitHub): a choice of two tiles side by side, built like the community step's (12px corners, padded 16px, a hairline and no shadow, `bg-surface-hover` on hover, a 40px mark on `bg-wash`, a 13.5px medium name over a two-line 12.5px muted text), each ending in a full-width 32px secondary button that says what it does (neither is primary: they're equal choices); the whole tile is clickable. **Your GitHub repos** has **Connect GitHub** (once signed in it goes straight on to GitHub's repo picker if no account has the app yet; GitHub's Setup URL brings you back). It reads **Choose repos**, with "Signed in as @login", if you came back without picking any, and **Reconnect GitHub** when access expired. **An empty project** has **Start without GitHub**, which makes the empty project's environment and moves on to the agent; coming back, it has a 20px soft-green check in its corner and reads **Continue without GitHub**. The step after the sandbox (where tasks start), and its dot, are gone while GitHub isn't connected and an empty project is chosen, and on a server without the GitHub App. On a phone the tiles stack, each with its mark beside its text. Once connected the title is **GitHub is connected**: the Lunal and GitHub marks in 56px tiles joined by a green hairline fading out at both ends, with a 20px soft-green badge (thin green ring, green check) on a disc of the card's color; then one row with the account's picture (36px), @login over "All repos" or "Picked repos" ("from …" when they aren't just that account's) and a secondary **Change repos** (to the installation's repo settings on GitHub, or GitHub's account picker if there are several), then a ghost ⋯ with a red **Disconnect**, which asks first (the same question as in Settings) and goes back to the two tiles; under it one faint line with a lock: access can be changed on GitHub any time; **Add a coding agent**, **Choose a sandbox provider** (both `ConnectorSelect.tsx`: three popular ones as tiles in a row (agents: Claude Code, Codex, OpenCode; sandboxes: Modal, Vercel, Sprites), left-aligned like the other tiles: a 40px logo on `bg-wash`, the name (13.5px medium) and a 12.5px muted line on what it takes or is, like "Claude plan or API key" (on a phone centered, without the line), with a 20px soft-green check in the corner once connected; under them a 44px dropdown for the rest, a stack of four small round logos then "13 more agents", listing each with its logo (Connected as a hint), scrolling past 320px. Picking any opens its connect form in the dialog over the page), and **Where should tasks start?** (`StartFrom.tsx`; the sidebar's list calls it Pick where tasks start): nothing has to be set up. The same two tiles as the GitHub step (`Choice.tsx`): **One of your repos** with **Pick a repo** and a chevron, opening a 320px menu of your repos (last pushed first, a search field past six, "read-only" as a hint; its last row, after a line, is **Several repos, scripts or variables…**, the environment form, which comes back here), and **An empty project** with **Start empty** and a 24px muted **Default** pill in its corner. Picking either makes the environment and moves on. Continue is always on: with nothing picked it starts in an empty project. Once there are environments: a card with a row each (a 32px layers or folder tile on `bg-wash`, name and repos, a soft-green check, then a ghost ⋯ with a red **Delete**, which asks first; it scrolls after two and a bit; deleting the last one brings the two tiles back), then two 44px rows side by side, **Add a repo** (the same menu) and **Empty project** (gone once there's one), and **Join the community** (`Community.tsx`: two left-aligned tiles side by side, **Star on GitHub** and **Join the Discord**, 12px corners, padded 16px, a hairline and no shadow (`shadow-hairline`), `bg-surface-hover` on hover: a 40px mark on `bg-wash`, and across from it a 24px `bg-wash` pill with the live number of stars or members (it fades in, and stays away if it can't be read); under them the name (13.5px medium) and a 12.5px muted line. The star in the pill is an outline that tilts and turns gold on hover, and stays gold once opened, when the name says "Thanks for the support!". Below, one 44px row like the agents' "more" row, also without a shadow: **Follow Lunal** in muted text, and X, LinkedIn, Instagram and Facebook as ghost icon buttons at its right, in their brand colors (X in the text color). All open in a new tab). It never blocks: Continue is always on. Its button is **Start using Lunal**.
- It reopens on the first step not done yet. Accounts from before onboarding existed skip it. It's the only setup flow: an account that finished it but is missing something since (no agent, sandbox or GitHub) is sent to `/onboarding`, the same screen, and finishing goes to a new task. The old `/setup` page is gone (its links go to `/onboarding`).

**Scrolling**
- Every page that scrolls fades to the background at its top and bottom edge while there's more that way (48px, in `AppShell`); a page that doesn't scroll shows no fade.

**git in a sandbox**
- `git push` / `git pull` to GitHub work from a task's terminal and by its agent with no login: a credential helper (`~/.lunal/bin/git-credential-lunal`, set for github.com only) asks core with the sandbox's own token, and core answers with a short-lived token for that repo, only for repos cloned in that sandbox (push where the user can, else read). Nothing is stored in the sandbox. Not covered: SSH remotes, and the `gh` CLI.

**Confirming**
- Never the browser's own `confirm` box. Ask with `confirm()` from `components/ui/ConfirmDialog.tsx`: the app's small dialog (title, a muted line, then Cancel as ghost and the action as a red destructive button named for what it does: Remove, Delete, Discard, Force push; `danger: false` makes it primary for something safe, like Replace). Escape or a click outside cancels; the action button has focus.

**Loading and waiting**
- Full-screen loading (`AppLoader`) is the **coin** (front `web/public/coin.webp`, back `coin-back.webp` with LUNAL, 128px) turning on its vertical axis (`animate-coin-spin`, 2.4s, still with reduced motion). It's built in 3D: a rim of darkened slices gives it thickness. No tilt, sheen or shadow. No spinner, no text under it.
- The new task page is **always the task box**: no Almost ready or Set up an environment cards. While onboarding isn't finished, or something it sets up (GitHub, an agent, a sandbox) is missing, typing works as usual; sending (Enter or the send button) keeps the prompt as the draft and opens onboarding over the page.
- Without any environment the new task page's picker reads **Empty project**, and sending makes it. A menu with a long list keeps inside the window: the list gets shorter, the rows under it stay in view.
- The new task page's environment picker ends, after a line, with **Empty project** (folder icon; only while there's none yet: picking it makes its environment and selects it), **New environment** (plus icon) and **Manage environments** (settings icon, opens the environments list).
- **`/model`** opens the **Model and effort** panel over the task box (no header, its title for screen readers only), from its left edge: the models on the left (a search field on top when there are many), the effort levels in a 160px column on the right past a hairline running top to bottom (stacked under them below 380px), each with a small muted heading (**Model**, **Effort**); at most 400px wide. Picking a model moves focus to the effort levels; it stays open until Esc or a click outside. For an agent without effort levels it's only the models (280px), and picking one closes it. **`/effort`** opens only the effort levels (280px), the model's default marked "(Default)", and closes on a pick. The current choice has a check and the panel opens focused on it; keyboard focus shows as the row's wash, like hover, with no focus ring.
- **More `/` pickers**, same look as `/effort` (280px, over the task box from its left edge, a small muted heading, the current one checked, a search field past 8 choices, closing on a pick): **`/agent`** (connected harnesses only; connecting another is in the chip's menu; in a task only while the chip could change it, and only with more than one to pick), **`/sandbox`** (new task page only: the same Connected / Connect a provider list as the chip, picking an unconnected one opens its connect dialog) and **`/access`** (Full access, Ask first, Plan only, each with its hint). Lunal's commands replace an agent's of the same name.
- The new task page's footer chips lead with a logo: the sandbox chip with the provider's mark, the agent chip with the agent's (14px, as in their menus).
- **File and folder icons show at once**: browsers keep them for good (their URLs carry the icon theme's version), the name → icon map loads when a task opens, and a shut folder's open icon is fetched before you open it, so nothing blinks.
- The `/` command list has no title row and no icons: each row is just the command, its argument hint and a muted description. The `@` file list keeps its Files title, count and file icons.
- The new task page has a **Usage** button top-right: just the gauge icon (16px, muted, no background, border or padding; a warning/danger dot when any limit is past 80/95% or blocked). Hovering or focusing it opens (growing out of the icon's corner: from 95% and 6px off to full size in 200ms) a see-through card (tray at 60%, inner surface at 50%, a strong backdrop blur): per connected agent key its logo, name and plan, a thin bar per limit window (label, bar, percent; the reset time on hover), credits and when it was read, then **Manage agents ›** (Lucide chevron, at 40% opacity until hovered). The keys scroll past 384px (or 40% of the screen, if less), with Manage agents fixed under them. Clicking it opens `/agents`. Hidden with no agent keys. A task's chat has it bottom right, beside the composer, as just the gauge icon (16px, muted, no background, border or padding; only when the chat is at least 900px wide, so it never covers the composer), its card opening upward.
- **Starting a task opens it at once.** Send goes straight to the task's page (its id is made in the browser) with the prompt and a "Starting" reply, and the task tops the sidebar; the server's copy replaces them when it lands. If the server refuses, you're back on the new task page with the prompt as it was (attached files aren't kept) and a toast, or the plan dialog when there's no license, or — when the sandbox key's account can't run Lunal's sandboxes (a Daytona organization on Tier 1 or 2, whose internet is limited; checked before any VM is made) — a small dialog titled "Daytona can't run this task" with the reason, **Close** (ghost) and **Open Daytona** (primary, the provider's site).
- **New version card.** In production the app checks `/version.json` (written by each build) every 5 minutes and when the tab comes back; when a different build is live, a card joins the toasts bottom-right: an info-colored ! circle on top, "A new version is out" / "Refresh to get v0.1.0-beta.3.", a close × in the top-right corner, and a small **Refresh** button (text only, foreground fill) on the right of the text. It stays until refreshed or closed; closing it skips that version only.
- The task sidebar's header has a **refresh** icon button at the right (before the close button on narrow screens): it reloads what the open tab shows (Files: the tree; Changes: git status and the tree; Search: the results; Terminal: reconnects, the shells keep running). It spins while that tab is reloading.
- **Sidebar panels with nothing to show, or an error** (Files, Changes, Search, Terminal) use one look, `PanelNote`: a 22px icon in `fg-subtle`, a 13px medium title in `fg-muted`, and a 12.5px `fg-faint` line, centered 48px from the top, like "No threads yet". Errors use the error icon with the server's message as the line. Files: "No files yet" (folder); Changes: "No repo yet" (branch); Search: "Search the repo" before a query, "No results" (file search); Terminal: "No sandbox yet".
- **The editor with no file open:** a 56px code icon (`fg-faint`, 70%, 1px stroke: big empty-state icons are drawn thinner than the usual 1.5), "No file open" (15px medium, `fg-muted`), "Pick a file in the sidebar, or use a shortcut" (13px), then a 256px list of 32px rows, the action on the left and its keys in a `kbd` on the right; rows that do something get `bg-wash` on hover (6px corners).
- The browser's **address field** has no blue focus ring: focused, it turns `bg-wash-strong` with a `--border-strong` hairline.
- The browser toolbar's **Open in a new tab** button is always there, disabled (like back, forward and devtools) until a page is open.
- **The browser with no page open** looks the same: a 56px globe icon (`fg-faint`, 70%, 1px stroke), "No page open" (15px medium, `fg-muted`), then one 13px line: "Start a dev server in the Terminal, then open its address above".
- The desktop toolbar shows its status as **just an 8px dot** (green connected, pulsing amber starting, red disconnected, faint off); the state is in its tooltip, not written out.
- At the right of the desktop toolbar, a **power button** (a toolbar icon button) starts and stops the desktop; its icon is red while the desktop is on (clicking stops it, after a red "Stop the desktop?" confirm). It replaces the Stop button and is disabled before the sandbox exists or while starting/stopping.
- **A Windows or macOS sandbox's desktop** is the machine's own screen, not Lunal's Linux one. Windows' comes in Lunal's own viewer: just the picture, as big as fits on black, with your own cursor (which takes the shape Windows gives it), the paste button and full screen; on a Mac keyboard, Command is Ctrl there. macOS' comes in its provider's viewer (framed, filling the view), without a paste button, as that viewer has its own tools. Windows' does too until Lunal's is ready (it downloads what it needs when the sandbox first starts): beside the status dot it says "Getting a faster screen ready…" (12px, `text-fg-subtle`), and Lunal's viewer then takes over by itself. It also does in a browser that can't play it, and if it doesn't connect or keeps dropping, straight from the sandbox and then through Lunal: by itself, after "Connecting…". On every desktop the status dot's tooltip says how it's connected (straight from the sandbox, through Lunal, in the provider’s viewer). The screen is always on, so the power button reads "Disconnect" and asks nothing, and the off line is "Your Windows sandbox’s screen" / "Your Mac sandbox’s screen". The phone app says to open it in Lunal on the web. A Windows one starts with a plain dark background and no visual effects, which keeps the stream quick; the user can change that.
- **The desktop is sent as video** (H.264) where the sandbox and the browser can, else as images. Nothing in the view says which. Its frame is an even number of pixels each way, so up to 1px of the view's right and bottom edge can stay empty.
- **The desktop's stream comes the quicker way**: straight from the sandbox, where its provider has a URL for it, or through Lunal. Both are timed when a sandbox's desktop opens, and the browser remembers which won for that provider. Someone already on the desktop is never moved to the other way for speed; only if theirs doesn't connect or drops does the view go back to "Connecting…" and carry on the other way by itself, with nothing to click. The status dot's tooltip says which it is.
- The desktop's **paste** button opens a dialog (title, description, a monospace textarea, Cancel / Send, ⌘Enter sends), not a bar under the toolbar.
- **The desktop while off** uses the same empty screen: a 56px desktop icon (thin, faint), "Desktop is off" (or "Desktop disconnected" with the reason), a 13px line, then a 44px icon-only primary button (10px corners, 20px icon) 8px lower: a power icon to start (a reload icon to reconnect), its name in the tooltip. Opening this screen already starts and connects the desktop behind it (unless **Get ready ahead** is off), at the size of the view, and shows nothing of it: the power button just answers at once. It's let go of after 2 minutes, or when the view is left.
- **Pictures in a reply.** An image the agent links by its path in the sandbox (`![chart](out/chart.png)`, or the repo's full path) is read through the task's files and shown in the reply: at most 384px tall, 10px corners, `shadow-control`, a pulsing `bg-wash-strong` box while it loads; a click opens it in the editor. One it can't read (missing, or outside the repo) shows as a small `bg-wash` chip with an image icon and its name instead of a broken image.
- **Back to the latest.** Scrolled more than 300px up in a chat, a round 32px button with a down arrow (`bg-surface`, border, card shadow) fades in centered just above the message box; it smooth-scrolls to the bottom and the chat follows new output again.
- **Sent pictures show as pictures**, above the message bubble (right-aligned): 160px tall thumbnails, up to 256px wide, rounded 12px with a hairline ring, no name or size; a click opens it full size in a new tab. A pulsing `bg-wash` box holds the space while it loads. Other files keep the name + size chip.
- **Clicking a sent picture zooms it in** over the page (`ImageViewer`): a black/80 blurred scrim, the picture scaling up from 92% to fit the screen, a round × top right. ×, Esc or a click outside closes it; it never opens a new tab.
- **Under your messages, on hover** (right-aligned, like the agent's row; only when the bubble itself, its pictures or that row are hovered, not the empty width beside it): the time sent ("2:14 PM" today, "Dec 16, 2:14 PM" before; the full date on hover, faint), and **Copy**. No editing: the agent and the sandbox can't go back to an earlier message. Hidden until the message is hovered or focused.
- **No loader on the new task page.** The task box shows at once (you can type straight away) and its menus fill in as the data arrives. There are no setup cards in its place.
- A reply's phase line says what's really happening: a chat's first message shows "Starting" / "Starting sandbox" / "Starting Claude Code"; a follow-up (the agent's already running in that chat) just says **Thinking** from the moment you press Send (never a "Starting" first), and "Connecting to the sandbox" only shows when it isn't connected.
- **Leaving a chat doesn't stop its reply.** Switching chat, task or browser tab keeps the reply streaming for 5 minutes; coming back shows it as it is now, never a loader again. A reply that finishes while you're away shows finished on return (written into the page's data when it ends), then the saved copy replaces it.
- **A reply has one loader** from Send to its first output: the time (counted from when you sent it, never restarting at 0s), the phase in shimmer, and two pulsing lines (`Skeleton` 75% / 50%). The same before the agent starts and after (then the phase is "Thinking"), so the switch doesn't show.
- **Streamed text is revealed smoothly**, as if typed: replies and thoughts grow at a steady pace (at least 60 characters a second, faster when behind, a lump caught up in about 0.2 s) instead of jumping by whatever the model sends. Text already there on load, text that came while the tab was hidden, or anything more than 600 characters behind shows at once; reduced motion shows it all straight away. Coming back to the tab shows the run as it is right away: the task refetches, the waiting updates fold in one go, and a connection that went quiet (no heartbeat for 20 s) is replaced immediately.
- An agent at work shows **three bouncing dots** (`components/ui/BouncingDots.tsx`), not a spinner.
- Loading placeholders are `Skeleton` (`components/ui/Skeleton.tsx`): lines in a clear gray, 14% of the text color (`color-mix`), pulsing. Never a dark block: the washes read as near black on dark surfaces.

**Settings pages**
- **Empty projects:** an environment without repos starts each task in an empty folder with git, on no GitHub repo, so it needs no GitHub account. On the new task page its chip has a folder icon, there's no branch chip, the box says "Describe what you want to build…", and GitHub isn't asked for. Where an environment's repos show, it says **No repo** with a folder ("no repo" as the picker's hint); a task's header says **Empty project** where the repo would be. In Source Control, Pull and Publish are hidden and the menus' push, pull, sync and fetch are off until the project has a remote.
- A page header's action ("New environment", a small primary button) sits on the right, level with the bottom of the title and description, like a section's actions. Each environment row shows its name, its repos, and on the right, faint, what else it has ("Scripts · 12 variables").
- **A sandbox provider's Region** is a select in its key form, the provider's default first, with a hint that the nearest keeps the desktop and terminal quick (and what it costs, where that differs). "Get your API key" stays whichever is picked.
- **Search over a list** (`components/ui/SearchField.tsx`): Environments, Agents, Sandboxes → Providers and GitHub's Repositories have a 36px search field 8px above their card, with the search icon, "Search agents" and so on, and the number of matches on the right. Escape clears it. Environments match by name, repo or branch; agents and providers by name or a key's label. With no matches, one centered muted line takes the card's place ("No agents match.").
- The settings sidebar lists: General, Appearance, Environments, then Connections (Agents, Sandboxes, Integrations). Icons: Environments are layers (a stack of setup), Sandboxes a cube (the container), Agents a bot; Environments use layers everywhere (pickers, list rows, page headers). Environments, Agents and Sandboxes are also in the main sidebar, under New task (`/environments`, `/agents`, `/sandboxes`). Both use the same pages, and links stay on whichever side you came from (`useEnvironmentsBase`).
- Lists of things you open (environments, integrations) are one plain card (`cardClass`) with rows: an icon tile on `bg-wash`, a name and a line, the state, and a chevron.

**Form pages (an environment)**
- Built like the GitHub page: a "‹ Environments" back link, a header with an icon tile on `bg-wash`, then `SettingsSection`s, each with one `rowsClass` card. No trays or panels.
- Saved keys can be seen: a key's ⋯ menu has **Show key**, a dialog with each saved field under its label, in a monospace box on `bg-wash` with a copy button.
- Lists you add to (repos, variables) are compact rows (32px fields) on one card with no lines between them. Their actions sit by the section title (**Add …**, and **Raw Editor** for variables: secondary, small); a toolbar between title and card holds only view controls (Show, search, show-all); the rest is in a ⋯ menu per row. Every field on a form page is the small 32px size.
- No Saved machine section: an environment's set-up machine is saved and kept up to date in the background, with nothing to press. While one is made, its sandbox is in Settings → Sandboxes as "Saving an environment's setup" where a task's title would be, muted. Delete sits bottom left, below the last card (red text on a soft red fill, a little stronger on hover, like every `danger-ghost` button). A new environment's **Create environment** is bottom right.
- **Unsaved changes** (`SaveBar`; an environment's page, Settings → General, and Sandboxes): there's no Save button until something differs from what's saved. Then a bar floats in at the page's bottom, centered over the content (384px, the full width on a phone; 14px corners, 6px in around the buttons, `bg-surface`, a `--border-strong` edge, popover shadow): "Unsaved changes", then a ghost **Discard** and a `--brand` **Save changes** (both 32px). It goes once saved, discarded or put back, and the browser asks before closing the tab while it's there. Use it for any page whose settings are saved. What applies the moment you pick it has none (Appearance, Keyboard), nor do dialogs (their own button) or the file editor (Revert and Save in its header, so no code is covered).
- An environment's **Repositories**: each row is the repo (a small field select, GitHub mark) and beside it a 176px **branch** select (mono, branch icon) listing the repo's real branches from GitHub, its default first and marked "default"; then × (red text on a soft red on hover). A repo is optional: with none picked (no rows, or only blank ones) it's an empty project, which can be created and saved like any other: the card ends with one muted line with a folder ("No repo: each task starts in its own empty project. No GitHub needed.") and the Branches section is hidden. A row left blank counts as none. The default branch is stored as "use the default", so it follows the repo.
- **New repository…** (plus icon), after a line at the foot of an environment's repo picker, makes one on GitHub without leaving the form: a small dialog (`components/settings/NewRepoDialog.tsx`) with **Owner** (your account and organizations the app is on), **Name** (focused; a space becomes a dash) and **Who can see it** (Private, the default, or Public). It starts with a README, so it has a branch to start from, and is picked in that row once made. What GitHub refuses ("maya/app already exists.") shows under the name. An owner that hasn't approved the app's permission for it is marked "needs approval"; picking it leaves one line saying so and **Approve on GitHub** (a new tab), and the form comes back with the window's focus. Without that permission on the server's GitHub App, the row isn't there. On mobile the same form is a sheet of its own (`app/new-repo.tsx`).
- An environment's **Scripts**: setup, then update, each marked "(optional)" in faint text. They run when a task's sandbox starts, after the repos and their .env files: the environment's first (in the repo, or the folder holding several), then for each repo its own at `./` and in its folders (A to Z), each inside that folder; bash with the variables set and `CI=1`, no input. The task shows "Running furlo/core's setup script" meanwhile. A failure stops the task with the exit code and the end of the output; a script still going after 20 min (setup) or 5 (update) is stopped with a note that servers don't belong there. A marker in the sandbox, named for the scripts, skips them next time until one changes (a changed variable doesn't run them again). A **For** select (a small field, 256px) picks whose scripts the two boxes edit, in plain words for anyone: **Whole environment** ("all repos"), then each repo ("whole repo") and its folders as `furlo › core` ("folder"), with "· has scripts" where they have some; **Add folder…** at its foot opens a small dialog (the repository, then the **Path** from its root, "apps/web"; empty for the whole repo). No `./` or path syntax in the UI. With one repo, its name stands for the environment's own. Empty boxes show an example (with several repos, a `cd` into each).
- A third box, **Start script** (2 rows, example `pnpm dev`), for dev servers: it may keep running. It runs in a terminal tab of its own each time the task's sandbox starts (new, restored or woken without its processes), after setup and update, and waits for dependencies still installing. Closing its tab leaves it closed until the sandbox starts again.
- **Agent starts**, the last row of the Scripts card, there only when some setup or update script is set: a small segmented control, **After setup** (the default) or **Right away**. Right away, the task's phases skip the scripts and the agent reads the code while they run; it's told how to wait for them, and hears if they fail. The row's line says what the choice does.
- When a sandbox is saved and replaced, its terminals come back in the new one with the same tabs: the old output above a dim "Your sandbox was saved and started again" line, in the same folder. The command that was running is run again if it's a server or watcher (dev, serve, start, preview, watch…), and otherwise typed at the prompt for you to press Enter (never auto-run when it could deploy, push, migrate or delete). The terminal panel also opens tabs for shells the sandbox has that it doesn't (start scripts, ones opened on another device).
- A terminal that isn't connected shows only a spinner in its middle: no bar, no text, no Reconnect button. It reconnects by itself (at once, then backing off to 10s), and right away when its tab is opened; a shell that exited is replaced by a new one.
- A sandbox Lunal saved and removed while idle (Modal, Beam, Northflank) comes back when the task is used, not only on a message: opening the file tree, git, a file, search, the desktop or a preview brings it back, showing their usual loading state meanwhile (core answers "waking" and they ask again every 3s). The terminal brings it back only if you clicked or typed on the page in the last 2 minutes, so a terminal left open doesn't keep waking it. Just opening a task or reading its chat never wakes anything.
- **Environment variables, built for hundreds:** one list of every variable, like Vercel. A toolbar: a **Show** select (a small 32px field, 208px: All variables, Shared, then every file `furlo/.env`, `furlo/core/.env`… with counts, mono for files; **New env file…** at its foot), a search by name and a show-all eye; **Raw Editor** and **Add variable** sit by the section title. Under it one card. Showing all, rows are grouped by place under 32px headings (globe for Shared with "· every repo", a file icon and the mono path for a file, its count, a **+** on the right to add there), with a hairline between groups; filtered, it's one plain group. Rows: NAME, the masked value, an eye, and a ⋯ menu (**Move to** each other place, then **Remove**). Empty: a 40px tile with `{}` (or a search glass) on `bg-wash`, "No variables yet" / "No matches" and a muted line. Shared variables are set on the whole sandbox; a file's are written at that path in its repo (owner-only, kept out of git). A file goes away with its last variable. A change reaches running sandboxes with the task's next message: only the files that changed, and in them only the variables that changed. Changed shared ones go to the agent and new terminals; a removed one is empty there. Dev servers already running need a restart. **New env file** is a small dialog: the repository (a field-style select) and the path in it (`core/.env`), with Create.
- The **Raw Editor** edits what the Show chip shows: one place's `NAME=value` lines, or, for All, shared ones at the top and each file under a `# owner/name/core/.env` heading. A monospace area, a count under it, **Add from file** bottom left, **Update variables**. Comments, `export`, quotes and multi-line quoted values are read like dotenv.

**Tabs inside a settings page**
- A page with two kinds of thing gets a segmented toggle under its header (track style, `role="tablist"`), with the chosen tab kept in the URL (`?tab=…`). Content starts 24px below the toggle. For example, Sandboxes has Providers (the connectors) and Settings (your sandboxes, then when idle).
- **Your sandboxes** (Sandboxes → Settings): one row each, running first, then paused. The provider's mark tile, the task's title (a link to it; "No task" in muted), then a line: a state dot, "Running · Modal · used 3h ago" (the key's label too when its provider has several) and the provider's id, faint mono, hidden on a phone. A normal (secondary) **Terminate** with the trash icon on the right, red on hover, with a confirm. The header counts them ("5 running, 5 paused") and has a refresh button. While the page is open the list asks the providers every 30 seconds, and on coming back to it: one deleted or paused in a provider's own dashboard changes here too.
- Sandboxes › Settings › **Faster starts**, below When idle: one row, **Get ready ahead** (an On / Off segmented control, saved with the page's bar like the rest), for what Lunal does on the user's provider account before a task asks: a new task's sandbox started while it's typed, a task's own woken (and its agent started) while a follow-up is typed, its desktop got ready while the desktop page is open, and environments' set-up machines saved. Its section says it's their account. The new task page and a task's page show nothing of it: the reply just starts sooner. In Your sandboxes, one waiting is "For your next task" where a task's title would be, muted.
- Sandboxes › Settings › **Delete when unused** says what happens to the work. With R2 set up: files, changes and the agent's conversation are saved first and come back with the next message, and dependencies are installed again. Without it: unpushed changes are lost. A task coming back from a save shows the phase **Restoring your work** where a new one shows Cloning. **Pause when idle** says, with R2 set up, that on providers that can't pause the work is saved and the sandbox shut down instead, and the next message brings it back. No note about which connected providers can't pause.
- Settings → General → **New tasks** sets what tasks start with: Harness, Model, Effort, then **Sandbox** (the provider key) and **Machine size** (only the sizes that key's account can run; 1 CPU / 4 GB unless changed). The new task page starts with these. What you pick in the task box (harness, model, effort, sandbox, size) stays for that browser tab, across pages and reloads; a new tab starts from the settings again.
- The new task page's **Size** menu lists every size, each led by its short name (XS, S, M, L, XL: 11px semibold muted, in a fixed 20px column so the specs line up; also in Settings' Machine size), with no prices (providers' rates went stale and half had none). Sizes above the account's limit are locked with a chip: "Plan max …" where the provider's API tells us the limit (Daytona, Vercel, Unikraft, LangSmith, Instabox), "Not on your plan" for a size the provider lists as not allowed (Instabox's free plan allows only 4 CPU / 8 GB, so that one is picked), and "Over your account limit" once a provider has turned a size down for that key (it and bigger ones lock for 7 days, or until the key changes). Where the provider's template fixes the size, that one machine is first and checked, then the other sizes, disabled, each with a lock chip "<Provider>: needs a template at this size" (the menu is a little wider for it).
- A task row's options menu (sidebar) is Rename, Pin, Archive, a separator, then Delete (danger, disabled while the task runs).
- **Hovering a thread row** for a moment (450ms; not on touch screens, nor while its menu is open or it's being renamed) shows a card 8px to its right, level with it, in the popover look (`bg-surface`, 12px corners, `shadow-popover`, 12px padding, 224–288px): the title (13.5px medium, up to two lines) and a faint 12px line under it ("Updated 39m ago", "Working now" or "Last run failed"); then, below a hairline, only what tells threads apart, one line each with a 14px icon in `fg-subtle`: the environment (layers) or repo (GitHub), the work branch (mono), the sandbox provider (its logo), and each agent (its logo), the first with " · model" only when a model was picked (never "Default"). No folder paths. It replaces the native tooltip.
- **Thread rows are two lines**: the **title** (13.5px; a spinner before it while running) with the age (or options on hover) at the right of that line; right under it (no gap), the **environment** on the left (14px layers icon and name, 12.5px regular `fg-subtle` with no hover change, centered on the same 16px line as the logos, pulled 2px up under the 18px title line; a thread without one shows its repo with the GitHub mark) and, at the far right, the **sandbox provider's logo** (brand colors, else a cube; its name on hover), 10px gap, then the **agent's logo** in color. A thread whose chats use **two or more agents** shows each agent once as overlapping round tiles (18px, `bg-surface`, 12px logo, 6px overlap, a 1.5px sidebar-colored ring, the first on top); hovering names them. Sandbox and agent icons 14px, no names beside them. The tooltip lists the title, environment (or repo), agent · model, and sandbox provider.
- **Unsent draft**: what's typed on the new task page is kept in the browser (with its environment; not attached files) until it's sent, and comes back in the box. It isn't listed in the sidebar.
- **Branch under the chat box:** in the message box's dark tray (`bg-tray`, the composer's `tray` slot), under the box on the left, a quiet chip per repo (branch icon, mono 12.5px, the repo's short name first when there are several) shows the branch the sandbox is on. It opens a menu (searchable past 8): local branches, then ones only on GitHub ("on GitHub"; picking one checks it out as a local branch tracking it), then **New branch…** (from the current one). Switching or creating shows the new branch at once (optimistic) and goes back if git refuses. While the agent works it's plain faint text and can't change. It shows once the repo is cloned. The tray's right end holds the **access** chip (Full access…, moved out of the box's footer) then the **Usage** gauge (icon only, its card opening upward), which used to float beside the composer. The new task page matches: the **environment** chip sits above the box on the page itself (left, no dark tray behind it; a blurred `bg-background/40` backdrop behind just the chip so it reads over the dots or a picture); beside it, the same way, an **OS** chip (Tux, "Linux"; its menu (w-56) rows each have their mark (Tux, Apple, Windows): macOS and Windows are enabled where the chosen sandbox provider runs them (Instabox), and hovering or focusing one shows a detail card beside the menu (240px, `bg-surface`, `shadow-popover`, 12px muted lines under a medium "macOS on Instabox" title: plan, price, one size) — on the side with room, level with the row; elsewhere they're disabled with a faint "Not on <provider>", and where the key's plan doesn't run them (Instabox's free plan, read from its account) they're disabled with "Needs Pro plan", the detail card still showing what Pro gets. ChipSelect options take a `detail` for such a card; switching to a provider without the OS shows Linux again. On Windows the Size menu locks the sizes it doesn't come in ("Not on Windows"); a Mac has one row, "Mac, 24 GB"; the tray under the box has the **branch** the task starts from on the left (mono, its repo's branches with "default" marked; the environment's unless another is picked, sent as the task's branch for its first repo), then access and Usage on the right (no Usage at the page's top right).
- **Where tasks work:** by default the agent works on each repo's **base branch itself** (cloned, no extra branch) and Push goes straight to it. An environment's **Branches** section (after Repositories) has one row, **Work on**, a small segmented control: **Base branch** (default) or **Own branch** (a branch per task off the base, named as below; merge with a PR); its description says what the choice means. Tasks without an environment work on the base branch.
- Settings → General → **Branches** (only used by environments set to Own branch): one row, **Branch prefix** (a 144px mono field), with a live example ("lunal/add-search-a1b2c3"). Work branches are the prefix, up to 40 characters of the task's first message as words, and six characters of the sandbox's id. "t3" and "t3/" both give "t3/…"; empty means no prefix.
- Settings → General → **Account**, last: one row, **Delete account** (the email under it) with a small red **Delete** button. It asks first, naming what goes (tasks, environments, keys, saved work, sandboxes, the plan), then signs out.
- The composer's bottom row starts with a ghost **+** (`IconAdd`), styled like the footer chips: 28px, `rounded-lg`, `text-fg-muted`, `bg-wash` on hover or while open; everything on that row (+, chips, Send/Stop) is 28px tall. It opens a menu upward with one row, **Upload from device** (`IconUpload`), which picks any files. Pasting a picture (when the clipboard has no text) and dropping files also attach them; a drag over the box gives it the focus shadow. Picked files sit above the text: pictures as 56px rounded-[10px] thumbnails, other files as a `bg-wash` chip (icon tile, name in 13px 500, size in faint 11.5px); a round × shows on hover or focus. Sent files show under the user's bubble as the same chips. Limits: 10 files, 5 MB each, 10 MB together (a toast says which didn't fit).
- **A new chat tab is ready at once.** It opens with just the picked agent's logo (80px, its own colors) in the middle of the empty conversation, no text; picking another harness swaps it with a short fade, and the first message takes its place. It has the composer and its Harness / Model / Effort picks usable straight away. A prompt sent before the server has made the tab shows in the conversation at once, and goes once the tab is made.
- While the agent works, the task's composer still takes typing (placeholder "The agent is working. Send a message to steer it…"). The round button is Stop while the box is empty and Send once something's typed: a message sent then **steers** the run. There's no queue: the agent takes it in at its next step, and it stays one reply. An agent that can't steer (Gemini, Kimi…) has its turn stopped and starts the next one with the message at once, still the same reply; what the stopped turn left running shows as stopped. **Send now**, a ghost text button left of Send while the agent works and something's typed (⌘Enter too; its tooltip says it stops what the agent is doing), doesn't wait for that step: the agent drops what it's doing and reads the message at once, still the same reply. Enter and the round button keep waiting: that's the default. It shows as the user's bubble inside the reply, where the agent took it in: right-aligned, the user bubble's look a size down (14px/22px, `px-3.5 py-2`, `bg-brand/10`, brand hairline, `rounded-[14px] rounded-br-md`), its files above it as small thumbnails or chips. Until the agent has it, a faint 12px note sits under it: "Sending…" while it goes, "Goes to the agent once it starts" while the sandbox is still being readied, "Waiting for the agent to take it in" once it's there; one that never got in reads "Didn’t reach the agent". Messages that didn't reach the agent before the chat stopped go back in the box, with a toast. When the reply finishes and its work folds away, these bubbles stay out of the fold, above the answer.
- **Stop** acts at once: the reply ends and Send comes back before the server answers, and the server ends the run there and then (also while the sandbox is still being set up, when the agent then never starts).
- **A task opens as it was left**, after switching tasks, a refresh, in a new tab or on another device: its view (chat, editor, browser, desktop), chat, open files, browser pages, terminals and sidebar. It's saved with the task (`web/src/lib/taskLayout.ts`). A page loads when it's first shown, not all at once; one that can't says "Couldn't open localhost:3000" with **Try again**. The desktop reconnects only if it was on and the sandbox is running. Terminals that come back don't take the keyboard. Below lg the sidebar starts shut. Unsaved edits and unsent messages aren't kept.
- **One window shows a terminal at a time**, the newest. The other says "This terminal is open in another window" over it, with **Use it here**.
- **The agent can use your terminals and the desktop** (every agent; an ACP Registry agent that takes no MCP servers runs without them): it reads and types in the terminal tabs you have open, and starts, looks at, clicks and types on the same desktop the Desktop view shows. It can also get a public link to a port ("Got a public link", globe icon), which never asks. Each is a step row in words, not the tool's name: "Read your terminal", "Typed in your terminal" with the text, "Clicked on the desktop" with the point; terminal ones have the console icon, desktop ones the click icon. When access asks first, looking never asks (listing or reading terminals, screenshots); typing, keys, clicks, opening pages and starting the desktop do, and the request shows exactly what it will type or press.
- **Expo's QR code works on a phone** as it's printed: in every terminal and agent, Lunal sets `EXPO_PACKAGER_PROXY_URL` to the sandbox's public preview link for port 8081. An environment's own value wins.
- **Links to a server in the sandbox** (`http://localhost:4321`, `127.0.0.1`, `0.0.0.0`) open in the task's in-app browser, whether clicked in an agent reply or in a terminal: in a normal tab they'd point at your own machine. Terminal links underline on hover; any other link opens in a new tab.

**Integrations**
- The Integrations page is one card listing every integration as a row: a logo tile, the name and a line about it, a status chip (green "Connected", gray "Not connected"), and a chevron. The whole row links to the integration's own page (`/settings/integrations/<name>`).
- An integration's page starts with a "‹ Integrations" back link and a header (a 44px logo tile, the title, a line). Then come sections, each a titled card of rows. For GitHub: Your account (status chip, ⋯ menu with Disconnect), Connections (one row per app install with an "Active" chip and a link to manage it on GitHub, then an "Add an account or organization" row), and Repositories (a search field, then rows showing visibility, default branch, last push and a "Can push" / "Read only" chip, 20 at a time). "Show more" is plain muted text centered **below** the card, with no fill and not a row in it.
- **Slack's row is there only where the server has Slack on** (`SLACK_ENABLED`). It isn't listed as "Disabled".
- Status chips: green with a check for good states, gray (`wash-strong`) for neutral ones, never the dark tray.

**Keys and usage** (Agents, Sandboxes)
- A machine size with no list price shows no price, not $0.00.
- An agent key's **usage keeps itself current**: read when the key is added or replaced, again in the background whenever it's over 5 minutes old and the keys are listed, and the page picks new numbers up every minute and on coming back to the tab. No refresh button needed (the one in the row still forces it).
- A connector's keys sit in one hairline-edged box under its name, one key per row, with hairlines between rows (no wash behind the row). Each row shows: a status dot, the label, `••••hint`, and the plan as a small `wash-strong` chip ("Free plan"). On the right: "Usage as of 5m ago", a refresh button (checks the key and its usage), then the ⋯ menu.
- Usage limits are **one line per window** (`WindowRow` in `components/agents/AgentLimits.tsx`), stacked: the window's name (muted), a thin 4px bar, the percent (medium, right-aligned), then "Resets in 3h 12m" (faint; hidden on narrow screens). On the Agents page the lines sit under the key, indented to its name; the Usage hover card (a solid `bg-tray` panel: no translucency or backdrop blur, which flickers out as it fades in) uses the compact form (no reset column, the reset time on the name's hover). The percent and bar turn warning at 80% and danger at 95%.

**Segmented controls**
- The chosen option must stand out from the track in both modes. In light mode it is a white raised pill. In dark mode it is 16% foreground over the track, with a `border-strong` hairline, and never `--muted`, which matches the track and disappears.

**Pickers in the task box**
- The Harness (agent) and Sandbox pickers list **every** option with its logo. First comes "Connected" (your keys), then "Connect an agent" / "Connect a provider", where every other one is shown faded with a faint "Add key". Picking one of those opens its connect dialog instead of selecting it. Both lists have a search field on top (search icon, "Search harness…" / "Search sandbox…", 44px tall with the field centered, a hairline under it, staying put while the list scrolls): it filters by name, keeps each group's heading over its matches, says "Nothing matches." when none do, and Enter picks the first match. Opening the list by click or the right arrow focuses it (not on touch); pointing at the row only opens the list.
- A key shows as just the agent's name. The key's label is added ("Claude Code · Work") only when that agent has two or more keys and the label isn't the agent's name again.
- The Harness / Model / Effort menu is 256px wide (values truncate past 144px), and its Harness list 288px, so key labels like "Claude Code · Work" fit.
- Its **Model** list (256px) is the key's own: read from the model provider when the key is added (named and ordered newest first from models.dev), then replaced by what the agent lists once it runs. While a key has only the agent's few built-in models, a faint, unpickable **More after its first task** row follows them.
- In a chat that has started, the Harness picker lists only the other keys (accounts) for the same agent, and only when there are two or more. While the agent works or the sandbox is starting (or the tab is still being made) the Harness row stays in the menu, grayed out, and its list doesn't open. Switching keeps the same chat going.

**Selecting text**
- Only content is selectable: chat, code, files, and what you type. Controls (buttons, radios, tabs, menu items, options, labels, summaries), both sidebars and the new task page are `select-none`, so a double-click on the background or a control highlights nothing. Text fields stay selectable.

**Account menu**
- Email, then Settings, Appearance ›, Support › (the support email and the X account, each opening outside the app), a hairline, Sign out.

**Avatars**
- The account avatar in the sidebar is a rounded square at **6px**, like the sidebar rows, not a circle.

**Scrolling**
- `overscroll-behavior: none` is on `html` and `body` only. **Never on `*`:** anything with `overflow: hidden` counts as a scroll box, so the wheel would stop over every clipped tile or button.
- Nested scrollers (menus, suggestion lists) may use `overscroll-contain`. Content that scrolls sideways (code, tables) must let a vertical wheel pass to the page.
- A scrolling chat fades out under the top header once it has scrolled.
- Your messages wrap long words and paths inside the bubble. A long paste (over 12 lines or 1,200 characters) folds to 18rem with a fade at the bottom and a small muted **Show more** / **Show less** under it. Notices (errors) wrap long paths too.
- Settings pages fade at the top and bottom edges (48px, into `--background`), each only while there's more to scroll that way. The fades are set in `AppShell`.

**Chat content**
- Tables in replies are as wide as their content (`width: fit-content`, up to 100%). Headers don't wrap, cells are at least 14ch, and the header corners are rounded.
- Code blocks, inline code and table headers sit on `--wash`.

**Plan (Self-host)**
- One plan, Self-host, paid once: through Tiun in the countries it sells to, through Polar everywhere else. Without it everything works (keys, environments, settings) except starting a task: Send on the new task page opens the plans overlay instead.
- The plan overlay: Dialog `width="sm"` (400px), "Get the Self-host plan", one card: its name and a pill on the right, the price at 26px semibold, a line, the perks (16px checks), and a full-width 36px button at the bottom.
  - **Self-host**: `--brand` at 5% with a 40% brand inset ring, a brand crown before the name, a "One-time" brand pill ("Current" once bought), the line "Get it at the launch price, before it goes up. Pay once, yours for good." with "launch price" in `--brand`, medium, the crossed-out price in `--fg-subtle`, the price, "once", and a success **N% off** pill; brand checks; the button filled `--brand` with dark text (#1a1a1a) and a crown: **Get Self-host**. Where Tiun sells, it opens Tiun's checkout over the page (its theme follows the app's), and once Tiun shows the purchase the app claims it and toasts "You’re on the Self-host plan"; elsewhere it opens Polar's checkout in the same tab. Under the button, only with Tiun's checkout: "Trouble paying? **Use another checkout**" (12px, `--fg-subtle`, centered, the link underlined in `--fg-faint`), which opens Polar's. The crossed-out price and Polar's are set in the admin dashboard, Tiun's in Tiun's.
- `/settings/plan?buy=1` (the website's Buy lifetime, where Tiun sells) opens checkout on arrival, ahead of onboarding.
- Back from Polar's checkout (`/tasks/new?checkout=success`), the page checks every 2s until the payment lands, then a success toast.
- Sidebar, without the plan: a **Get Self-host** button above the account row: 32px tall, rounded 6px like the sidebar rows, filled `--brand` with dark text (#1a1a1a) in both themes, a solid crown (14px) before the label, 12.5px medium, the crossed-out price at 55% then the price on the right; hover brightens it a little. It opens the plan dialog.
- Settings → **Plan** (outline crown icon, after Keyboard shortcuts): when there's no plan, the offer on one card the width of the page: from 640px the name, price, line and button on the left, and the perks on the right past a `--brand` 15% hairline; stacked as in the dialog below that. A price that isn't known is left out, never a dash; when there is, an **Active** success badge, the date it was bought, the perks, and **Receipts** (Polar's or Tiun's portal, whichever sold it, new tab).
- **Students** have the plan free for a year at a time: an info **Student** badge beside **Active**, "Free for students, until <date>", and no Receipts. Under the offer (and under the plan in a free year's last 30 days), a **Student?** section with a card as wide: a school email, then its 6-digit code, a 36px input with its 36px button on the same line (under it on a phone); their buttons are 36px, and the ones that send (Send code, Verify, Send to be checked) are filled `--brand` (`variant="brand"`), Change email and Replace staying quiet; below a hairline, "No school email? **Upload your student ID**" switches to the school's name and a student ID or enrollment letter: a dashed drop zone (10px corners, an upload icon, "**Choose a file** or drop it here", the formats; `--brand` edge and 5% fill while a file is over it), which a chosen file replaces with a row: its icon on a 36px `bg-wash` tile, name and size, Replace and ×. Under it, what must be readable on the left and the button on the right. While it loads under the offer, its title and line are there already over a `Skeleton` of the email form, the same height. A document being checked shows as a row with a warning **Being checked** badge; one turned down shows its reason in `--danger` above the form. The plan dialog has one line under its card: "Student? **Get it free for a year**", which opens that section, as does **Free for students** (12px, `--fg-subtle`, centered, underlined in `--fg-faint`) under the sidebar's Get Self-host. The website's **Get it free** opens the app's `/students`: after sign-up when signed out, and ahead of onboarding, a small dialog over the new task page, with a graduation cap above its title on the left (20px, `--brand`, in a 40px tile on `--brand` at 10%), says one step is left, with **Not now** and **Verify I'm a student**, which opens that section.

**Keyboard shortcuts** (`web/src/lib/shortcuts/`)
- **Web-app keys, not a desktop app's.** Defaults follow ChatGPT, Claude and T3 Chat (⌘⇧O new task, ⌘U attach, ⇧Esc message box, ⌘/ shortcuts), GitHub (`/`, `?`, G then C), and VS Code in the editor. Nothing the browser keeps (⌘T, ⌘W, ⌘N, Ctrl+Tab…). Research: `docs/research/web-keyboard-shortcuts.md`.
- **Each command lists the parts of the app its keys work in**: chat, editor, terminal, the rest of the app. The editor keeps its own keys (⌘K, ⌘/, ⌘⇧O, ⌥↑/↓) and the terminal its Ctrl keys; a key used in two parts that don't meet isn't a clash. Single keys and G sequences never fire while typing.
- Adding a command: an entry in `commands.ts` (label, group, keys, areas), and a `useCommands({ id: handler })` where it can run. Ids are stored with users' changes: don't rename one.
- **Settings → Keyboard shortcuts:** one line under the title ("Click a shortcut to change it."). Under it the area tabs (All, Across the app, Chat, Editor, Terminal: a small segmented control), then 24px below a toolbar of view controls only: a 32px search field (`fieldClass('sm')`, "Search by name or keys"), Show shared / Hide shared (ghost, with an area picked) and Reset all (secondary, once something changed). No matches: a card with a 40px search tile on `bg-wash`, "No matches" and a muted line. Rows are padded 16px like `SettingRow`; area badges are soft `bg-wash` chips (never the tray), and a changed shortcut gets a brand **Changed** chip (`bg-brand/10`, brand text). Sections by area (Across the app, Chat, Editor), each with a plain-words line; the Terminal filter lists only the keys that reach Lunal there. Each row: label with its area chips (Everywhere, Chat, Editor…) and a Changed chip right beside it on the same line, then below, when it works ("in a task · not while typing") in muted text, keycaps on the right. Click a keycap to record; a clash in the same area or a browser key asks first (Replace / Use anyway). Changes save to the account.
- On that page **shortcuts don't run**: held keys press their keycaps (darker, 1px down), and a whole shortcut lights its keycaps green for 1.2 s and scrolls its row into view.
- **Shortcuts beside controls are plain faint text** (`components/ui/Shortcut.tsx`: "⌘⇧O", 12px `fg-faint`, +0.02em), never keycaps: sidebar rows, the command palette's rows and footer hints, pickers, the permission card's Deny / Allow. Keycaps (`Kbd`) are only on the Keyboard shortcuts page, where they're clicked to change.
- **Command palette (⌘K)** (`components/layout/CommandPalette.tsx`): one box for commands, pages, environments and threads, at 18% down the screen over the scrim, in the app's menu look (no blue): a 640px `bg-surface` panel, 14px corners, `shadow-popover`; a borderless 48px field (15px) with a search icon and a hairline below; 36px rows, 8px corners, 13.5px medium, `bg-wash` when selected; section headings at 12px; ↑↓ / ↵ / Esc hints at the foot as plain faint text. **Every row has an icon** in a 24px tile (`fg-subtle`, `foreground` on the selected row; no tile behind it): each command its own (compose, search, file search, chat, terminal…), pages their sidebar/settings icon, environments layers, threads a chat bubble (a spinner instead while running). The icon wiggles when its row is hovered (the row carries `data-jiggicon-trigger`), not only the icon itself. Commands show their shortcut as plain faint text on the right; pages from settings say "Settings", environments list their repos, faint.
  - Empty: **Suggested** (New task, Search threads, Go to file, New chat, Keyboard shortcuts), **Latest threads** (5), **Recent searches** (5, with Clear), then **Commands**, **Pages**, **Environments**, scrolling.
  - Typed: matching commands, pages and environments (every word in the label, line, heading or keywords), then **Threads**: title matches at once from the loaded threads, then the server's, which also searches **what was said in them**. A thread row looks like the sidebar's (`components/layout/ThreadMeta.tsx` is shared): its title (a spinner before it while running) and age (an archive icon if archived), then the environment on the left and the sandbox and agent logos at the right; one found by a message adds a line under that, "You:" (`text-info`) or "Agent:" (`text-success`) and a snippet. Matched words are semibold. "Searching messages…" shows below while the server looks. Opening a message match goes to its chat, scrolls the message to the middle and marks the words in it (`::highlight(thread-search)`, `--warning` at 32%). Choosing **Search threads** narrows the open palette to threads. Clicking outside or Esc closes it.
  - Go to file and other pickers keep the compact quick-input look under the top bar.

**Sign-in page**
- Above the card, outside it and left-aligned with the card's edge: the logo (44px) with **Lunal** (22px semibold) to its right, sitting on the logo's bottom edge, and below them the tagline "Run your coding agents in the cloud." in `--fg-muted`. The card has no header of its own.
- Under the Sign in / Sign up switch: **Continue with Apple**, **Continue with Google**, **Continue with GitHub** (secondary buttons, 18px marks; Apple's and GitHub's in the text color), then "or" and the email form.
- A sign-in that comes back to another browser than it started in (from X's or Instagram's built-in one) starts again by itself, once, behind the loader (`components/auth/RestartSignIn.tsx`). If that doesn't work either: the card, with the toast "Sign-in didn't finish. Please try again."
- No theme switch on this page: it follows the system or the saved choice.
- Top right: GitHub Sponsors, Discord and the GitHub repo as 32px icon links (16px glyph, `--fg-muted`, hover `--surface-hover` and `--foreground`), opening in a new tab.

**Phones and touch**
- Two queries, in `lib/media.ts`: **phone** is below Tailwind's `md` (768px), the one-column layout; **touch** is a screen with nothing to hover (`(hover: none) and (pointer: coarse)`), Tailwind's `touch:` variant. Use `useMediaQuery` only where the markup has to differ; otherwise breakpoints.
- `hover:` never applies on touch, so **anything shown only on hover also gets `touch:`** (a row's actions, a close button), or it can't be reached.
- On touch screens, fields are **16px** (below that iOS zooms into a focused field), and taps have no gray flash. Android's keyboard shrinks the page (`interactive-widget=resizes-content`), so the task box stays above it.
- **Menus** stay on screen: never wider than the window, 8px from its edges; one that doesn't fit from its trigger to the far edge moves over instead of getting narrower. On touch their rows are 40px (36px dense), a search field in a menu isn't focused on opening (that would bring up the keyboard over the list), and the keyboard opening doesn't close them (only a change of the window's width does). A side list (NestedMenu) with no room on either side opens over its menu, just under its row.
- **The shell on a phone:** the page fills the screen (no inset panel). Above most pages, a 48px bar holds only the menu button (40px, its icon 23px), which opens the sidebar as a drawer from the left (288px, at most 85% of the width, over a scrim); a swipe left or a flick shuts it, as do Escape and any navigation. A task has a header of its own, so it carries the menu button there and the bar goes. On the new task page (and onboarding over it) there's no bar either: the button floats at the top left, and the background (snow, dots or picture) fills the whole screen behind it.
- **A task's header** takes two rows wherever it's under 640px wide (a phone, a tablet beside the sidebar, a window with the files sidebar open; measured, not a breakpoint). First: the menu button (phones), the title (14px medium) with its repo under it (12px `fg-subtle`), both truncated, then View PR (icon only below `sm`) and the files button (36px). Second: the view switch (chat, editor, browser, desktop), a hairline, then that view's tabs, which scroll sideways (labels truncate sooner below `md`: 112px for chats, 128px for files and pages). The selected tab is scrolled into sight when it changes (its start first, when it's wider than the row), on every screen size.
- **Resizing the task's files sidebar** (dragging its edge, the arrow keys on it, a double-click back to 400px) follows at once, with no animation. Only opening and closing it slides.
- Below `lg` the task's files sidebar is a **sheet from the right** over a scrim (a tap on the scrim shuts it): the whole screen on a phone, its own width (400px, or as dragged on a wide screen) with `shadow-popover` from `sm`. There it **doesn't reopen on the next visit** (it does on wide screens).
- **Placeholders on a phone** are a word or two: the command palette's "Search", the commit message's "Message" (touch: no ⌘Enter to mention).
- Onboarding's card is up to 400px tall inside on a phone (300px elsewhere), so more of its one-column list shows. Its step dots sit between Back and Continue on a phone, not centered on the card under the wider last button.
- **The task box on a phone:** its chips stay on one line: the sandbox chip shows only the provider's logo and the agent chip only the model (the size and effort show from `sm` up). The tray under it is one line too: the branch truncates before the access chip and usage give way. The new task box starts two lines tall (three elsewhere). The placeholder is one line ("Describe a change or ask a question…"; "Send a message to steer it…" while the agent works), without "Type / for commands, @ for files". The box sits 8px from the screen's edges (16px from `sm`).
- **The task box on touch:** Enter adds a line (a phone's keyboard has no Shift+Enter); the send button sends, and it and + are 32px. It isn't focused on arrival, which would bring up the keyboard.
- **Settings on a phone:** a row's text keeps at least 12rem beside its control (`rowClass` / `rowTextClass` in `SettingsFrame.tsx`); a control too wide for that wraps under the text, left-aligned, instead of squeezing it to a word a line (a text field then takes the row's full width, the theme's mode cards too). A page's or section's header action (New environment, Raw Editor) does the same under its title. Pages start 16px under the menu bar (12px for a form page with a back link) instead of 40px.
- **Text on a phone is short:** a description, button or label too long for one line (two at most) gets a phone version with `PhoneText` (`phone` below 640px, the full text from there up). Never drop a warning that way (what gets deleted or lost stays). Agents and sandbox providers have theirs in `lib/connectorTaglines.ts` (about 28 characters); **add one with each new provider**.
- **Rows on a phone** keep the name readable first: what the row already says elsewhere goes (a provider's name beside its logo, a key's last characters, "Can push", a lock beside "Private", an environment's variable count, where a shortcut works), and Terminate is only its icon. General's menus stay on the right of their rows.
- **Fields and buttons on a phone** (`.roomy`: settings pages and dialogs, touch below 640px): small buttons and chips are 36px, small fields 40px. Pickers and fields take the full width; a `Segmented` with `fill` does too, its options sharing it evenly. A repo and its branch, and a variable's name and its value, each get a line of their own. A form's one main button (Create environment) is full width.
- **On touch, hover-only controls show all the time:** the actions on a Changes or Search row and its group's header, the explorer's tools, an attachment's ×, the time and copy under your own messages, a thread row's menu. A chat's or file's × still shows only on the open tab (tap a tab first). Keyboard hints (`Shortcut`, the Allow ↵ / Deny Esc keys, the palette's footer) hide, and the empty editor offers **Go to file** and **Search in files** buttons instead of its list of shortcuts.
- The new task page's **dot color** opens on a tap too (Safari doesn't focus a tapped button, so focus alone never opened it), and a tap elsewhere closes it.

**The landing page (`landing/`)**
- Follows the Figma file "Lunal website". The dark page is `#151515`; the closing card's panel is `#191216`. Light mode has the same pictures on its own page color.
- **Pictures:** a painted ceiling in gray at 11–12% behind the nav, hero, agents, feature stages and closing card; raspberry sky and clouds (`CloudBand.astro`) rising over the app preview and hanging behind the closing card and footer; LUNAL behind a painted table at the very end (`FooterArt.astro`).
- **The 404 page** has a giant 404 (640px wide) in the footer's dots, with the same letters, size of dot and flipping (`DotWord.astro`), over the gray ceiling; then "Page not found", one line and Back to home, centered in the window: it fills the screen, and the clouds start below it.
- **LUNAL in the footer** is drawn in code (`DotWord.astro`, `scripts/dot-word.ts`): whole letters of brand-pink square dots, about 175 across, that swell slowly and work like a flip-dot board. Dots under the cursor turn over to their other side (a gray from the painting: `#9c9c9c` in dark, `#4a4a4a` in light) and turn back about a second later; a click or tap turns the whole word over, outwards from that spot. It arrives showing its other side and turns to pink from left to right. The painting is as wide as the page (108% on phones) and cut off below the table's books, about 695px tall with the word on a 1440px screen. The word is 81% of the painting's width and keeps its place in it: behind everyone, except that the last L stands in front of the man on the right. Without JavaScript or with reduced motion the letters are a still SVG.
- **The company logos** sit on the clouds at the hero's end (`BrandRow.astro`, `lib/brands.ts`): Apple, Google, NVIDIA, Microsoft, OpenAI, Meta, Amazon and Netflix in one color on eight see-through cards (88px tall, 14px corners, no border), in two rows of four at 1100px and below. They're a joke, not customers, so they only appear under their heading: "Trusted by people who breathe the same air as engineers at".
- **The Self-host card** is one borderless 380px card (the price and "38% off" fit on one line), centered: 28px corners, 5% ink fill, the ceiling painting colored from plum through brand pink to peach (`ceiling-pink.webp`) in a picture inset 10px at its top, then name, a line, the price (34px), a normal 40px button and the list (14px). The student row sits under it in the same fill, with a graduation cap in a 44px pink-tinted tile; it lightens, the cap (Jiggicons) wiggles and its arrow moves on hover.
- Buttons side by side are the same height: rims are drawn inside, never outside. The closing card has the hero's two buttons, Try on Web and Download; there the gray one is 10% ink with no border. Its logo is the cut-out, outlined statue from sign-in at 96px, not the white tile.
- **Features are five wide cards** (ink at 4% on the page, 24px corners, 56px apart, 32px on phones): words in a third, vertically centered, a 17–21px title over 17px muted text; a 608px stage in two thirds, sides alternating, stacked at 900px and below. Each stage is the gray ceiling at 12% under slowly drifting pink dots that don't react to the cursor, on `#191216` in dark and a faint pink in light, with a working window on it, 36px in from the stage's edges (`features/Window.astro`, `window.css`): three gray dots, a 34px bar with the repo and branch or a URL, a deep soft shadow.
- **The feature windows are small and dense, like the real app:** 11.5px text, 10.75–11px code, 10–10.5px for counts and status. Agents' steps are rows in one card (`Step.astro`: icon tile, tool, target, +/−, check). Files have the app's file icons, diffs mark the changed part of a line, and side panels hold agents, changed files, the commit graph and terminals. Buttons are as wide as their words: Commit & Push is 22px tall. On phones and narrow stages the side panels go or stack, and the stage is 544px tall on phones. On touch, inputs are 16px drawn at 74%, so an iPhone doesn't zoom.
- **The desktop in the last window** looks like a stock macOS one without being Apple's: our own wallpaper of layered waves in blue, violet, pink and orange (`desk-dark.webp`, `desk-light.webp`, by theme), a see-through menu bar, red, yellow and green window dots and a frosted dock of colored app icons. Claude Code's cursor rests beside the page when it's done, and its answer ends with a small screenshot.
- **The feature windows can be used:** switch agents' chats, start another, answer Gemini's question and send a message; fix, discount and pay in a shop while DevTools logs it; open files and type commands; search, review and commit across two windows that come forward on click; watch Claude Code use a desktop, take over, or replay. Each plays once when it's seen and stops for the visitor. Without JavaScript or with reduced motion it shows the finished state. All five tell one story, an expired coupon in `checkout-app` (`features/project.ts`).
- **FAQ questions** are separate cards, 8px apart: 4% ink fill (6% on hover and while open), no border, 16px corners.
- **Changelog cards:** the newest four releases in a row (two columns on tablets, one on phones), 4% ink fill, no border, 12px corners, with a muted date and the title at 15px. A pink text link with an arrow follows.
- **Threads in the hero's preview** are the app's list: the Threads heading with search and + buttons, then two-line rows (52px, 2px apart): the title and age, then the environment (or repo, with the GitHub mark), the sandbox provider's logo and the agent's, or overlapping tiles for two agents. Search opens a small thread search over the preview (type, ↑↓, ↵, Esc). Providers and agents shown there have a key on the preview's own Sandboxes and Agents pages.
- While you're on another tab, the web app's tab title reads "Lunal is waiting" (`web/src/main.tsx`); the landing page keeps its own title.
- **The students page** (`/students`) opens like the home page: centered title ("Lunal is free for students", one line), line and button (react-icons' FiArrowRight, moving 4px on hover) over the gray ceiling. Below, 960px wide, three step cards (white in light, 9% ink in dark, no border, 28px corners, a 24px pink icon in a 44px tinted tile, the number in gray at the right), then one wide card with the pink ceiling picture inset at its left and what you get in two columns. One column at 900px and below.
- **The download page** (`/download`, in the footer under Product) opens like the students page, without a button: "Download Lunal" and one line over the gray ceiling. Below, 960px wide, a white (9% ink in dark) card in two halves: the iOS app with its mark in a gray 44px tile, three checked lines, Get it on the App Store and what it needs; and the pink ceiling inset with an iPhone running off its bottom, showing a real screen from the App Store set. Then a row card for the web app with a gray Try on Web, and a "Coming to" card: each platform's mark in a gray 44px tile over its name, in a row (the closing card leaves its own row out here). The page's words are for every platform, not only iOS. One column at 900px and below, the iPhone's picture first.
- **The landing navbar** links to Agents, Features, Pricing, Students and Changelog (`nav` in `data/site.ts`); on phones they're in the menu, each with an icon. At the right: Discord as a round 34px icon button (not under 350px, nor from 761 to 830px, for room), Star with the count in the same gray, and Try on Web.
- **Picture files** on the landing page are AVIF with a smaller copy for phones and WebP as the fallback (`Sources.astro` inside a `<picture class="contents">`; `scripts/images.py` makes them). Pictures below the first screen load lazily.
- **The link preview** (`og.png`, made by `scripts/og.mjs`) has the logo, name, line and agent marks over the hero's gray ceiling at 20%.
- **Download** is one gray pill in two parts with a short line between them, each lightening on its own: the words go to `/download`, and the arrow opens a small menu under the button in the app's menu look, no brand color: 160px, 11px corners, 5px padding, white (`#2a2a2d` in dark with a 10% white hairline, so it stands off the page), the popover shadow. One 32px row (40px on touch) per app that's out: its mark, the name, and the store as a 12px muted hint at the right. Only iOS for now (`downloads` in `data/platforms.ts`). Its words, like the button's, can't be selected.
- "Coming to" is a small muted row, centered under the hero's buttons and in the closing card. A platform leaves it when it joins the Download menu.
- Section and feature titles are weight 580; the hero and closing card are 600. Section and feature titles stay on one line (long section titles may wrap on phones), so keep feature titles under about 27 characters.

---

## 1. The look in one paragraph

Calm, neutral and precise. Almost everything is grayscale: near-black ink on white cards that sit inside soft gray trays. Color is used only for meaning (status, accents, the one thing that needs you). Type is small (12.5–14px), set in Inter at weight 500 for anything that labels and 400 for body. Edges are **half-pixel hairlines** (`0.5px`, one device pixel on retina) drawn as **ring shadows** (`0 0 0 0.5px`), not CSS borders; never 1px or thicker. Corners are rounded and nest (outer radius = inner radius + padding), kept a little tight (see 2.4). Motion is constant but tiny: one soft "ease-out-expo" curve, 140–260ms, content that **blurs in**, highlights that **glide**, checks that **draw themselves**, numbers that **roll**. Every component has a matching dark theme.

---

## 2. Tokens

All components read a shared set of `--aui-*` variables, each with a fallback. This is the system to copy.

### 2.1 Color: light

| Token | Value | Use |
|---|---|---|
| `ink` | `#171717` | Titles, primary text, primary fill (checkbox, switch on, tooltip bg) |
| `text` | `#404040` (also `#262626` in menus) | Body text inside cards and menus |
| `muted` | `#737373` / `#8f8f8f` | Secondary text, icons, counts, hints |
| `placeholder` / faint | `#b5b5b5` (`#a3a3a3`, `#c4c4c4`) | Placeholders, separators' glyphs, disabled |
| `surface` | `#ffffff` | Cards, inputs, menus |
| `subtle` (tray) | `#f0f0f0` (`#f4f4f5`, `#f5f5f5`, `#fafafa`) | Trays behind cards, hover washes, chips, tracks |
| `border` | `#e5e5e5` / `#e6e6e8` / `#ececec` | Hairlines (as ring shadows) |
| `border-strong` | `#d4d4d8` → `#b4b4bb` on focus | Input hover / focus edge |
| `focus` | `rgba(0, 96, 226, 0.7)` | 2px focus outline, offset 2px |

### 2.2 Color: dark

| Token | Value |
|---|---|
| `ink` | `#ededed` |
| `text` | `#c8c8cc` / `#e4e4e7` |
| `muted` | `#8b8b92` / `#8f8f8f` |
| `placeholder` | `#5c5c63` |
| `surface` (card) | `#19191b` (raised controls `#232326`, hover `#2a2a2d`) |
| `subtle` (tray) | `#111113` / `#161618` |
| `border` | `#2a2a2e` or `rgba(255,255,255,0.08–0.1)` |
| `border-strong` | `#3a3a40` |
| `focus` | `rgba(77, 141, 255, 0.8)` |

Dark mode is switched by a `.dark` class or `[data-theme="dark"]` on an ancestor; every component redefines its local variables under `:where(.dark, [data-theme="dark"])`. In dark mode the "primary" button inverts to a light pill (`#f4f4f5 → #e4e4e7`) with near-black text.

### 2.3 Accents and status

| Role | Light | Dark |
|---|---|---|
| Blue accent (titles of feature cards, links, "done" in tips) | `#4fb0fe` | `#4fb0fe` |
| Info (badge) | fg `#2456d6` on `#eaf1ff` | |
| Success | fg `#1e8a4f` on `#e6f6ed`; dot `#5fc88a` | `#7dcf9f` |
| Warning | fg `#b25e00` on `#fff1e0`; amber `#e8b000`; alert orange `#e6730e` | `#f2a15c` |
| Danger | fg `#c4320a` on `#ffe9e6`/`#fdecea`; red `#f04438` | fg `#ff8a7a`, red `#ff6b5f` |
| Purple | fg `#8a35d6` on `#f4ebfd`; `#a651f0` | |
| Pink (likes) | `#ee3e9e` | |
| Star (rating) | `#f5b000` | |

Soft tones are always **tinted background + darker same-hue text**, never white text on saturated color. Danger hover washes use `color-mix(in srgb, red 8%, transparent)` (14% in dark).

### 2.4 Radius

Corners are kept a little tight. These are the ones the app uses (`web/src/index.css`):

| Token / use | Radius | Typical use |
|---|---|---|
| `radius-xs` | 4px | Tiny chips, color swatches |
| `radius-sm` | 5px | Small chips, inline code, menu rows |
| `radius-md` | 6px | Small buttons (xs), selects in a row |
| `radius-lg` | 8px | Inputs, small buttons (sm), theme tiles |
| button (md / lg) | 9px / 11px | Buttons |
| code block, table | 9px | Code blocks and tables in replies |
| `radius-xl` | 12px | Cards |
| `radius-2xl` / `3xl` | 16px / 18px | Trays around cards, dialogs, popovers, the task box |
| sidebar row | 6px | Sidebar nav, task and account rows, the sidebar's search field. Tighter than buttons on purpose: rows read as a list, not as buttons |
| pill | 999px | Badges, switches, progress bars, and every button on the landing page (`landing/`), whose hero is centered |

Corners of 4px and under (tiny marks, progress ends) and fully round ones keep their size.

Rule: **nested corners stay concentric**. A tray with 4px padding gets the card's radius + 4. Sizes shift the radius too: small controls a step smaller, large ones a step bigger.

### 2.5 Shadows (edges are shadows, not borders)

Every edge is `--hairline: 0.5px`, used in each ring below and as the default border width (`border`, `border-b`… draw 0.5px). Don't use 1px or thicker edges; only the focus outline (2px) is thicker.

| Name | Value |
|---|---|
| Hairline | `0 0 0 0.5px var(--border)` (or `inset` for boxes like OTP/checkbox) |
| Control | `0 0 0 0.5px var(--border), 0 1px 2px rgba(0,0,0,0.04)` |
| Control hover | same with `border-strong` |
| Card | `0 0 0 0.5px var(--border), 0 1px 2px rgba(0,0,0,0.04)`; some cards use a real 0.5px border + `0 1px 2px rgba(0,0,0,0.06)` |
| Card hover | `0 0 0 0.5px border-strong, 0 2px 6px -1px rgba(0,0,0,0.08)` |
| Raised pill (segmented / toggle) | `0 0 0 0.5px rgba(0,0,0,.08), 0 1px 2px rgba(0,0,0,.08), 0 2px 8px -2px rgba(0,0,0,.06)` |
| Floating card (notification) | `0 1px 2px rgba(0,0,0,.03), 0 8px 24px rgba(0,0,0,.035)` |
| Popover / menu | `0 0 0 0.5px rgba(0,0,0,.06), 0 18px 40px -12px rgba(0,0,0,.18), 0 4px 12px -4px rgba(0,0,0,.06)` |
| Popover (dark) | `0 0 0 0.5px rgba(255,255,255,.06), 0 18px 40px -12px rgba(0,0,0,.6)` |
| Tooltip | `0 8px 20px -8px rgba(0,0,0,.32), 0 2px 6px -2px rgba(0,0,0,.12)` |
| Primary button | `0 0 0 0.5px #0d0d0d, 0 2px 4px rgba(0,0,0,.1)` + gradient edge (see Button) |

No backdrop blur anywhere. Dialog scrim is a light `rgba(0,0,0,0.18)`.

### 2.6 Typography

- **Font:** `"Inter", "InterVariable", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`, always with `-webkit-font-smoothing: antialiased`. Mono (code, tool names) uses the platform mono stack.
- **Weights:** 500 for titles, labels, buttons, badges (by far the most used); 400 body; 600 only for a few panel titles. No bold.
- **Scale:**

| Size / line | Use |
|---|---|
| 11px / 16px | Badges, kbd, tooltip shortcut |
| 12px / 16px | Menu section titles, "Optional", small badge |
| 12.5px / 16–18px | Hints, field messages, counts, code labels, tooltips, tool names |
| 13px / 20px | Labels, card descriptions, small buttons, card body |
| 13.5px / 20px | Body in popovers and fields, segmented control |
| 14px / 20px | Default button, card titles, panel headers |
| 15px / 22px | Large buttons, thread titles, profile name |
| 16px / 22px | Panel / checklist titles; inputs use 16px to stop iOS zoom |

- **Letter spacing:** `-0.01em` on titles, `0` elsewhere, `+0.02em` on kbd.
- **Numbers:** `font-variant-numeric: tabular-nums` wherever a number can change (counts, timers, pagination, badges) so rows never jitter.
- Long text: `overflow-wrap: anywhere`, `text-wrap: balance` on centered copy, single lines truncate with ellipsis and show the full text on hover (`title`).

### 2.7 Sizes and spacing

- **Control heights:** sm 32px, md 40px, lg 44–48px (inputs 36/40/44; buttons 32/40/48). Icon-only = square of the height.
- **Compact controls:** segmented / toggle 26 / 30 / 36px with 2/3/4px inner padding; badges 20/22px; kbd 18/22px; menu rows 34px (46px with a second line); tree rows 32px (40px on touch).
- **Icons:** 16px in text rows, 18px in default buttons, 14–15px in compact UI; stroke icons at 1.4–1.7 width, round caps and joins.
- **Spacing:** 4px rhythm with frequent half-steps (6, 10, 14). Card padding 16px; panel headers `11px 18px 10px` (slightly more on top to optically center); label-to-control gap 7px; hit areas extended with an invisible overlay (`inset: -6px`) on checkboxes and switches.

### 2.8 Motion

- **One curve:** `cubic-bezier(0.22, 1, 0.36, 1)` (fast start, long soft settle) for almost everything that moves. Plain `ease` for color and opacity fades.
- Others, rarely: `cubic-bezier(0.25, 1, 0.5, 1)` (button width morph), `cubic-bezier(0.34, 1.56, 0.64, 1)` (pop with overshoot), `cubic-bezier(0.85, 0, 0.15, 1)` (reaction icons).
- **Durations:** 120–160ms for hover and color, 200–260ms for enter animations and toggles, 320–480ms for layout (gliding pills, collapses, width morphs), 1.1s for progress fills, 1.4–1.6s for shimmer sweeps.
- **Signature animations** (all respect `prefers-reduced-motion`):
  - **Blur-in swap:** new content enters with `opacity 0, filter: blur(3px), translateY(25%)` → normal. Used for button labels, icons, status text, OTP digits.
  - **Menu / popover in:** `opacity 0, scale(0.96), translateY(-4px)` → normal, from the corner next to the trigger (`transform-origin` follows the side and alignment); flipped variant when it opens upward.
  - **Dialog in:** `opacity 0, translateY(8px), scale(0.97)` over 260ms; scrim fades from transparent. Phones get a bottom sheet instead.
  - **Gliding highlight:** one absolutely positioned pill or row highlight that moves between items (segmented control, toggle group, menus, select, time picker). The leading edge moves faster than the trailing one, so it stretches slightly in the direction of travel.
  - **Self-drawing strokes:** check marks and ticks use `stroke-dasharray: 1; stroke-dashoffset: 1 → 0` (with `pathLength="1"`).
  - **Shimmer text:** loading labels get a moving highlight clipped to the text (`background-clip: text`, a 300%-wide gradient whose position sweeps from 100% to 0%).
  - **Rolling digits:** numbers that change slide the old digit out and the new one in, per digit.
  - **Collapse:** rows fold away by animating `grid-template-rows: 1fr → 0fr` plus opacity (no height measuring).
  - **Error nudge:** a calm 3px horizontal shake (`-3px` at 30%, `+2px` at 65%) over 320ms.
  - **Live dot:** a ring that scales to 2.6× while fading from 0.5 opacity, looping, for "running".
  - **Press:** `scale(0.97)` on buttons, `scale(0.9)` on checkbox boxes while pressed.
  - **Width morph:** when a button's label changes, its width animates from the old to the new size over 480ms.

### 2.9 Focus and accessibility habits

- Focus ring: `outline: 2px solid var(--focus); outline-offset: 2px` on `:focus-visible` only (inset `-2px` inside scroll areas and full-width rows).
- Every interactive part is a real element (native checkbox, switch, dialog), with ARIA wired up, keyboard support (arrows, type-ahead, Escape) and screen-reader-only text where icons stand alone.
- High contrast mode: hairlines switch to `CanvasText`.
- Disabled = `opacity: 0.5–0.55` + `not-allowed` cursor; no separate gray palette.

---

## 3. Signature patterns

1. **Tray + card.** *(Not used in Lunal: see section 0; we use plain cards on the page.)* The most recognizable layout: a gray tray (`subtle`, padding 4–6px, radius `lg + 4/6`) holding a white card (radius `lg`, hairline ring). The panel's header (title, count, period) sits **in the tray above the card**, not in the card. Feature cards color that header title with the blue accent, or orange for "needs you" and green once it's resolved.
2. **Rings, not borders.** Hairlines are `box-shadow: 0 0 0 0.5px` (`var(--hairline)`); hover strengthens the ring color instead of changing the background; focus-within uses an even stronger ring (inputs).
3. **Dark primary with depth.** The primary button isn't flat black: a vertical gradient `#323137 → #201e25`, a gradient edge `#4b4951 → #31303a → #18171b` drawn as a `border-box` background behind a transparent 0.5px border, a dark outer ring and a small drop shadow. Hover lifts both stops a little.
4. **Quiet secondary.** White surface, 1px hairline, `0 1px 2px rgba(0,0,0,0.06)`; hover goes to `#fafafa`. Ghost = muted text, `#f0f0f0` wash on hover.
5. **Soft status.** Status is a tinted pill with a dot or icon, or colored header text; red is reserved for errors and destructive actions.
6. **Morph instead of swap.** States change in place: copy turns into a check, a spinner into a tick, a card into a resolved one-line row, a button's width glides to its new label.
7. **Calm agent UI.** Agent states use small spinners (eight-ray "thinking" spinner, arc spinner), shimmer labels that rotate through phases, live timers in tabular numbers, and approvals that collapse once answered, with undo.
8. **Scrollers with fades.** Horizontal lists mask their ends with a gradient (`mask-image: linear-gradient(to right, transparent, #000 Npx, ...)`); custom scrollbars are 6px, 8px on hover, and only show while scrolling or hovered.

---

## 4. Starter tokens

*Historical: the starting point. The live values are in `web/src/index.css` (radii in 2.4, themes in `web/src/lib/colorTheme.ts`).*

A token block in this style, written for our Tailwind setup (`web/src/index.css` already maps `--color-*` to CSS variables). Adjust names to match ours.

```css
:root {
  --font-sans: "Inter", "InterVariable", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;

  --ink: #171717;
  --text: #404040;
  --muted: #737373;
  --faint: #b5b5b5;
  --surface: #ffffff;
  --tray: #f0f0f0;
  --wash: #f4f4f5;          /* hover rows */
  --line: #e6e6e8;
  --line-strong: #d4d4d8;
  --line-focus: #b4b4bb;
  --focus: rgba(0, 96, 226, 0.7);

  --accent: #4fb0fe;
  --success: #1e8a4f;  --success-soft: #e6f6ed;
  --warning: #b25e00;  --warning-soft: #fff1e0;
  --danger: #c4320a;   --danger-soft: #fdecea;
  --info: #2456d6;     --info-soft: #eaf1ff;

  --radius-sm: 7px;
  --radius: 10px;
  --radius-lg: 16px;

  --shadow-control: 0 0 0 0.5px var(--line), 0 1px 2px rgba(0, 0, 0, 0.04);
  --shadow-card: 0 0 0 0.5px var(--line), 0 1px 2px rgba(0, 0, 0, 0.04);
  --shadow-pill: 0 0 0 0.5px rgba(0, 0, 0, 0.08), 0 1px 2px rgba(0, 0, 0, 0.08), 0 2px 8px -2px rgba(0, 0, 0, 0.06);
  --shadow-popover: 0 0 0 0.5px rgba(0, 0, 0, 0.06), 0 18px 40px -12px rgba(0, 0, 0, 0.18), 0 4px 12px -4px rgba(0, 0, 0, 0.06);

  --ease: cubic-bezier(0.22, 1, 0.36, 1);
}

.dark {
  --ink: #ededed;
  --text: #c8c8cc;
  --muted: #8b8b92;
  --faint: #5c5c63;
  --surface: #19191b;
  --tray: #111113;
  --wash: #26262a;
  --line: #2a2a2e;
  --line-strong: #3a3a40;
  --line-focus: #4e4e55;
  --focus: rgba(77, 141, 255, 0.8);
  --danger: #ff8a7a;
  --shadow-control: 0 0 0 0.5px var(--line), 0 1px 2px rgba(0, 0, 0, 0.4);
  --shadow-card: 0 0 0 0.5px var(--line);
  --shadow-popover: 0 0 0 0.5px rgba(255, 255, 255, 0.06), 0 18px 40px -12px rgba(0, 0, 0, 0.6);
}

/* Shared motion */
@keyframes blur-in { from { opacity: 0; filter: blur(3px); transform: translateY(25%); } }
@keyframes menu-in { from { opacity: 0; transform: scale(0.96) translateY(-4px); } }
@keyframes dialog-in { from { opacity: 0; transform: translateY(8px) scale(0.97); } }
@keyframes nudge { 30% { transform: translateX(-3px); } 65% { transform: translateX(2px); } }
@keyframes live { 0% { transform: scale(1); opacity: 0.5; } 70%, 100% { transform: scale(2.6); opacity: 0; } }

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation-duration: 1ms !important; transition-duration: 1ms !important; }
}
```

### Checklist when building a component in this style
- Grayscale first; add color only for meaning.
- Hairlines as `box-shadow: 0 0 0 0.5px` (`--hairline`), stronger ring on hover and focus-within.
- Inter, weight 500 for labels, 13–14px, tabular numbers on anything that changes.
- Concentric radii. In Lunal: plain cards on the page with the title above them, no trays (section 0).
- Washes (`--wash`), not near-black fills, for soft backgrounds; brand color for what's chosen.
- Nothing changes size on hover or select (no weight changes on active rows).
- One easing curve; 140–260ms; blur-in for swaps, a gliding highlight for selection, self-drawing checks.
- Focus-visible 2px blue outline with 2px offset; real elements and keyboard support.
- A dark variant for every color.

---

## 5. The mobile app (iOS and Android)

How the mobile app (`mobile/`, Expo and React Native) looks and behaves. It's the same brand as the web app (calm, neutral, grayscale, color only for meaning), but it behaves like a native app: native navigation and sheets, touch instead of hover, safe areas, the keyboard, haptics and Dynamic Type. **In the mobile app, this section wins** over the rest of this file where they differ. Where it says nothing, follow the rest of this file: a feature shows the same information on both, adapted to touch.

Section 0's **Phones and touch** is about the web app in a phone's browser; this section is the native app.

Tokens live in `mobile/src/lib/theme.ts` (`useColors()`). Shared pieces live in `mobile/src/components/`.

### 5.1 Rules

**Native first**
- **Use the platform's own building blocks** before drawing our own: the native stack (Expo Router `Stack`), the drawer (`expo-router/drawer`), context menus, the system share sheet, pull to refresh and swipe back. They come with the right gestures, accessibility, haptics and Liquid Glass for free. **Sheets from the bottom are the exception:** they're all our `BottomSheet` (5.5), never `presentation: 'formSheet'`, which on iOS sizes a list inside it itself, over the title and edge to edge.
- **iOS and Android each look like themselves** where the system draws something (navigation bar, alerts, switches, date pickers). Everything we draw ourselves (buttons, fields, cards, rows, chips) looks like Lunal on both.
- **Icons:** SF Symbols on iOS, Material Symbols on Android and web, both through `expo-symbols` and our `Icon`: `<Icon ios="square.and.pencil" md="edit_square" color={c.fgMuted} />` (`mobile/src/components/Icon.tsx`). Check a Material name exists before using it; a wrong one draws nothing. Brand marks (Google, GitHub, agents, sandbox providers) are SVGs drawn with `react-native-svg` in their brand colors, like on web: see `mobile/src/components/BrandIcons.tsx`. Black-and-white marks (GitHub, Vercel…) take the text color.
- **Inputs move with the keyboard, frame by frame**, through `react-native-keyboard-controller` (`KeyboardProvider` in the root layout; it's in Expo Go), not React Native's `KeyboardAvoidingView`, which jumps. A screen with something pinned to the bottom is wrapped in our `AboveKeyboard` (see the New task and task screens), not the library's `KeyboardAvoidingView`: its `automaticOffset` measured wrong under our headers and left the box behind the keyboard. **New task slides** too (`slide`): the task box moves with the keyboard and the logo and greeting half as far, so they stay centered over it; laid out again on each frame, iOS stretched the greeting. **A conversation slides** (`slide`): the messages and the task box move up as one piece under the tabs, which stay put, and nothing is laid out again, before or after; making the list shorter made it jump for a frame. A form scrolls in the library's `KeyboardAwareScrollView`, which is what `Page` is. On **Search**, which stays put under its field, the message in the middle moves up half the keyboard's height (`Centered`), so it's in the middle of what's left.
- **Liquid Glass (iOS 26+) is the one exception to web's "no backdrop blur".** Use it where the system puts it (navigation bar, sheets, toolbars) and for floating controls over content (a floating composer, a "back to the latest" button), through `GlassView` from `expo-glass-effect`. Never on cards, rows or whole screens. Check `isGlassEffectAPIAvailable()` before rendering it. When it isn't there (Android, older iOS) or **Reduce Transparency** is on (`AccessibilityInfo.isReduceTransparencyEnabled()`), fall back to a solid `surface` with a hairline and the popover shadow. Don't fade a `GlassView` or its parents below opacity 1: fade a wrapper and switch `glassEffectStyle` to `'none'`.

**Keep it simple** (as on web)
- **No tray + card, no near-black fills behind controls.** Plain cards on the screen, with the section title above the card.
- **Settings groups are cards.** One group of rows per card: `surface`, 12px corners, a hairline edge. Rows inside are divided by hairlines and padded 16px. A row is a title and description on the left, the control on the right. A row that opens something ends with a chevron.
- **Soft fills are washes** (`wash`, `washStrong`): chips, code, tracks, skeletons, pressed rows. Never a dark block.
- **Brand color means "yours / chosen"**: your own chat messages, the chosen tile, brand buttons. `accent` / `info` for links.
- **Nothing changes size when pressed or chosen.** A chosen row gets `washStrong` and `foreground` text, never a heavier weight.

**Touch**
- **Hit targets are at least 44×44pt on iOS and 48×48dp on Android.** A smaller visual (a 28px icon button, a text link) gets `hitSlop` to reach that size. Rows are at least `ROW_HEIGHT` tall (44 on iOS, 48 on Android, in `theme.ts`).
- **Nothing is hover-only.** What web shows on hover (a row's actions, the time and Copy under your messages, a thread row's menu, an attachment's ×) is either always visible or behind a **long press**, which opens an action sheet (`showActions`, see Confirming). Web's hover cards (the thread hover card, the Usage card) become a tap that opens a sheet.
- **Pressed states instead of hover:** rows and ghost buttons get `washStrong` while pressed; filled buttons drop to 80% opacity (or `scale(0.97)` once Reanimated presses are in place). No ripple colors of our own; Android's default ripple is fine on system controls.
- **Long press opens the same menu as web's ⋯ button**, in the same order, after 350ms and with a light haptic. A thread: Rename, Pin (Unpin), Archive (Unarchive), a separator, Delete (destructive, disabled while it runs). Rename asks for the new title with `promptText`.
- **Swipe actions** on list rows only when they repeat something in the long-press menu (a thread's Archive, swiping left). Never the only way to do something.
- **Pull to refresh** replaces web's refresh buttons on lists (threads, sandboxes, keys). Lists that keep themselves current (usage, running sandboxes) still refresh on focus, like web on coming back to the tab.

**Safe areas and layout**
- **Every screen respects the safe areas** (`useSafeAreaInsets` from `react-native-safe-area-context`): content never sits under the status bar, the notch, the Dynamic Island or the home indicator. `AppHeader` pads for the top and the drawer for both ends; a screen pads its own bottom (the composer, a list's end), and full-screen ones (sign-in, loaders) pad themselves.
- **Screen padding** is 24px on single-purpose screens (sign-in, empty states) and 16px on lists and settings. Content is capped at **380px** on auth screens and about **640px** on tablets, centered.
- **One column on phones.** On tablets, the threads list and a task can sit side by side, like web's sidebar.

**Keyboard and text input**
- **Fields are 16px text or larger**, 44px tall. Every field sets its keyboard and autofill: `keyboardType`, `autoComplete`, `textContentType` (`emailAddress`, `password`, `newPassword`, `oneTimeCode`), `returnKeyType`, and turns off `autoCapitalize` / `autoCorrect` for emails, keys, code and paths.
- **Codes use `number-pad` and `oneTimeCode`**, so iOS and Android offer the code from the message or email.
- **The keyboard never covers what's being typed:** a form is a `Page` (keyboard-controller's scroll view, with `keyboardShouldPersistTaps="handled"`, so a tap on a button doesn't just dismiss the keyboard).
- **Don't focus a field on arrival** if the keyboard would cover the screen's content. The exception is a screen that exists only to type one thing (entering a code).
- **The composer:** Return adds a line; the send button sends (a phone keyboard has no Shift+Enter). While the agent works and something's typed, **Send now** (muted text) sits left of it, as on the web. It stays above the keyboard, and the conversation scrolls under it.
- **Long text gets a screen of its own** (`openText` in `mobile/src/lib/textScreen.ts`): scripts, a whole .env file, text to type on the desktop. Nothing changes until its button is pressed, and closing it with changes asks first.
- **Leaving unsaved changes asks first** (`useLeaveGuard`), swipe back included.

**Confirming, errors and feedback**
- **Destructive confirms use the native alert** (`confirmDestructive` in `mobile/src/lib/feedback.ts`: `Alert.alert` with a `destructive` button named for what it does: Delete, Remove, Discard; the browser's confirm on web). No custom confirm dialogs.
- **Choices of three or more are an action sheet** (`showActions` in `mobile/src/components/Sheet.tsx`): our `BottomSheet` on every platform, with rows `ROW_HEIGHT + 4` tall, a 20px icon, and a hairline before the destructive row, which is `danger`. What's picked runs once the sheet has closed. **Equal choices** can be tiles instead (`tiles`): three to a row, 92px, 12px corners, `wash` with a hairline, a 24px icon over a 14px medium label, and a quiet 12.5px `note` under them. The task box's + is one: Camera, Photos, Files, with the limits as its note. **Asking for one line of text** (Rename) is `promptText`: `Alert.prompt` on iOS, a small centered dialog of ours elsewhere (16px corners, the field, Cancel and the action). That dialog needs `<SheetHost />`, mounted once in the root layout.
- **Errors show where they happened**: under the form or the field, in `danger`, 13.5px, `accessibilityRole="alert"`. A screen that can't load shows a centered title, the server's message or "Check your connection, then try again.", and **Try again** (see `mobile/src/app/(app)/_layout.tsx`).
- **Toasts are rare** and only for things that finished elsewhere ("Pushed to main"). They sit above the composer and the home indicator, never over them.
- **Haptics** (`haptics` in `mobile/src/lib/feedback.ts`: `press`, `select`, `success`, `error`; nothing on web) say what happened, quietly: `selectionAsync` when a picker's choice changes, `notificationAsync(Success)` when sign-in or a send succeeds, `notificationAsync(Error)` on a failure, a light impact when a long press opens its menu. Never on plain taps or scrolling.

**Loading and waiting**
- **The splash screen stays up until Clerk knows** whether someone is signed in (`mobile/src/app/_layout.tsx`), so the wrong screen never flashes. After 10 seconds without an answer it gives way to **Couldn't connect** and **Try again**. It's the New task screen's sticker, 104px wide, on the app's background (`#ffffff`, `#111113` in dark).
- **The app icon** is the statue on white, filling the square from its bottom edge, redrawn sharp from `web/public/logo.png`; on `#111113` for iOS's dark icons and in grays for tinted ones, and cut out on white for Android's. It has the logo's outline: black on white, white on the dark and tinted ones (22px of 1024), running off the bottom edge with the statue.
- **Full-screen loading is web's coin** (`web/public/coin.webp` and `coin-back.webp`) turning on its vertical axis, 2.4s, still with Reduce Motion, with no text. Until it's ported, `mobile/src/components/Loader.tsx` shows a small `fgSubtle` spinner, with a short line under it only where it helps ("Signing you in…").
- **Lists load as skeletons**, not spinners: rows shaped like the real ones, in 14% of the text color, pulsing together.
- **An agent at work shows three bouncing dots**, as on web. A button that's working swaps its label for a spinner of the label's color, at the same size.
- **Every list has an empty state:** an icon in `fgSubtle` with no tile, a 13.5px medium title in `fgMuted`, and a 12.5px `fgFaint` line, centered ("No threads yet" / "Start one with New task").

**Selecting text**
- Only content can be selected (`selectable` on chat, code, keys and paths). Buttons, labels, rows and headers can't.

**Dark mode**
- The app follows the system's light or dark setting (`useColorScheme`) unless Settings → Appearance says Light or Dark (`useAppearance` in `mobile/src/lib/prefs.ts`, kept on the phone, also after signing out; it goes through `Appearance.setColorScheme`, so alerts and the keyboard follow). Every color has both values in `theme.ts`. The status bar follows with `style="auto"`. The navigation theme's colors are set from the same tokens, so native headers and the screens behind them match.
- **Web's color themes** are the phone's too (`mobile/src/lib/colorThemes.ts`, a copy: `web/test/colorThemes.test.ts` fails if the two differ): five colors per mode, everything else mixed from them in web's proportions, and `useColors` gives the picked theme's. So **never write a color in a component**: it wouldn't follow the theme. The terminal takes the theme's background and text. Web's brand color picker comes later.

**The web build**
- The browser build (react-native-web, `localhost:8081`) is for **trying the app without a phone**, nothing more. Don't design for it. Native-only pieces (Liquid Glass, SF Symbols, `@expo/ui`, alerts) may look different or not show there. The one rule it adds: something the user must see can't rely on `Alert` alone, because React Native Web has none (see `mobile/src/lib/authNotice.ts`).


### 5.2 Screens

**Sign-in** (`mobile/src/app/sign-in.tsx`, as built)
- Centered in the screen, at most 380px wide, 24px from the edges. Web's sign-in page, adapted:
  - **The brand:** the logo (40px, 10px corners, hairline edge) with **Lunal** (22px semibold, −0.4 letter spacing) beside it on the logo's bottom edge, and under them the tagline "Run your coding agents in the cloud." in `fgMuted`, 14px.
  - **The step's title**, 17px semibold: Sign in, Create your account, Check your email, Reset your password, Choose a new password. A muted 14px line under it when there's something to say ("We sent a 6-digit code…").
  - Email, Password and the primary button (**Sign in** / **Create account**), then **Forgot password?** (sign-in only).
  - A hairline divider with "or" (12.5px `fgSubtle`), then **Continue with Apple**, **Continue with Google** and **Continue with GitHub**: secondary buttons with their 18px marks before the label (Google in its four colors, Apple and GitHub in the text color).
  - Last, "Don't have an account? Sign up" / "Already have an account? Sign in". Links are centered, 13.5px in `fgMuted` (`foreground` while pressed). Under it, 12.5px in `fgSubtle`: "By continuing you agree to the Terms and Privacy Policy.", both underlined and opening over the app.
  - The code step: one Code field (number pad, 6 digits, autofill from the email), **Verify**, then **Send a new code** and **Back**.
- No theme switch and no links bar (web's top-right Sponsors, Discord and GitHub icons): a phone has no room for them on this screen. They belong in Settings → About.
- Google and GitHub open the system browser (an auth session) and come back to `lunal://sso-callback`. Apple is iOS's own sheet (Face ID); on Android, web and in Expo Go it opens the browser like the others.

**Signed in, waiting for core** (`mobile/src/app/(app)/_layout.tsx`)
- The loader with "Signing you in…" while the profile loads. If core refuses the account (blocked or unverified), the app signs out and sign-in shows "Your account can't access this app." in red. If core can't be reached: the centered error with **Try again** (primary) and **Sign out** (ghost).

**The shell: a drawer, as web on a phone** (`mobile/src/app/(app)/_layout.tsx`, as built)
- **Navigation is web's sidebar as a drawer from the left**, not tabs: the same places in the same order, so someone who knows the web app knows this one. It's `drawerType: 'front'`, at most 300px or 85% of the width, on `sidebar`, over `scrim`; a swipe from the left edge (40px) opens it, a swipe back, a tap on the scrim or any navigation shuts it. Opening it refreshes the threads if they're more than 30s old.
- **The header** (`AppHeader`): 52px under the status bar, on `background`, no hairline. The menu button (44px, `line.3.horizontal` / `menu`) on the left, the title centered (17px semibold, with a 12.5px `fgSubtle` line under it where there is one, like a task's environment or repo). The right is empty (New task is in the drawer), except for a task's grid button. The New task screen has no title. Agents, Sandboxes and Environments opened **from Settings** are pushed screens with a back arrow (`app/settings/`), like everything else Settings opens; from the drawer they have the menu button.
- **The drawer** (`Sidebar`), top to bottom:
  - The brand row (52px): the 26px logo (6px corners) and **Lunal** (17px semibold).
  - **Search**: a 44px button (10px corners, `wash` fill, hairline, the search icon, "Search" in `fgSubtle`) that opens the Search screen. A button, not a field, as on web.
  - **New task**, a `ROW_HEIGHT` row (8px corners, 20px icon, 15px label), then **Environments**, **Agents** and **Sandboxes** side by side, 6px apart: 62px tiles (`wash`, a hairline, 10px corners), a 20px icon over an 11px label. The current page is `washStrong` with `foreground` text; the rest `fgMuted`.
  - **The threads**, the only part that scrolls: **Pinned**, then **Threads** by recency, running ones among them with their spinner; headings 12.5px semibold `fgMuted`, sticky on `sidebar`. 20 at a time, more as it reaches the end (a spinner under the last row). **Archived** (with its count, a chevron) after the last thread, once all are loaded, opening in place. Loading: skeleton rows. None: "No threads yet" / "Start one with New task". Failed: the message and **Refresh**. Pull to refresh.
  - **The account row** at the foot, above the home indicator: the avatar (30px, 7px corners), the name, a gear; it opens Settings.
- **A thread row** (`ThreadRow`) is two lines, as on web: the title (15px, a spinner before it while running) with the age (12.5px, tabular) or a pin at the right; under it the environment with the layers icon, or the repo with the GitHub mark (13px `fgSubtle`), and at the right of that line the sandbox provider's logo, then the agent's (14px, 10px apart; two or more agents are overlapping round tiles, as on web). The open thread is `washStrong`, 8px corners. A tap opens it; a long press opens its menu (5.1). 
- **Screens in the drawer:** New task (the logo centered, cut out with an outline like a sticker, black in light mode and white in dark, all the way round (the bottom edge is straight), 104px wide, no tile (`logo-sticker.webp`, `logo-sticker-dark.webp`), and 16px under it a 17px medium `fgMuted` line for the time of day ("Late night coding?", `useGreeting`): picked at random, short and a little playful, and the same until that part of the day is over, the task box at the bottom: the environment above it; in it a multiline field, one line tall until there's more, its placeholder short enough for that line, and a row with +, the sandbox (its provider's mark and the size, or the system if not Linux), the agent (its mark and the model), neither with its name, and a round send button, the two chips scrolling sideways if they don't fit; under it the branch on the left, access and the usage gauge on the right), a task (the header with just the title, its chats as tabs under it, even with only one, and + after them for another (no + when it's archived; hold a tab to close it, never the last), the conversation, the task box), Search (threads by title at once, then by what was said in them, from the server), Environments (a card with a row each: a 32px layers tile, the name, the repos), Agents and Sandboxes (plain rows, no buttons in them: **Connected** first, each with one line on how it's doing (a key that stopped working in `danger`, else its key, what's running and its tightest limit) and a chevron to its own screen; then **More agents** / **More providers**, with a + that opens the connect form. Sandboxes has two tabs, **Providers** and **Sandbox** (no count): the second has the running ones, where a tap opens the task and ⋯ or a long press has Open task and Terminate, then **When idle**, two rows that open a sheet of times, with Other… to type one), Settings (the profile, then cards: Tasks, Connected, App, Support, then **Sign out**, a `danger` button).
- **Settings** (`app/(app)/settings.tsx`): the avatar, name and email, then a card per group. **A row is one line**: a 32px icon tile (`wash`, `fgMuted`), the name, and at the right what it's on now, so nothing needs a sentence under it; what's wrong is said there in `danger` ("Reconnect", "Needs a new key").
  - **Tasks:** New tasks (the model they start with), Access. **Connections:** GitHub (your @name), Agents and Sandboxes (the marks of those connected, four at most, then "+2"), Environments (how many). **App:** Appearance (the mode, and the theme when it isn't Lunal), and Plan only where the server takes payments (a tap opens the plan's sheet when it can be bought in the app and they don't have it). **Help:** Send feedback, Report a bug, and under them four boxes side by side (68px, 12px corners): Email, Discord, X, GitHub.
  - **Appearance** (`app/settings/appearance.tsx`): Mode (System, Light, Dark) and Theme, each a grid of tiles three across, web's own little windows (3:2, 8px corners) in the theme's colors, with a 1.5px `brand` ring on the chosen one and its name under it. It applies at once, so there's nothing to save. A theme with no light version says "Dark only" in light mode.
  - **Privacy Policy** and **Terms of Service** end the Help card.
  - **Sign out** is a `danger` button and asks first; under it **Delete account**, a `ghost` button, asks too, naming what goes (tasks, environments, keys, saved work, sandboxes, the plan); someone who signs in with Apple then gets Apple's own sheet, and closing it keeps the account. The version is a faint line under it. Pulling down refreshes all of it.
  - **The plan** (`app/plan.tsx`, a sheet titled Self-host, sold by the App Store or Google Play: `lib/store.ts`): web's Self-host card (`brandSoft`, a `brandEdge` ring, 18px corners: a brand crown and the name, a **One-time** pill, the crossed-out price (19px, `fgSubtle`) with a success **N% off** pill, under them the store's own at 42px bold with "once", web's line about the launch price, then under a hairline web's list of what it gives with `brand` checks; the crossed-out price is web's, from the admin dashboard, or as much more in the store's currency), then **Get Self-host** (filled `brand` with dark text and a crown, as on web), **Use a coupon code** (Apple's own sheet, as apps may not ask for a code themselves; on Android, Google Play's page for one) and **Restore purchase** side by side (ghost, small), and Terms · Privacy Policy, 12.5px. The store's sheet takes the payment; the plan's sheet closes itself once the plan is there. Starting a task, or sending a follow-up, without the plan opens it, with a loader while the store answers (8 seconds at most, then "Not available now"). Where it can't be bought (the web build, Expo Go, a server that doesn't sell it), a dialog says the account needs a plan, and nothing says where to get one.
  - **New tasks** (`app/defaults.tsx`): a card for the agent (Coding agent, Model, Effort), one for the sandbox (Provider, Machine size), then the branch prefix. With none connected, the card is one row that leads to connecting it.
- **An agent's or a provider's screen** (`app/connector.tsx`, pushed): its mark and what it is, a card with its keys (the state's dot, the name, the key's last characters, ⋯ for Check, Show, Replace and Remove; under it the plan and its usage bars, or what's wrong with a **Replace key** button), **Add another key**, and its website.
- **Notifications:** when an agent finishes while the app isn't on screen: "Claude Code finished" (or "couldn’t finish"), with the thread's title under it, and the tab's after a · for any but the first. None for a run they stopped. A tap opens that thread on that tab; a newer one replaces the older one of the same tab. The system asks to allow them after the first message is sent, never at launch.
- **On tablets** (later) the drawer can stay open beside the screen (`drawerType: 'permanent'` past about 768px), like web's sidebar.
- **A task's other views** open from the header's grid button: a sheet of boxes, three to a row (New chat, Changes with the branch icon, Files, Terminal, Browser, Desktop, then its pull requests across the last row, their icon `success`), dimmed with a note under them while there's no sandbox. Each is a pushed screen, not side by side:
  - **Changes:** web's Source Control panel, edge to edge, sized for a thumb (38px lines). Per repo a fold ("Changes", or its name with several) with Pull, the graph, Commit, Refresh and ⋯ (web's menu as pages of one sheet, View as list or tree, Sort by and Git Output too). Then the message on a wash, and the blue `#0078d4` button: **Commit** with a chevron for Amend, & Push and & Sync, or **Sync Changes 1↓ 2↑** / **Publish Branch** when there's nothing to commit. Then Staged Changes and Changes: a count and what's done to all of them, then a line per file with web's file icon, its name in git's color, its folder faint, discard and + or − (moved at once), and git's letter. A tap shows the diff, a long press has the rest. Last the **Graph**: blue until pushed, then purple, refs as pills; a tap on a commit shows who and when. The pull request is in the bar. While the agent works only looking is possible, and the message says so.
  - **A diff** is one column: removed lines on `dangerSoft`, added ones on `successSoft`, wrapped, with three lines around each change; a tap on "N unchanged lines" shows the whole file.
  - **Files:** one folder a screen, so back is a swipe, with one search for names and contents. Files and folders have web's icons. Changed files take their git color; a folder with changes in it has a `warning` dot. New is the + in the header; Rename, Delete and Copy path are on a long press.
  - **A file:** its code with numbers and light coloring (comments `fgSubtle`, strings `success`, numbers `warning`, keywords `info`), **Edit** in the header; Preview / Code for Markdown and SVG; pictures zoom.
  - **Terminal:** xterm.js in a web view, one shell at a time, tabs over it, and a row of the keys a phone lacks over the keyboard (esc, tab, ctrl for the next key, arrows that repeat while held). They scroll sideways; the key that hides or shows the keyboard stays at the right, behind a hairline.
  - **Browser:** the address on top, in a 46px box with 13px corners on `wash` and a hairline: the page's own icon (the globe without one), the host bright and the path dimmed until you tap in, Reload at its end (Stop while loading), and web's `info` bar sweeping along the edge while something loads. Tapped, it has Clear and **Cancel**, and the page is covered by **Recent** and **Usual ports**, narrowed as you type; given up, the address goes back to what it was. At the bottom, where a thumb is: Back, Forward, DevTools, Open outside, and **Tabs**, a rounded square with how many there are (held: New tab, Close tab). Tabs shows them as cards two to a row (icon, title, address, close; the open one outlined in `foreground`) over Close all, + and Done. They're kept on the phone; the last four used keep their page, the rest load again. A link that asks for a window opens a tab. A new tab lists the same addresses, and the Terminal for when there's no server yet. **DevTools** is web's, under the page behind a 20px grip that sizes it (60% at first, kept on the phone), on Console the first time; typing in it moves it over the keyboard and puts the bottom bar away. A page that fails, or a port nothing answers on: the globe, a title, a line and a small button (Try again, Terminal); a silent port opens by itself once it answers. No device sizes: the phone is one.
  - **Desktop:** scaled to the phone, under the Browser's bar: a status dot with its word, then, while it's on, Zoom and move, Paste (the phone's clipboard, typed where the cursor is), Full screen, and Reconnect and the power button (red while on). A finger is the mouse (tap, hold for a right click, two fingers to scroll), told once in a pill over the picture. **Zoom and move** goes straight to 2× and takes the touches: pinch, drag, double tap, with **Fit** and **Done** in the pill; Done keeps the size and gives the touches back. **Full screen** lays it along the phone, held sideways, with nothing around it but round 44px buttons beside the picture (leave, zoom, fit). Under it the Terminal's key bar (`KeyBar`), its keyboard key opening a field right over the keyboard: Return types what's in it, or presses Return when it's empty, as Delete does.
  - Everything that changes files waits while the agent works (`isLocked`), and says so.
- **Hide keyboard** (`HideKeyboard`) shows only while the keyboard is up, over the task box at the right, never in it: on New task in the environment's row, in a task floating over the end of the conversation (a 38px `surface` round with a hairline, like "scroll to the latest").
- **What the agent is waiting on** (`RequestCard`) sits right over the task box, with its corners (18px) and 12px inside. At the top a 34px `warningSoft` tile with a `warning` icon for the kind (terminal, pencil, tools, hand, question), the question (15.5px semibold), why under it, and "+2" at the right when more wait. Then the exact command or file, mono on `wash`, scrolling past 160px. Then **Deny**, **Always allow** and **Allow** in one row across the card, 44px, the first two `soft` (a `washStrong` fill), Allow primary; while one is sent the others wait. Choices are `wash` boxes 6px apart, with a chevron, or a circle to check when several can be picked and **Send** under them. **While a message is typed in the task box it folds to one row** (the tile, the question, the command on one line, **Review** or **Answer**), as both don't fit over the keyboard; a tap puts the keyboard away and opens it again. Nothing is allowed from the folded row, where the command is cut off.
- **Pickers** (Harness, Model, Effort, Sandbox, Environment, Size, Access) are one sheet (`usePicker`, `mobile/src/app/picker.tsx`) as tall as its choices, with a page per setting, a search field at the top past 8 choices (12px under the title's row), the current choice checked, and Connected first, then "Connect …" faded, as on web. Picking closes the sheet (Model leads to Effort, as on web).
- **Onboarding** is one flow in two halves with sign-in between them, under one bar (`components/onboarding/Frame.tsx`): a 132×4 track in the middle of a 52px header, filling across every page of both halves, with Back at its left and, after sign-in, a × at its right. Titles are centered, 26px semibold (−0.6), over a 15px `fgMuted` line. At the bottom the primary button, then room for one `ghost` under it that's always kept, so the primary never moves. Content is at most 480px wide.
  - **The intro** (`Intro.tsx`), once per phone, before sign-in: four pages to swipe or Continue through. **Welcome to Lunal** (also **I already have an account**, straight to Sign in), **What do you want done?** (two-column tiles, 122px, 18px corners: the icon in a 44px `wash` tile, a 22px ring at the right, a 16px semibold label at the bottom; picked: `brandSoft`, a `brand` edge, icon tile and check; as many as you like, or none), **Just say what you want** and **Read it, then ship it**, whose button is **Get started** (to Create your account). The first goal picked decides the task, thread and diff the pictures show (`lib/goals.ts`).
  - **Its pictures** (`Art.tsx`) are the app's own pieces drawn live, never screenshots, so they follow the theme. Past the first, they're on **an iPhone** (`Phone.tsx`, drawn like the App Store screenshots' one: a metal edge, a black bezel, the Dynamic Island with its lens, the side buttons), as much of it as there's room for, its top or its bottom, the rest fading into the page. Its body and the lock screen's wallpaper are the only colors that don't come from the theme. In order: the sticker with agents' marks slowly circling it; New task, where a prompt types and sends itself and becomes a thread; a file's diff, with **Open pull request** as a small pill (38px) floating over the phone's end, which becomes the pull request in a wider one. Each plays once when its page is first seen (420ms fade and rise on web's curve), is hidden from screen readers, shrinks to the room there is, and with Reduce Motion is simply there.
  - **After sign-in** (`app/onboarding.tsx`, full screen, fading in): web's steps (section 0) in fewer words: **the line under a title, and under an agent or a sandbox, fits on one line** (`lib/shortLines.ts` has theirs). **Where did you hear about Lunal?** starts with nothing picked, and Continue waits for a pick. Each connecting step has its marks over the title (Lunal and GitHub joined by dots, a green check once connected; three tilted tiles). Agents and sandboxes list the three most picked and what's connected, then **Show all**. Web's two tiles are two compact rows in a card here, each with a line that fits on one line (also at 360px) and a small secondary button, all of a card's the same width (`minWidth`): neither choice is primary. **What will agents build?** (`components/onboarding/GithubStep.tsx`): **Your GitHub** ("Use your own repos.", **Connect**; **Choose** or **Reconnect** when that's what's left) and **Without GitHub** ("In an empty project.", a folder tile, **Start**), which makes the empty project, moves on, and drops the step on where tasks start, as on web. Once connected it's **GitHub is connected**: the account's picture, @login over "All repos", "Picked repos" or "Repos from 3 accounts", **Change**, and a ⋯ with a red **Disconnect** that asks first (`useGithubMenu`, the GitHub page's too). **Where do tasks start?** (`StartFrom.tsx`): **One of your repos** (**Pick**, a sheet of your repos whose last row, **Several repos, scripts or variables**, is the environment's form; **Connect** while GitHub isn't) and **An empty project** (**Start**); either makes the environment and moves on. Continue is always on there: with nothing picked it starts in an empty project. Once there are environments they're listed, each with a green check and a ⋯ with a red **Delete** that asks first, then **Another repo** and, while there's none, **Empty project**. The other steps that connect something can wait (**Do this later**): New task opens the first that's missing, or GitHub's when the environment picked has repos and GitHub was skipped. An environment is never missing: without any, New task's reads **Empty project**, and sending makes it. Empty projects are web's elsewhere too: in New task's Environment picker, on an environment's page (a repo is optional: with none picked, or a row left blank, it can be created and saved), and in Changes, where Pull and Publish Branch are hidden until there's a remote. Then two pages with a picture over the title: on phones that can still be asked, **It works while you’re away** (the iPhone's lock screen, where three notifications land one on top of the other; **Turn on notifications**, **Not now**), the only page about notifications; and **Join the community** (the repo's page on the iPhone: the sticker standing on the lock screen's wallpaper, the repo's name and line, and its Star button, which turns GitHub's gold (`#e3b341`) with "Thank you!" once pressed; gold stars in front of the phone twinkle, and jump then; under the title a card (`Community.tsx`) with **Join the Discord** and **Follow Lunal**, X, LinkedIn, Instagram and Facebook as marks in their colors, 44px each to touch, opening in their own app if it's there; **Star on GitHub**, **Not now**). Last the **plan** (no title or logo: the plan's card in the middle, the coupon and Restore on one line under it; **Get Self-host**, **Not now**; its parts are `components/Plan.tsx`, shared with the plan's own sheet), **never for an account that has it already**, bought here or on the web, nor where it can't be bought. Reopened by an account that finished before, it's only the four steps that connect something.
  - **Try onboarding** (Settings → Testing, only in development builds and for admins) opens all of it, intro first and every page shown, without saving any of it as the account's onboarding.


### 5.3 The look in one paragraph

Web's look on a phone. Calm, neutral and precise: almost everything is grayscale, near-black ink on white (or soft white on near-black), with color only for meaning and the brand's raspberry for what's yours. Type is Inter, a size up from web: 15px for body and buttons, 13–13.5px for labels and secondary lines, 17px for titles. Edges are one-device-pixel hairlines (`StyleSheet.hairlineWidth`, web's 0.5px on a retina screen), never thicker. Corners are a little tight and nest. Controls are 44px tall. Motion uses web's one soft curve, but mostly comes from the platform: pushes, sheets, swipes. Every color has a dark value.


### 5.4 Tokens

#### 5.4.1 Color (`theme.ts`, same values as web's `index.css`)

| Key | Light | Dark | Use |
|---|---|---|---|
| `background` | `#ffffff` | `#111113` | Screens |
| `surface` | `#ffffff` | `#19191b` | Cards, sheets, secondary buttons |
| `foreground` | `#171717` | `#ededed` | Titles, primary text, the primary button's fill |
| `fgMuted` | `#737373` | `#a1a1a6` | Secondary text, labels, links |
| `fgSubtle` | `#8f8f8f` | `#8b8b92` | Icons, hints, "or" |
| `fgFaint` | `#b5b5b5` | `#5c5c63` | Placeholders, disabled hints |
| `border` | `#e6e6e8` | `#2a2a2e` | Hairlines |
| `wash` | `rgba(0,0,0,.04)` | `rgba(255,255,255,.05)` | Fields, chips, code, tracks |
| `washStrong` | `rgba(0,0,0,.07)` | `rgba(255,255,255,.09)` | Pressed rows, chosen rows, the Beta pill |
| `accent` | `#4fb0fe` | `#4fb0fe` | Links, focus |
| `brand` / `onBrand` | `#e14b7d` / `#ffffff` | same | Yours / chosen, brand buttons |
| `danger` | `#c4320a` | `#ff8a7a` | Errors, destructive actions |
| `dangerSoft` | `#fdecea` | `rgba(255,107,95,.16)` | Behind danger text |
| `borderStrong` | `#d4d4d8` | `#3a3a40` | Stronger edges |
| `borderFocus` | `#b4b4bb` | `#4e4e55` | A focused field's edge |
| `sidebar` | `#f7f7f8` | `#0c0c0d` | The drawer |
| `scrim` | `rgba(0,0,0,.18)` | `rgba(0,0,0,.5)` | Behind the drawer, sheets and dialogs |

Also `success`, `warning`, `info` and their `Soft` fills (status, diffs, git letters), `brandSoft` / `brandEdge` (your own messages), `tray` (behind the task box) and `text` (the agent's prose), all from `web/src/index.css`.

Soft status is always **a tinted fill with darker text of the same hue**, never white text on a saturated color.

#### 5.4.2 Typography

- **Font: Inter**, as on web, in 400, 400 italic, 500 and 600 (`@expo-google-fonts/inter`, loaded in the root layout as one family, `sansFont`, so `fontWeight` picks the face; the splash screen waits for it). React Native has no default font to set, so **text always goes through our `Text` and `TextInput`** (`mobile/src/components/Text.tsx`), never react-native's own; text inside text keeps its parent's font. What the system draws (alerts, the share sheet, the keyboard) stays in the system font. Mono (code, keys, branches, paths): `Menlo` on iOS, `monospace` on Android.
- **Weights:** 500 for labels, buttons and badges; 400 for body; 600 for titles and the wordmark. No 700.
- **Scale** (a step up from web, since a phone is held closer but its text must read at arm's length):

| Size | Use |
|---|---|
| 11px | Badges (Beta) |
| 12.5px | Hints, counts, captions, the "or" divider |
| 13px | Field labels, a row's description |
| 13.5px | Links under a form, errors, secondary lines |
| 14px | Taglines, body in cards, a thread's environment line |
| 15px | Buttons, list row titles, body |
| 16px | Text in fields |
| 17px | Screen and step titles, error titles |
| 20px | A profile's name |
| 22px | The wordmark |

- **Dynamic Type stays on** (`allowFontScaling` is the default). Layouts must still work at the largest sizes: rows grow taller, text wraps instead of clipping. Dense UI where a larger size can't fit (chips, badges) caps it with `maxFontSizeMultiplier={1.3}`.
- **Numbers that change** (timers, counts, usage percents) use `fontVariant: ['tabular-nums']`, so rows never jitter.
- Titles use slightly tight letter spacing (−0.2 to −0.4); everything else 0. One-line text truncates with `numberOfLines={1}` and shows in full in its detail view.

#### 5.4.3 Radius

| Use | Radius |
|---|---|
| Chips, inline code | 5–6px |
| Drawer rows (pages, threads, account) when highlighted | 8px (web's sidebar rows are 6px at 32px; these are 44–48px) |
| Buttons and fields (44px tall) | 10px |
| Logo tiles (40px) | 10px |
| Cards, settings groups | 12px |
| Floating panels drawn by us | 16px |
| Sheets | 16, top corners only |
| Alerts, menus | the system's |
| Pills, badges, switches | 999 |

Nested corners stay concentric (outer = inner + padding), as on web. Avatars are rounded squares (7px at 30px, scaling with the size), not circles, like the web sidebar's.

#### 5.4.4 Edges and shadows

- **Edges are `StyleSheet.hairlineWidth` borders** in `border`: one device pixel, which is web's 0.5px on a retina screen. Never 1px or thicker; only a chosen tile's brand ring is thicker (1.5px).
- **Shadows** use the `boxShadow` style (React Native's new architecture, which this app runs), with web's values in light mode: a card is `0 1px 2px rgba(0,0,0,0.04)` on top of its hairline; floating panels use web's popover shadow. **In dark mode there are no drop shadows**, only the hairline, as on web.
- No blur except Liquid Glass (5.1).

#### 5.4.5 Sizes and spacing

- **Controls are 44px tall:** buttons, fields, search fields. A compact button inside a row is 32px tall with `hitSlop` to 44. Icon-only buttons are a 44px square (the icon 20–22px).
- **Rows are at least `ROW_HEIGHT`** (44 on iOS, 48 on Android; a title and a line under it: about 56). Sheet rows: `ROW_HEIGHT + 4` for actions, `+ 6` for choices, 4px apart (`SHEET_GAP`) so a pressed row never touches the picked one. A choice with a hint keeps the check's room, so the hints line up.
- **Icons:** 18px in buttons (8px before the label), 20–22px for icon buttons and in rows, 14–16px beside small text. SF Symbols at the text's weight.
- **Spacing:** a 4px rhythm with half steps (6, 10, 14). Gaps: 6px from a field's label to the field, 12px between fields and buttons in a form, 16px between a form's blocks, 8px from a section title to its card, 24–32px between sections. Card padding 16px.

#### 5.4.6 Motion

- **Mostly native:** stack pushes, swipe back and the drawer use the platform's own animations. Don't replace them. `BottomSheet` has its own: web's curve, 280ms in, 240ms to a new height, 200ms out.
- **Our own animations** (Reanimated 4) use web's curve, `Easing.bezier(0.22, 1, 0.36, 1)`, and its durations: 120–160ms for presses and colors, 200–260ms for things appearing, 320–480ms for layout.
- **Web's signature motions, on a phone:** the blur-in swap becomes **fade and rise without the blur** (opacity 0 and `translateY` a quarter of the height, then normal; blur is costly on a phone); checks still draw themselves (`react-native-svg` stroke dash); the live dot still pulses; an error still nudges (−3px, +2px, 320ms); collapses animate height and opacity together.
- **Reduce Motion is respected** (`useReducedMotion()` from Reanimated): movement becomes a plain fade or nothing. The loader's coin keeps turning, as on web.

#### 5.4.7 Accessibility

- Every pressable sets `accessibilityRole` (`button`, `link`, `tab`, `switch`…), and `accessibilityState` for `disabled`, `busy`, `selected` or `checked`. Icon-only buttons have an `accessibilityLabel`. Decorative icons are hidden from screen readers.
- Errors and notices that appear use `accessibilityRole="alert"`, so VoiceOver and TalkBack read them.
- Disabled is `opacity: 0.55`, with no separate gray palette, as on web.
- Text meets contrast in both modes: `fgFaint` is only for placeholders and disabled hints, never for something that must be read.
- Test with VoiceOver, TalkBack, the largest Dynamic Type size, Reduce Motion and Reduce Transparency before a screen ships.


### 5.5 Components (`mobile/src/components/`)

- **`Button`**: 44px tall, 10px corners, a 15px medium label, an optional 18px icon 8px before it. `primary` is a `foreground` fill with `background` text: dark on light, a light pill in dark mode, like web's primary. `secondary` is `surface` with a hairline. `ghost` has no fill. Pressed: 80% opacity. Disabled: 55%. `loading` shows a spinner in the label's color at the same size. Add `danger` (`danger` text on `dangerSoft`) and `brand` (`brand` fill, `onBrand` text) the same way when needed.
- **`TextField`**: the label above (13px medium, `fgMuted`), then a 44px field with 10px corners, a `wash` fill and a hairline edge. Placeholders in `fgFaint`. No auto-capitalize or autocorrect by default. Focused: the edge turns `borderFocus` (no blue ring, as web's address field). Its text is 16px.
- **`Loader`**: centered on `background`, a small `fgSubtle` spinner and an optional 14px `fgMuted` line. Becomes the coin (5.1).
- **`Icon`**: an SF Symbol on iOS, a Material Symbol elsewhere (`ios` and `md` names), 20px by default, in the color passed.
- **`AppHeader`** and **`Sidebar`**: the header and the drawer (5.2). **`ThreadRow`**: a thread in the drawer and in Search.
- **`BottomSheet`**: every sheet from the bottom (pickers, action lists, usage): `surface`, 16px top corners, a grabber, a 17px title with an optional back arrow, over the scrim. As tall as its contents, or `height` (up to 1 a share of the screen, more is points), never past the top of the screen. A swipe down, a tap outside or Android's back shuts it, and it makes room for the keyboard. It's what a route draws, with `options={bottomSheet}` in the root layout. What may not fit goes in `SheetList` or `SheetScroll`, so that a drag from its top moves the sheet. `useSheet().close(after)` shuts it, then does `after`.
- **`Sheet`**: `showActions` and `promptText` (5.1).
- **`EmptyState`**: the centered empty or error look (5.1), with an optional button.
- **`Card`**: `Section` (a 13px `fgMuted` title over a card, a note under it, an action at its right, a 12.5px `footer` under the card for what explains the whole group), `Row` (title, description, a value or chevron, hairlines between; a button of its own goes in `action`, beside what the row opens, never inside it) and `Tile` (a 32px `wash` square for a row's icon).
- **`Page`**: a scrolling page of cards and fields, 16px from the edges, that keeps the field being typed in above the keyboard. **`SaveBar`**: "Unsaved changes" with Discard and Save, floating at its end.
- **`Picker`** (`usePicker`), **`PickField`**, **`Segmented`**, **`Chip`** (32px, 13.5px text; `small` inside the task box: 28px, 12.5px, a 13px mark), **`IconButton`** (36px, 44 to touch), **`LoadFailed`** (what couldn't load, why, Try again), **`Limits`** and **`UsageGauge`** (an agent's usage), **`Motion`** (skeletons, the dots).
- **`tasks/`**: `Conversation`, `TimelineRow` (a run's steps), `Markdown`, `Composer`, `RequestCard`, `Code` (a line of code), `WithSandbox` (a task's screens that need its sandbox).
- **`BrandIcons`**: `GoogleIcon` (four colors), `AppleIcon` and `GitHubIcon` (the text color, passed as `color`), web's `FcGoogle`, `FaApple` and `FaGithub` paths, 18px by default. Agent and sandbox marks are `Logo`, drawn from `marks.json`, with web's per-mode shade rules.


### 5.6 Speed

- **Show what's known at once.** The lists (threads, environments, keys, settings) are kept on the phone and drawn on the first frame, then refreshed (`lib/queryCache.ts`). Changes show at once and are put back if the server refuses.
- **Anything that can be long is virtual** (`FlashList`): conversations, files, diffs, search results. Lines of code are colored as they come into view.
- **A streaming reply draws once a frame at most** (`lib/liveRun.ts`), and only its last paragraph is parsed again. Nothing is drawn in the background.
- **Typing stays on the phone.** Searches wait for a pause; long text lives in the system's field, not in React state.
- **Animate on the UI thread** (Reanimated, keyboard-controller), never with state on every frame.
- **The terminal's page is generated:** after changing `mobile/scripts/terminal-page.js` or updating xterm, run `node scripts/build-terminal.mjs` in `mobile`.


### 5.7 Checklist when building a screen

- Native piece first (stack, drawer, alert); draw our own only for Lunal's controls and sheets (`BottomSheet`).
- Grayscale first; color only for meaning; brand for "yours / chosen".
- Safe areas on every screen; 16–24px from the edges; capped width on tablets.
- 44pt / 48dp hit targets; nothing hover-only; a pressed state on everything that can be pressed.
- Hairline edges (`StyleSheet.hairlineWidth`), 10px corners on controls and 12px on cards, concentric nesting.
- Inter, through our `Text` and `TextInput`; 15px body, 16px in fields, 17px titles; weights 400 / 500 / 600; tabular numbers where they change; works at the largest Dynamic Type.
- Fields set their keyboard and autofill; the keyboard never covers the field; no autofocus that hides the screen.
- Loading is the splash, the coin, skeletons or a button's spinner; every list has an empty and an error state.
- Native animations; ours on web's curve; Reduce Motion and Reduce Transparency respected.
- Roles, labels and states for screen readers; errors announced.
- Both color modes checked, on iOS and Android.
