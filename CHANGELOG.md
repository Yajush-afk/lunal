# Changelog

All notable changes to Lunal are documented here. Versions follow [Semantic Versioning](https://semver.org).

Each product has its own version and tag: `web-vX.Y.Z` (web app + core) and `cli-vX.Y.Z` (npm `lunal-cli`).

The landing page's changelog (`/changelog`) is built from this file: each release is a `## web 0.1.0 - YYYY-MM-DD` (or `cli`) heading, an optional paragraph, then `- ` bullets.

## web 0.1.0-beta.35 - 2026-12-25

- The Desktop view is smoother and uses less data: up to 60 frames a second, sent as video where the sandbox and your browser can.
- The Desktop view and terminals connect straight to the sandbox on more providers, instead of going through Lunal's server.
- Windows desktops open in the provider's viewer and move to Lunal's own once it's ready. The page says how it's connected and how the setup is going.
- Using the Desktop view keeps its sandbox awake, and a big paste no longer disconnects it.
- Searching old threads for a word in a message is faster on large histories.
- Filter the sidebar's threads by environment, with a clearer By environment view.
- Self-hosted Postgres on localhost can use more than one connection. The built-in development database still uses one.
- Pick the region your Vercel and Modal sandboxes start in.
- Lunal no longer limits how many sandboxes run at once. Only your provider's limit applies.
- Cleaning up old snapshots takes fewer requests to R2.
- Task pages stay quick while an agent types, on web and mobile.
- Large file transfers no longer drop the sandbox's connection.
- Previews follow relative redirects to the right page.
- Replace All keeps a reference to a missing capture group as it was typed.
- Attachments with an invalid file type are refused instead of failing later.
- Instabox snapshots are ready to use as soon as they're saved, and Blaxel sandboxes are kept awake more reliably.

## web 0.1.0-beta.34 - 2026-12-25

- The sidebar can filter threads by environment: pick one or more from the filter button beside Threads. Grouped by environment, it's easier to read, with the environment you used last on top.
- In a preview, a redirect like `?saved=1` keeps you on the current page instead of sending you back to the site’s root.
- On sandboxes without curl, a snapshot file that’s too large to transfer now gives a size error instead of dropping the sandbox connection.
- In Replace All, `$1` and `$2` stay as typed when the regular expression has no capture groups. They used to insert the match position or the whole file.
- Windows sandboxes on Instabox work: they start, and Claude Code runs in them.
- The Desktop view shows a Windows or Mac sandbox's own screen, to watch and use. Windows starts with a plain background and no effects, so it lags less.
- Previews and the Desktop view use less bandwidth between the sandbox and server. A large WebSocket message only closes the affected preview.
- Lunal is easier to use on a phone: every settings page fits, with shorter text, full-width fields and bigger buttons, and the new task page fills the screen.
- Settings → Plan is tidier, and the student form is easier to fill in.
- Long chats on web and mobile redraw less often while an agent types.
- Signing out, or deleting your account, takes you to the website.
- Blaxel sandboxes stay awake for as long as they were last asked to.
- Slack tasks can include permitted thread messages and files you select, with a private review when context is missing.
- Slack task owners can follow up, stop the current run, mute updates, or disconnect from the task’s status card.
- Previews preserve the original size of cached pages and return exactly the bytes requested for part of a page.

## web 0.1.0-beta.33 - 2026-12-24

- Students have their own page at lunal.cloud/students. Its button takes you through sign-in and on to verifying.
- The student form sits beside the Self-host plan in Settings → Plan, with a link to it in the sidebar.
- Santa's gift is now 75% off Furlo.

## web 0.1.0-beta.32 - 2026-12-24

- Sign in with Apple, next to Google and GitHub.
- Students get the Self-host plan free for a year. Verify your school email, or upload a student ID or enrollment letter, in Settings → Plan.

## web 0.1.0-beta.31 - 2026-12-23

- Christmas now shows on everyone's new task page, also if you had picked another background. Pick yours again in Settings → Appearance → Background and it stays.

## web 0.1.0-beta.30 - 2026-12-23

- It's Christmas on the new task page. Snow falls and settles on the task box, and Santa lands on it with his sleigh.
- Pick Santa up and drop him down the chimney: he leaves you a gift to open.
- It's the background for the season unless you've picked your own. Change it in Settings → Appearance → Background, where it's called Christmas.

## web 0.1.0-beta.29 - 2026-12-23

- New Claude Code models show in the picker right away. Before, an account that had used an older Claude Code kept seeing its old list. Open chats move to the new version with your next message.
- Codex, OpenCode, Pi and Qwen, and Gemini and Kimi with an API key, are checked for new models once a day.
- Agents in a sandbox no longer stay on the version they were installed with: one that's over a week old is updated before your message runs. If that fails, the old one goes on working.

## web 0.1.0-beta.28 - 2026-12-23

- Claude Code has Opus 5.6 and Sonnet 5.6, with Opus 5.5 and Sonnet 5.5 still in the list. A sandbox with an older Claude Code updates it.
- Claude Code's models keep one order in the picker, and a Fable 5.2 choice is kept after the first task.
- Terminal text no longer turns to garbage when another terminal tab opens.

## web 0.1.0-beta.27 - 2026-12-22

- Expo's QR code opens on your phone. It now holds the sandbox's public link, so you scan it as usual, with no tunnel. Terminals opened before this need reopening. Anyone with the code can open that preview.
- Agents can get the public link to any port in their sandbox, for your phone, a webhook or a mobile app's API.
- The sidebar can group threads by environment: pick it in Settings → Appearance. Drag the sidebar's edge to resize it.
- Threads show their sandbox and agent logos beside the title.
- Changed environment variables now reach start scripts, and terminals brought back in a new sandbox.

## web 0.1.0-beta.26 - 2026-12-22

- Changes to an environment, or in Settings → General and Sandboxes → Settings, wait for you: a bar at the bottom of the page has Save changes and Discard. The browser asks before closing the tab while something isn't saved.
- An empty chat shows its agent's logo.

## web 0.1.0-beta.25 - 2026-12-22

- A task opens the way you left it: its view, chat, open files, browser pages, terminals and sidebar come back after switching tasks, a refresh, in a new tab or on another device.
- A terminal open in two windows no longer jumps between them. The older window says so, with Use it here to take it back.
- Changed environment variables reach running sandboxes with your next message. Only the .env files and variables that changed are touched, and the setup script doesn't run again for them.
- Your sandboxes, under Sandboxes → Settings, are listed by task and stay in step with the providers: one you delete or pause in a provider's dashboard changes here too. Terminate asks first.
- Environments, Agents and Sandboxes have a search field.
- Checking on a paused Superserve sandbox no longer wakes it.

## web 0.1.0-beta.24 - 2026-12-22

- Every agent can use your terminals and the desktop. It reads and types in the terminal tabs you have open, and starts, looks at, clicks and types on the same desktop you watch. When access asks first, typing and clicking ask, showing exactly what will be typed or where it will click. Looking never asks.
- Blaxel sandboxes start from Debian, so the desktop runs and pnpm is there. When one fails to start, the app says why.
- The sidebar loads threads as you scroll.
- The usage card scrolls when you have many keys, with Manage agents kept under them.
- Resizing the task sidebar follows the pointer at once.

## web 0.1.0-beta.23 - 2026-12-21

- Run a task on macOS or Windows: with Instabox as the sandbox, pick it in the new task's OS menu. Both need Instabox's Pro plan, and are locked on the free one.
- Hover a system in the OS menu to see the plan it needs and its price before you start, like a Mac's 24-hour minimum.

## web 0.1.0-beta.22 - 2026-12-21

- New sandbox provider: Instabox. Its sandboxes pause with their memory when idle and wake on the next command. Sizes your plan doesn't include are locked, and on the free plan 4 CPU / 8 GB is picked for you.
- OpenCode works with any OpenAI-compatible endpoint: connect it with a base URL, a key and a model.
- `/model`, `/effort`, `/agent`, `/sandbox` and `/access` open pickers over the task box.
- A connected key shows only the models its own account can use, and lists them before the first task. The generic "Default" model is gone.
- The sandbox and harness lists have a search field, and machine sizes show their short names (XS to XL).
- Agents no longer freeze in the middle of a task on Blaxel. The sandbox stays up until your idle time has passed.
- Daytona organizations with limited internet (Tiers 1 and 2) are told so before a sandbox is made, instead of the task failing with a download error.
- When threads can't load, the sidebar says why, with a Refresh button, and keeps trying by itself. A failed refresh no longer hides the threads already listed.
- The connect dialog's key link opens the page of the provider you picked.
- Security: each sandbox's access tokens can be revoked and its git token is limited to git, and secrets are removed from the server's logs.

## web 0.1.0-beta.21 - 2026-12-19

- Lunal works on phones and tablets. A task's header takes two rows where space is tight, with the title and repo on top and the views and tabs below, and the task box keeps its pickers on one line.
- On a phone, the files sidebar no longer reopens over the chat, the menu drawer closes with a swipe, and settings put wide controls under their text instead of squeezing it. On a tablet, the files sidebar slides in beside the page.
- On touch screens, fields no longer zoom the page, Enter adds a line (the send button sends), menus stay on screen with bigger rows, and actions that only showed on hover are always there.

## web 0.1.0-beta.20 - 2026-12-19

- Every agent's full model list shows on a new key, before its first task: Claude Code's (now with Fable 5.2), and Codex, Gemini, Copilot, Qwen and Kimi from the public models.dev catalog. New models appear without a release.
- When you add a key, Claude Code (API key), Gemini, Qwen and Kimi show only the models that key can use.

## web 0.1.0-beta.19 - 2026-12-19

- The desktop has Lunal's wallpaper and logo, opens at its home screen instead of a browser, and has a power button (with a confirm before it stops) and a paste dialog.
- Clearer empty screens with an icon in the editor, browser, desktop and the sidebar's Files, Changes, Search and Terminal, and in the thread list; threads show a skeleton while they load.
- The task sidebar has a refresh button that reloads the open tab.
- The browser's Open in a new tab button is always there, and its address field has no blue ring.
- Support has a Discord link.

## web 0.1.0-beta.18 - 2026-12-19

- Pictures an agent makes show in its reply instead of a broken image; click one to open it in the editor.

## web 0.1.0-beta.17 - 2026-12-19

- The agent list in a new task loads at once and always shows every agent, instead of sometimes coming up short while the ACP registry was slow to answer.

## web 0.1.0-beta.16 - 2026-12-19

- A newly connected agent lists its models right away: Codex, OpenCode and Pi read them from your account when you add the key, instead of showing only "Default" until their first task. Agents that list models only once they run say so in the picker.
- Claude Code's models show their full names: Opus 5.5, Sonnet 5.5, and which one Default is.

## web 0.1.0-beta.15 - 2026-12-19

- Onboarding's New environment opens the environment form, instead of coming straight back to onboarding.
- Back from onboarding, the task box keeps your prompt with the cursor at its end.

## web 0.1.0-beta.14 - 2026-12-19

- Support can now manage accounts: grant or remove the Self-host license, block, reset onboarding, or disconnect GitHub. Deleting an account removes everything in it, including its sandboxes and snapshots on the providers, saved work, and Lunal's access to GitHub.

## web 0.1.0-beta.13 - 2026-12-19

- A new onboarding for first-time accounts, over the new task page: where you heard about Lunal, connect GitHub, add a coding agent, choose a sandbox provider, add an environment, and star the repo. Close it any time; a card in the sidebar shows what's left and reopens it.
- Connecting GitHub takes one click: after signing in, it goes straight on to choosing repos, and comes back to Lunal once they're picked. Change repos later from onboarding or settings.
- With setup unfinished, the new task box works as usual; sending opens onboarding, and your prompt is kept.
- The sidebar's Search field sits closer to the nav, and threads fade out softly under the sticky heading.

## web 0.1.0-beta.12 - 2026-12-19

- Messages you send while the agent works steer it: it takes them in at its next step, in the same reply. Claude Code, Codex, OpenCode, Copilot, Cursor, Pi, Muse, Qwen, Goose and Kiro steer mid-turn; an agent that can't (Gemini, Kimi…) stops its turn and starts again with your message.
- Tasks work on the environment's base branch by default; an environment can give each task its own branch instead, named from its first message.
- Pick the branch under the chat box: in a task to switch or create one, on the new task page to start from one.
- The access and usage controls sit in the tray under the chat box; the new task page has the environment and an OS picker (Linux; macOS and Windows soon) above it.
- The command palette (⌘K) finds pages, environments and threads, searching inside threads too, with an icon on every row. A Search field at the top of the sidebar opens it.
- Keyboard shortcuts you can change, on a redesigned shortcuts page.
- Thread rows show their environment, sandbox and agents, with a hover card of the details; thread headings stay put while the list scrolls.
- New tasks keep unsent drafts, and new threads no longer blink out of the sidebar while being created.
- Alpine sandboxes (Blaxel) get a daemon built for them.

## web 0.1.0-beta.11 - 2026-12-18

- Codex starts on Modal sandboxes (and anywhere else it failed with "Executable not found in $PATH"), and `codex` works in the terminal once installed.

## web 0.1.0-beta.10 - 2026-12-18

- Codex (and other agents) start where some sandboxes failed with "Executable not found in $PATH".

## web 0.1.0-beta.9 - 2026-12-18

- The terminal is smoother: drawn on the GPU, output sent in batches, and a flood of output can't hold up what you type.
- On Daytona and E2B (and new Modal and Vercel sandboxes) the terminal connects straight to the sandbox, so typing feels quicker.
- A reply keeps streaming while you're on another browser tab.
- Switch to another account for the same agent mid-chat; the chat carries on.
- New chat tabs open at once, ready to use, and a prompt sent right away shows straight off.
- Opening and closing chat tabs quickly no longer brings closed ones back.
- The agent menu is wider, so account names fit.
- The jump-to-bottom button no longer follows you into a short chat.
- The "Last used" label sits on the corner of the sign-in button.

## web 0.1.0-beta.8 - 2026-12-17

- Agent usage is a quiet gauge icon: bottom right of a task's chat, top right of the new task page, with a see-through card that grows out of it on hover.

## web 0.1.0-beta.7 - 2026-12-17

- Leaving a chat and coming back shows the reply as it is now: no stuck loader, and a reply that finished while you were away shows complete.
- One loader from Send to the agent's first output.
- Clicking a picture you sent zooms it in over the page.
- Agent usage from a gauge in the task's top bar.
- File and folder icons show at once.

## cli 0.1.3 - 2026-12-17

- `lunal-cli login` shows your login on its own line in green, with a clear note that it's copied to your clipboard (or to copy it from below).
- Claude Code logins no longer end with stray text ("Storethistokensecurely").

## web 0.1.0-beta.6 - 2026-12-17

- A follow-up message goes straight to the agent when its sandbox is already up, and shows "Thinking" right away; setup only runs if that fails.
- The note about providers that can't pause is gone from sandbox settings.

## web 0.1.0-beta.5 - 2026-12-17

- Messages reach the agent faster: a follow-up skips checks already done in its sandbox and gets ready side by side.
- Opening the files, git, search, terminal, desktop or a preview brings back a sandbox saved while idle, no message needed.
- Your message's time and Copy show when you hover the message itself; editing a sent message is gone.
- Agent sounds are gone.

## web 0.1.0-beta.4 - 2026-12-17

- Lunal's admin dashboard shows agent runs, sandboxes and onboarding sources, all anonymous: no one's email, prompts, output or error text.

## web 0.1.0-beta.3 - 2026-12-17

- Your work is no longer lost when a sandbox reaches its time limit: it's saved first and comes back in a new sandbox (Modal sandboxes now last up to 24 hours).
- Terminals come back after a sandbox is saved and restarted: same tabs, same folders, their old output, and dev servers running again.
- Environments have a start script, run in its own terminal each time the sandbox starts (for dev servers).
- Typing in the terminal stays instant on slow connections, and a terminal reconnects by itself with just a spinner.
- Git-ignored files up to 50 MB each (was 5 MB) are kept when a sandbox is saved.
- Edit a sent message in place, and copy it or see when it was sent; sent pictures show as thumbnails above it.
- A button to jump back down when you scroll up in a chat.
- A sound when the agent finishes or asks you something, even in a background tab.
- Coming back to a tab shows the reply as it is right away.
- Starting a sandbox retries Lunal's daemon download, and "try again" after a failed start knows what you'd asked.

## web 0.1.0-beta.2 - 2026-12-16

- When a new version of Lunal is out, a card in the corner asks you to refresh.
- Starting a task opens it instantly, and it's saved much faster.
- A Usage button on the new task page shows how much of each agent's limits you've used, with slimmer usage bars on the Agents page.
- The sandbox and agent pickers show their logos; the environment picker can manage environments.
- Environments and sandboxes have their own icons.
- Running threads stay in Threads instead of a separate In progress group.
- Cleaner command suggestions, and menus no longer highlight their first row when opened with a click.
- Lunal's brand color is now raspberry, and the app is marked Beta.

## web 0.1.0-beta.1 - 2026-12-16

The first public beta of Lunal on the web.

- Run Claude Code, Codex, Gemini and more in their own cloud sandboxes, on your own subscriptions and keys.
- Bring your own sandbox provider: Modal, Vercel, Daytona, E2B and many more.
- Connect GitHub: clone your repos, then `git push` and `git pull` from a task with no login.
- Each task has a terminal and a live browser preview of what the agent is building.
- Pin, search and pick up threads from the sidebar.
- Themes, light and dark mode, and your own brand color.

## cli 0.1.2 - 2026-12-11

- `lunal-cli` on npm.
