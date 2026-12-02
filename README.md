# 🐾 Nuzzles

*Little pets that nuzzle you when your coding agent needs you.*

Nuzzles puts a small, always-on-top pet on your screen for every **Claude Code**,
**Codex** and **AGY (Antigravity)** session. Each pet shows what its session is
doing right now: working, asking you a question, waiting for plan approval or
permission, done, rate-limited, stuck on an error, or asleep. You can see at a
glance which session needs you, without switching windows.

<p align="center"><img src="docs/hero.gif" alt="Six pet cards, four of them in the zsh folder: a bat with a question, a Codex owl asking permission, a puppy that is done, a cat with three helpers, a ghost with a plan, and a bat asleep" width="860"></p>

## Contents

- [Features](#features)
- [Quick start](#quick-start)
- [Requirements](#requirements)
- [Setup, step by step](#setup-step-by-step)
- [Commands](#commands)
- [What the pets mean](#what-the-pets-mean)
- [Controls](#controls)
- [Pick your pets](#pick-your-pets)
- [Light and dark theme](#light-and-dark-theme)
- [Opacity](#opacity)
- [Sounds, reminders and Do not disturb](#sounds-reminders-and-do-not-disturb)
- [Start at login](#start-at-login)
- [Codex](#codex)
- [AGY (Antigravity)](#agy-antigravity)
- [Which sessions get a pet](#which-sessions-get-a-pet)
- [Sessions on other machines (SSH)](#sessions-on-other-machines-ssh)
- [Settings reference](#settings-reference)
- [Environment variables](#environment-variables)
- [Files and folders](#files-and-folders)
- [Performance](#performance)
- [Troubleshooting](#troubleshooting)
- [Updating](#updating)
- [Uninstall](#uninstall)
- [How it works](#how-it-works)
- [Privacy](#privacy)
- [Known limits](#known-limits)
- [Development and contributing](#development-and-contributing)
- [License](#license)

## Features

- **One pet per session**, for Claude Code (terminal, VS Code / JetBrains
  extensions, desktop app), Codex (CLI, IDE extension, app) and AGY
  (Antigravity CLI, IDE, Antigravity 2.0): anything that runs their hooks.
- **Ten states** with their own animation, plus extra signals for helper
  agents, failing tool calls and long-running steps.
- **Gets your attention when it matters.** A pet that needs you pulses and
  squeaks, and reminds you every few minutes until you answer. Hidden and mini
  pets pop back up on their own.
- **Tells sessions apart.** Each card shows the folder and the session's own
  name (`zsh · Add dark mode to settings`), the git branch, and your last
  message.
- **Five pets**: bat, owl, cat, ghost and puppy. Choose one for Claude Code,
  one for Codex and one for AGY.
- **Light and dark theme**, following your desktop's setting live, or fixed.
- **Adjustable opacity** from the menu or with Ctrl + scroll, with pets turning
  solid again when you hover them or when they need you.
- **Sessions on other machines** show up through an SSH tunnel.
- **Starts at login** and restarts itself if it crashes.
- **Never slows the agent down.** The hooks run in the background, use only
  the Node standard library, and always exit cleanly.
- **A doctor** (`npm run doctor`) checks every link in the chain and tells you
  what to fix.

## Quick start

```bash
cd nuzzles
npm install              # downloads Electron (about 100 MB, one time)
npm run install-hooks    # hooks for Claude Code (and Codex, if found) + start at login
npm run start:bg         # start the pets in the background
```

Now start a **new** Claude Code or Codex session. Its pet appears in the
bottom-right corner of your screen.

**Using Codex?** Codex runs new hooks only after you trust them: run `codex`,
type `/hooks`, and trust the Nuzzles hooks. Then start a new Codex session.
See [Codex](#codex).

Something not working? Run `npm run doctor`.

## Requirements

| What | Version | Notes |
|---|---|---|
| Operating system | Linux, macOS, Windows | Built and tested on Linux (Ubuntu, X11 and GNOME Wayland). The macOS and Windows code is written but untested. |
| Node.js | **22.12 or newer** recommended | Electron 45 asks for Node 22.12+, so npm prints an `EBADENGINE` warning on older Node. The app has been seen running on Node 20 despite that warning, but this isn't guaranteed. The hook itself only needs Node 18+ (enough on [remote machines](#sessions-on-other-machines-ssh)). |
| Claude Code | recent (`claude update`) | The hooks use `PermissionRequest`, `PostToolBatch`, `StopFailure`, `PostCompact`, `SubagentStart` / `SubagentStop` and `async` hooks. See the [Claude Code hooks reference](https://code.claude.com/docs/en/hooks). |
| Codex (optional) | a version with hooks | See the [Codex hooks docs](https://developers.openai.com/codex/hooks). `npm run doctor` tells you whether your Codex is recent enough. |
| Disk | about 100 MB | Mostly Electron. |

## Setup, step by step

### 1. Get the code

Download or clone this repository, then open a terminal in its folder (here
called `nuzzles`).

### 2. Install Electron

```bash
npm install
```

This only installs Electron, the runtime that draws the pets. The hook has no
dependencies.

### 3. Install the hooks

```bash
npm run install-hooks
```

This:

1. copies the hook script to `~/.nuzzles/nuzzles-hook.js`;
2. adds 16 hook handlers to `~/.claude/settings.json`, keeping every setting
   and hook you already have;
3. if `~/.codex` exists, adds 12 handlers to `~/.codex/hooks.json` the same
   way;
4. writes a timestamped backup of each file before changing it
   (`settings.json.bak-nuzzles-<time>`);
5. adds a login entry, so the pets start when you log in
   ([Start at login](#start-at-login));
6. if you're coming from **Nudgelings** or **Claude Bats** (this project's old
   names), upgrades that install too ([Updating](#updating)).

Running it again is safe: it replaces its own hooks instead of adding more.
To change what it sets up, pass [installer flags](#installer-flags), e.g.
`npm run install-hooks -- --no-codex`.

### 4. Start the pets

```bash
npm run start:bg     # in the background (or: npm start, to see the log; Ctrl+C quits)
```

### 5. Start a new session

Open a **new** Claude Code or Codex session. Sessions that were already open
pick up the hooks once you restart them.

### 6. Codex only: trust the hooks

Run `codex` in a terminal, type `/hooks`, and trust every Nuzzles hook (in the
Codex app: **Settings → Hooks**). Then start a new Codex session.

### 7. Check everything (optional)

```bash
npm run doctor         # checks every link and says what to fix
npm run demo           # 5 fake sessions acting out every state, no tokens spent. Ctrl+C ends it
```

Run the demo in a second terminal while the pets are running.

## Commands

### npm scripts

| Command | What it does |
|---|---|
| `npm start` | Start the pets in this terminal (Ctrl+C quits) |
| `npm run start:bg` | Start the pets in the background |
| `npm run install-hooks` | Install or update the hooks and the login entry ([flags](#installer-flags)) |
| `npm run install-remote -- <url> --token <token>` | Set up a [remote machine](#sessions-on-other-machines-ssh) |
| `npm run uninstall-hooks` | Remove the hooks and the login entry |
| `npm run status` | Show which hooks are installed, the login entry, the relay target and how many sessions are tracked |
| `npm run doctor` | Check everything and say what to fix. Add `-- --pet` to also show a test Codex pet for 15 s |
| `npm run autostart` / `npm run no-autostart` | Turn start-at-login on or off |
| `npm run demo` | Fake sessions that act out every state |
| `npm test` | Run the test suite |

### Installer flags

Pass these to `node install.js`, or after `--` with npm
(`npm run install-hooks -- --no-autostart`).

| Flag | Effect |
|---|---|
| *(none)* | Hooks for Claude Code, plus Codex if `~/.codex` exists, plus AGY if `~/.gemini/config` or `~/.gemini/antigravity` exists, plus the login entry |
| `--no-autostart` | Hooks only; no login entry |
| `--codex` | Set up Codex even if `~/.codex` doesn't exist yet |
| `--no-codex` | Skip Codex |
| `--agy` | Set up AGY even if it isn't found yet |
| `--no-agy` | Skip AGY |
| `--no-claude` | Skip Claude Code |
| `--remote <url> --token <token>` | Relay-only install for a remote machine (no app, no login entry) |
| `--uninstall` | Remove the hooks (Claude Code, Codex and AGY) and the login entry, backing up first |
| `--status` | Show what's installed |
| `--autostart-only` / `--no-autostart-only` | Only turn the login entry on or off |

## What the pets mean

![every state, full size and mini](docs/preview.png)

The table describes the bat. The other pets act out the same states in their
own way.

| The bat is… | Status | When |
|---|---|---|
| Flapping fast, `{ }` floating | **Working** | The agent is thinking or running tools. The card shows the current step, e.g. `Running: pytest -x` |
| Tilting its head, bouncing **?** | **Question** | The agent asked you something (`AskUserQuestion`), or an MCP server or helper agent wants input |
| Holding a scroll | **Plan to review** | A plan is waiting for your approval (`ExitPlanMode`) |
| Waving, jiggling a key | **Needs permission** | A permission prompt is open. The card shows what, e.g. `Bash: git push` |
| Happy eyes, sparkles | **Done** | The turn finished. The card shows the start of the last reply |
| Hanging upside down, zzz | **Idle** | New session, or waiting for your next prompt (in Codex also right after you press Esc). Says "Welcome back!" after `--resume` |
| Sleepy, with an hourglass | **Rate-limited** | You hit a usage limit. The pet wakes up by itself when Claude Code resumes |
| Dizzy eyes | **Error** | The turn ended on an error, labelled by kind: **Login needed**, **Billing issue**, **Servers busy**, **Output too long**. After you `/login` again it says "Logged in again" |
| Squishing | **Compacting** | The context is being compacted |
| Flying away | **Ended** | The session closed; the pet leaves |

**Needs you** means question, plan, permission or error. Those pets pulse,
squeak and come back if hidden. **Done** and **rate-limited** pets also come
back if hidden, but don't pulse.

Extra signals on a working pet:

- **Little helpers circling** (baby bats, owlets, kittens…): helper agents
  (subagents) are out. The footer says how many. Tool calls made by helpers
  show as `Helper › …`.
- **Worried brows and a sweat drop**: the last 3 or more tool calls failed in a
  row (e.g. tests that keep failing). The footer counts them.
- **A stopwatch**: one step has run for over 90 seconds (a long build or
  training run). The footer shows how long.
- **"quiet for Xm"**: nothing has happened for 3+ minutes (see
  [Known limits](#known-limits)).

### Reading a card

- **Top line:** the folder in bold (`zsh`), then the session's name, then chips:
  `Codex` for Codex sessions, the permission mode (plan mode, auto-edit…), and
  `@host` for sessions on another machine.
- **Middle:** what's happening, and how long it has been in this state.
- **Bottom line:** the git branch and the last thing you typed (left out when
  it's the same as the name).
- **Hover the name** for the full folder path and the session ID.

Claude Code sessions are named the way Claude Code names them:

1. a name you gave it (`/rename`, `claude --name …`, or a rename in your IDE);
2. otherwise the title Claude Code generates after your first message;
3. otherwise your first message, until that title arrives;
4. a brand-new session you haven't typed in yet shows just its folder.

Codex sessions are named after your first message.

## Controls

| Do this | To |
|---|---|
| **Drag** a pet | Move it |
| Click **–** | Shrink it to a mini pet with a status badge. **Click** the mini pet to open it again |
| Click **×** | Hide it until its session needs you again |
| Drag the **corner grip** (bottom-right, shows on hover) | Resize it (190×104 to 720×520). New pets use your last size |
| **Ctrl + scroll** over a pet | Make all pets more or less see-through ([Opacity](#opacity)) |
| **Right-click** a pet | Open its menu (below) |
| **Ctrl+Alt+B** (⌘⌥B on macOS) | Hide or show all pets |
| Tray icon (where your desktop has one) | Lists every session; same options as the pet menu |

### The right-click menu

**This session**

| Item | What it does |
|---|---|
| Collapse to mini pet / Expand | Same as **–** |
| Hide until it needs me | Same as **×** |
| Open project folder | Opens the session's folder in your file manager |
| Copy resume command | Copies `cd <folder> && claude --resume <id>` (or `codex resume <id>`) |
| Copy session ID | |
| Forget this session | Removes the pet (e.g. for a session that crashed) |

**Every pet** (also in the tray menu)

| Item | What it does |
|---|---|
| Claude Code pet / Codex pet | Choose bat, owl, cat, ghost or puppy ([Pick your pets](#pick-your-pets)) |
| Theme | Match system, Light or Dark ([Light and dark theme](#light-and-dark-theme)) |
| Opacity | 100% to 20%, plus *Fully visible on hover* and *Fully visible when a pet needs me* ([Opacity](#opacity)) |
| Do not disturb | No squeaks, nothing pops up. Pets still change status quietly |
| Sounds | Squeaks on or off |
| Calm pets | Pets hold still unless they need you. Saves almost all of the CPU |
| Remind me every 5 min while waiting | Squeak again while a pet keeps waiting on you |
| Always on top | |
| Pop open when a pet needs me | Mini pets open up when they need you |
| Show scripted runs (claude -p) | Also show `claude -p`, Agent SDK and `codex exec` runs |
| Start at login | |
| Collapse all / Expand all | |
| Line them up | Re-arrange the visible pets in tidy rows from the screen corner |
| Show hidden pets | |
| Clear finished and idle pets | Remove every done or idle pet |
| Hide all pets / Show all pets | Same as Ctrl+Alt+B |
| Copy remote-machine setup | Copies the commands for a [remote machine](#sessions-on-other-machines-ssh) |
| Quit Nuzzles | Quits for real; the pets come back at your next login |

## Pick your pets

![the five pets: bat, owl, cat, ghost and puppy, each working, asking, done and asleep](docs/pets.png)

Right-click any pet and choose **Claude Code pet** or **Codex pet**. Every open
card switches at once, and the choice is saved. By default Claude Code gets the
**bat** and Codex gets the **owl**.

All five act out the same states. They differ mostly when they nap: the bat
hangs upside down from a branch, the owl perches on one, the cat and the puppy
curl up on a cushion, and the ghost drifts. The cat and puppy patter their paws
while working and raise a paw to ask permission. The puppy wags its tail and its
ears flop. Each pet has its own little helpers.

By default each session gets its own shade of its pet, so two bats side by side
are easy to tell apart. Turn that off with `"batColors": false` to give every
pet its natural colour.

## Light and dark theme

![the same three pets in the dark and the light theme, and one pet at 100%, 70% and 40% opacity over a busy background](docs/themes.png)

Right-click a pet → **Theme**:

| Choice | What you get |
|---|---|
| **Match system** (default) | Follows your desktop's light / dark setting, and switches the moment you change it. The menu shows which one is in use now |
| **Light** | A daytime sky with a sun. Colours are deepened so text and props stay readable on white, and the white pets (ghost, puppy) get a soft outline |
| **Dark** | The night sky with a moon |

How "match system" reads your setting:

- **GNOME and its relatives** (Ubuntu, Pop!_OS, Budgie, Pantheon, Unity): from
  GNOME's own setting (*Settings → Appearance → Style*, the `color-scheme` key),
  or a GTK theme whose name contains "dark". It watches for changes with one
  small `gsettings monitor` process.
- **Everywhere else** (KDE, macOS, Windows…): from Electron, which follows the
  system setting where Chromium can read it. This path is written but hasn't
  been tried on those systems. If the pets pick the wrong theme there, choose
  **Light** or **Dark** directly.

## Opacity

Make the pets see-through, so they stay out of the way of what's behind them.

- **Right-click → Opacity** and pick 100% (solid) down to 20%.
- Or hold **Ctrl** and **scroll over a pet**: up for more solid, down for more
  see-through, in 5% steps. A little bubble shows the new value.

The value is saved and applies to every pet. Two options in the same menu keep
the pets easy to use while faded:

| Option | Default | Effect |
|---|---|---|
| **Fully visible on hover** | on | A pet turns solid while your mouse is over it (not while you're Ctrl+scrolling, so you can see the result) |
| **Fully visible when a pet needs me** | on | A pet that has a question, a plan, a permission prompt or an error shows at full strength until you deal with it |

Opacity is drawn inside each pet's page rather than by the window system,
because Electron's window opacity does nothing on Linux.

## Sounds, reminders and Do not disturb

- **Sounds:** a squeak when a pet starts needing you, a happy chime when it
  finishes, and a low boop on an error. Sounds are made on the fly; there are no
  audio files.
- **Reminders:** while a pet keeps waiting on you, it squeaks again every 5
  minutes (`remindEveryMinutes`; `0` turns it off).
- **Do not disturb:** silences every squeak and stops pets from popping back up.
  They still change status quietly.
- **Calm pets:** pets hold still in a resting pose unless they need you. Useful
  with many sessions open; it saves almost all of the CPU
  ([Performance](#performance)).
- **Pop open when a pet needs me:** mini pets open up by themselves when they
  need you.
- **Shrink finished pets:** set `collapseDoneAfterMinutes` to shrink done pets
  to mini after a while.

## Start at login

`npm run install-hooks` adds a login entry, so the pets come back after every
restart:

| OS | Login entry |
|---|---|
| Linux | `~/.config/autostart/nuzzles.desktop` (GNOME, KDE, XFCE and other XDG desktops) |
| macOS | `~/Library/LaunchAgents/com.nuzzles.widget.plist` (launchd; also restarts it if it crashes) |
| Windows | `nuzzles.vbs` in your Startup folder (runs without a console window) |

The entry runs `bin/start.js`, a small launcher that restarts the app if it
crashes. It gives up after 5 crashes in 10 minutes, so a broken install can't
loop forever. **Quit Nuzzles** in the menu really quits.

Turn it on or off at any time: right-click a pet → **Start at login**, or
`npm run autostart` / `npm run no-autostart`, or install with
`--no-autostart`.

After a reboot, pets from sessions that were open before don't come back as
ghosts: on startup the app drops any status left from before the machine
booted, or whose Claude Code process is gone.

If you move the `nuzzles` folder or switch Node versions, run `npm start` once
from the new place; it updates the login entry.

## Codex

Codex has its own hook system, close to Claude Code's
([Codex hooks docs](https://developers.openai.com/codex/hooks)).
`npm run install-hooks` sets it up automatically when it finds `~/.codex` (or
`$CODEX_HOME`):

- It adds 12 handlers to `~/.codex/hooks.json` (backing it up first and
  keeping your own hooks). They run the same `nuzzles-hook.js` with
  `--agent codex`.
- **Trust them.** Codex skips new or changed hooks until you trust them. Run
  `codex` in a terminal, type `/hooks`, and trust the Nuzzles entries (or
  **Settings → Hooks** in the Codex app). Sessions that were already open keep
  their old hook list, so start a new one. Trust is tied to the exact hook
  command, so you'll trust them again after an update that changes it.
  `npm run doctor` tells you which hooks still need trusting.
- **VS Code extension only?** Trust is saved in `~/.codex/config.toml`, which
  the extension reads too, so trusting once in the terminal should cover it.
  Install the CLI with `npm install -g @openai/codex` if you don't have it, then
  reload the VS Code window.
- Hooks are on by default in Codex. If you turned them off with
  `[features] hooks = false` in `config.toml`, the pets can't see Codex.

**What the pets see in Codex:** your prompts, shell commands and `apply_patch`
edits (e.g. `Editing parse.py`), approval prompts, questions Codex asks with
its question tool (`request_user_input`, and the async version, which stays
shown until you reply), helper agents, compaction,
the end of each turn, and **Esc** (the pet goes back to idle right away). Codex
runs hooks in the background, where they can finish out of order; the hook drops
events that arrive after their turn or tool call is over, so a pet never jumps
back to "Running…" after it's done.

**What they can't see:** Codex has no notification hook, so Codex pets have no
usage-limit or login states, and a question Codex asks in plain text shows as
**Done**. Web searches aren't reported to hooks, so they show as "Thinking…".
Codex doesn't pass a command's exit code to hooks, so failing commands don't
make a Codex pet look worried.

## AGY (Antigravity)

Google Antigravity (`agy` CLI, Antigravity IDE, Antigravity 2.0) uses
`hooks.json` in `~/.gemini/config/` ([AGY hooks docs](https://antigravity.google/docs/hooks)).
`npm run install-hooks` sets it up automatically when it finds `~/.gemini/config`,
`~/.gemini/antigravity` or `~/.gemini/antigravity-cli` (or `$AGY_HOME` /
`$GEMINI_CONFIG_DIR`). A plain `~/.gemini` isn't enough, since Gemini CLI
uses it too.

- It adds a `"nuzzles"` entry with all 6 lifecycle hooks (`SessionStart`,
  `PreInvocation`, `PostInvocation`, `PreToolUse`, `PostToolUse`, `Stop`) to
  `~/.gemini/config/hooks.json`, backing it up first and keeping any other
  hooks untouched. They run `nuzzles-hook.js` with `--agent agy`.
- **What the pets see in AGY:** your prompts, file reads/edits/writes, shell
  commands (`run_command`), searches, subagent launches (`invoke_subagent`),
  questions (`ask_question`), failing tools (`fail_streak`), cancellations
  (`USER_CANCELED` → idle), errors/rate limits, and the last reply from
  `transcript.jsonl`.
- **What they can't see:** AGY has no `PermissionRequest`, `PreCompact` or
  `SubagentStop` hook events, so AGY pets don't show permission prompts,
  compacting, or live helper counts.

## Which sessions get a pet

- **Interactive sessions** always do: the terminal, IDE extensions, and the
  desktop apps.
- **Scripted runs are hidden** unless you turn on *Show scripted runs*:
  `claude -p`, Agent SDK runs and, on Linux, `codex exec`. Claude Code runs are
  recognised by the `CLAUDE_CODE_ENTRYPOINT` environment variable, which Claude
  Code sets but doesn't document. Values seen so far: `cli` (terminal), `sdk-cli`
  (`claude -p`), `agent-sdk`, `claude-desktop`, `vscode`, `jetbrains`. Anything
  starting with `sdk`, `agent-sdk`, `mcp` or `claude-code-github-action` counts
  as scripted. If a future Claude Code changes these values, scripted runs may
  start to show (or, less likely, a real session may be hidden: turn on *Show
  scripted runs*). On macOS and Windows, `codex exec` runs do get a pet.
- **`/clear`** keeps the same pet, window, spot and colour; the pet just takes
  the new conversation's name.
- **Ignore folders** with the `ignore` setting, e.g. `["/tmp/", "scratch"]`.
- **Opt out per shell:** `NUZZLES=off claude …` (or `NUZZLES=off codex …`). The
  hook then writes nothing for that session.
- **Old sessions:** a session silent for longer than `staleHours` (12) doesn't
  come back when the app starts.
- **Codex in VS Code (or another editor)** runs every chat in one shared
  `codex app-server` that keeps running after you close the chat and never says
  the chat ended. So a finished or idle Codex chat from an editor flies home
  after `editorChatIdleMinutes` (30) quiet minutes; it comes back with your next
  message there. Closing the editor window sends it home right away.

## Sessions on other machines (SSH)

Running Claude Code or Codex on a server? Its pets can show up on your desktop
through an SSH tunnel, with an `@host` chip.

1. On your desktop, right-click any pet → **Copy remote-machine setup**. This
   copies the commands below with your private token filled in.
2. Copy the `nuzzles` folder to the remote machine. It only needs Node 18+, and
   no `npm install` (the remote side doesn't run Electron). Then run, inside that
   folder:
   ```bash
   node install.js --remote http://127.0.0.1:47474 --token <your token>
   ```
3. Connect with a reverse tunnel:
   ```bash
   ssh -R 47474:127.0.0.1:47474 <host>
   ```
   To make it permanent, add `RemoteForward 47474 127.0.0.1:47474` under that
   host in `~/.ssh/config`.

The app only listens on `127.0.0.1` and rejects requests without the token.
When the tunnel is down, the remote hooks give up quickly and the agent carries
on normally. The token lives in `~/.nuzzles/remote.json` on the remote machine,
readable only by you. Set `remotePort` to `0` on your desktop to switch remote
sessions off.

## Settings reference

Settings live in `~/.nuzzles/config.json`, created on first start. Most of them
are also in the right-click menu, which saves changes right away. If you edit
the file by hand, do it while the app isn't running.

**Look**

| Key | Default | Meaning |
|---|---|---|
| `pets` | `{"claude": "bat", "codex": "owl", "agy": "cat"}` | Pet for each tool: `bat`, `owl`, `cat`, `ghost`, `puppy` |
| `theme` | `"system"` | `"system"` (follow the desktop), `"light"` or `"dark"` |
| `opacity` | `1` | How solid the pets are, from `0.2` to `1` |
| `solidOnHover` | `true` | Full opacity while the mouse is over a pet |
| `solidWhenNeeded` | `true` | Full opacity while a pet needs you |
| `batColors` | `true` | Give each session its own shade (off: every pet in its natural colour) |
| `width`, `height` | `300`, `156` | Size of new pets (updated when you resize one) |
| `miniSize` | `84` | Size of mini pets |

**Behaviour**

| Key | Default | Meaning |
|---|---|---|
| `sound` | `true` | Squeak when a pet needs you or finishes |
| `dnd` | `false` | Do not disturb |
| `remindEveryMinutes` | `5` | Squeak again while a pet keeps waiting on you (`0` = off) |
| `calmPets` | `false` | Pets hold still unless they need you |
| `fps` | `24` | Animation frame-rate cap (slow, sleepy moves use half). Lower it to save CPU |
| `collapseDoneAfterMinutes` | `0` | Shrink finished pets to mini after this long (`0` = never) |
| `autoExpandOnAttention` | `false` | Open mini pets when they need you |
| `alwaysOnTop` | `true` | Keep pets above other windows |
| `allWorkspaces` | `true` | Show pets on every virtual desktop |
| `shortcut` | `"CommandOrControl+Alt+B"` | Hide / show all pets ([Electron accelerator](https://www.electronjs.org/docs/latest/api/accelerator) syntax) |
| `autostart` | `true` | Start at login (kept in sync with the menu) |

**Sessions**

| Key | Default | Meaning |
|---|---|---|
| `showHeadless` | `false` | Also show `claude -p`, Agent SDK and `codex exec` runs |
| `ignore` | `[]` | Folder name fragments that never get a pet, e.g. `["/tmp/"]` |
| `staleHours` | `12` | Don't bring back sessions silent for longer than this |
| `editorChatIdleMinutes` | `30` | Send a finished/idle Codex chat from an editor home after this many quiet minutes (`0` = never) |

**Remote sessions**

| Key | Default | Meaning |
|---|---|---|
| `remotePort` | `47474` | Port for sessions relayed over SSH (`0` = off) |
| `remoteToken` | random | Shared secret, generated on first start |

Example:

```json
{
  "pets": { "claude": "cat", "codex": "owl" },
  "theme": "light",
  "opacity": 0.8,
  "calmPets": true,
  "ignore": ["/tmp/"]
}
```

## Environment variables

| Variable | Used by | Effect |
|---|---|---|
| `NUZZLES=off` | hook | Opt this shell's sessions out: `NUZZLES=off claude` |
| `NUZZLES_DIR` | hook, app, installer | Use another data folder instead of `~/.nuzzles`. Set it the same way for the app and for your agents |
| `NUZZLES_URL`, `NUZZLES_TOKEN` | hook | Relay target and token; override `remote.json` |
| `NUZZLES_NODE` | app | Set by the launcher (the Node used for the login entry); you don't need to set it |
| `CLAUDE_CONFIG_DIR` | installer, doctor | Where Claude Code keeps `settings.json` (default `~/.claude`) |
| `CODEX_HOME` | installer, doctor | Where Codex keeps its config (default `~/.codex`) |
| `AGY_HOME` | installer, doctor | Where AGY keeps global `hooks.json` (default `~/.gemini/config`) |
| `GEMINI_CONFIG_DIR` | installer, doctor | Base Antigravity config folder (default `~/.gemini`) |
| `XDG_CONFIG_HOME` | installer | Where the Linux login entry goes (default `~/.config`) |
| `NO_COLOR` | doctor | Plain output without colours |

The old names `NUDGELINGS*` and `CLAUDE_BATS*` still work (e.g.
`NUDGELINGS=off`), so scripts written for an older version keep working.

## Files and folders

| Path | What it is |
|---|---|
| `~/.nuzzles/config.json` | Your settings |
| `~/.nuzzles/sessions/<id>.json` | One small status file per session. Deleted when the session ends; leftovers older than 3 days are swept up |
| `~/.nuzzles/nuzzles-hook.js` | The installed copy of the hook |
| `~/.nuzzles/activity.log` | Event names and times only (no prompts or commands), for `npm run doctor`. Trimmed to its last 300 lines once it passes 64 KB |
| `~/.nuzzles/hook-errors.log` | Errors from the hook, if any |
| `~/.nuzzles/remote.json` | Remote machines only: relay URL and token (readable only by you) |
| `~/.claude/settings.json` | Claude Code hooks are added here (backups: `settings.json.bak-nuzzles-<time>`) |
| `~/.codex/hooks.json` | Codex hooks are added here (backups: `hooks.json.bak-nuzzles-<time>`) |
| `~/.gemini/config/hooks.json` | AGY hooks are added here (backups: `hooks.json.bak-nuzzles-<time>`) |
| login entry | See [Start at login](#start-at-login) |
| `~/.config/Nuzzles` | Electron's own small cache (Linux; on macOS `~/Library/Application Support/Nuzzles`) |

## Performance

In short (measured on one 2-core test machine without a GPU; full numbers and
method in [PERFORMANCE.md](PERFORMANCE.md)):

- **Hooks:** about 30 ms of CPU per event, run in the background, so the agent
  never waits.
- **App:** about 250 MB of memory, plus 50–85 MB per pet.
- **CPU:** a moving pet used about 10–15% of one core on that machine (no GPU,
  the worst case). Hidden pets and **Calm pets** use almost none.
- **Theme and opacity:** no measurable cost.

With many sessions open, turn on **Calm pets**, hide pets you don't need, or
lower `fps`.

## Troubleshooting

Start here:

```bash
npm run doctor            # checks every link and prints what to fix
npm run doctor -- --pet   # also shows a test Codex pet for 15 s, sent through
                          # the exact command Codex runs
```

The doctor checks the installed hook, whether the app is running, the hooks in
`~/.claude/settings.json` and `~/.codex/hooks.json`, your Codex version
(terminal and VS Code / Cursor extension) and whether hooks are on in it,
**which Nuzzles hooks Codex trusts** (read from `~/.codex/config.toml`, using the
same hash Codex computes), when each tool last called the hook, and leftovers
from older versions.

| Problem | Fix |
|---|---|
| No pet appears | Start a **new** session (open ones don't see new hooks). Then `npm run doctor` |
| No pet for `claude -p` or SDK runs | Hidden on purpose: right-click → **Show scripted runs** |
| No pet in one folder | Check the `ignore` setting, and that `NUZZLES=off` isn't set in that shell |
| No Codex pet | Trust the hooks: `codex` → `/hooks` → trust the Nuzzles ones, then start a new session. `npm run doctor` lists which aren't trusted |
| Codex pets stopped after an update | The hook command changed, so Codex wants you to trust it again (`/hooks`) |
| `npm install` prints `EBADENGINE` | Electron 45 asks for Node 22.12+. Upgrading Node is the safe fix; the app has been seen running on Node 20 anyway |
| App doesn't start on Ubuntu 23.10+ | The launcher adds `--no-sandbox` by itself when AppArmor blocks Chromium's sandbox. To keep the sandbox instead: `sudo chown root:root node_modules/electron/dist/chrome-sandbox && sudo chmod 4755 node_modules/electron/dist/chrome-sandbox` |
| Pets don't stay on top on Wayland | The launcher runs them under XWayland (`--ozone-platform=x11`). Make sure XWayland is installed |
| No tray icon on GNOME | GNOME needs the AppIndicator extension (Ubuntu ships it). Everything in the tray is also in a pet's right-click menu |
| Pet stuck on "working" after Esc | A Claude Code limit: the pet switches to idle when Claude Code's idle notification arrives, about 60 s later ([Known limits](#known-limits)) |
| A pet stays after a session crashed | Right-click → **Forget this session** (Linux spots this by itself) |
| Wrong theme | Right-click → **Theme** → pick **Light** or **Dark** |
| Pets too faint | Ctrl + scroll up over a pet, or right-click → **Opacity** → 100% |
| No sound | Check **Sounds** is on and **Do not disturb** is off |
| Remote pets don't show | Is the `ssh -R` tunnel open? Is the token the one from **Copy remote-machine setup**? Is `remotePort` the same on both sides? |
| The old app (Nudgelings / Claude Bats) is still running | `npm run install-hooks` stops it. If it runs from somewhere else, quit it from its menu |

## Updating

```bash
# get the new version: git pull, or unzip it over the old folder
npm install
npm run install-hooks     # copies the new hook into ~/.nuzzles/
```

Then quit the pets (right-click → **Quit Nuzzles**) and start them again with
`npm run start:bg`. Open sessions use the new hook from their next event. If
Codex marks the hooks for review again, trust them in `/hooks`.

### Coming from Nudgelings or Claude Bats

Nuzzles was called **Nudgelings**, and before that **Claude Bats**. Upgrading
from either is automatic:

```bash
# unzip Nuzzles over your old folder (or into a new one)
npm install
npm run install-hooks
npm run start:bg
```

`npm run install-hooks`:

- stops the old app if it's still running (from this folder or another copy);
- moves your `config.json` and `remote.json` from `~/.nudgelings` (or
  `~/.claude/claude-bats`) to `~/.nuzzles`, then removes the old folder;
- swaps the old hooks for new ones in `~/.claude/settings.json` and
  `~/.codex/hooks.json`, keeping everything else;
- replaces the old login entry;
- deletes files the old version left in this folder.

After that:

- **Restart open sessions** so they use the new hook.
- **Codex:** trust the hooks again in `/hooks` (their command changed).
- **Remote machines:** copy the new folder there and run the
  `--remote` install again. Until you do, their old hooks keep working: the app
  still accepts them.
- The old `NUDGELINGS*` / `CLAUDE_BATS*` environment variables still work.
- If you unzipped into a new folder, you can delete the old one. Electron's old
  cache (`~/.config/Nudgelings` on Linux) can go too.

## Uninstall

```bash
npm run uninstall-hooks   # removes only Nuzzles' hooks (Claude Code and Codex) and the login entry,
                          # backing up settings.json and hooks.json first
rm -rf ~/.nuzzles         # settings and status files
rm -rf ~/.config/Nuzzles  # Electron's cache (Linux)
```

Then quit the pets and delete the `nuzzles` folder.

## How it works

```
Claude Code ─┐
             ├─ hook events ─▶ nuzzles-hook.js ─ writes ─▶ ~/.nuzzles/sessions/<id>.json
Codex ───────┘                       │                                 │
                       (remote only) └─ POST over ssh -R ─▶ app ───────┤
                                                                       ▼
                                              Electron app polls the folder (one window per file)
```

- **The hook** (`hook/nuzzles-hook.js`, copied to `~/.nuzzles/`) gets each hook
  event on stdin and folds it into a small per-session status file. Claude Code
  and Codex use the same field names, so one script serves both; Codex runs it
  with `--agent codex`. It uses only the Node standard library, always exits 0,
  and runs as an **async** hook, so it never slows the agent down. It never
  prints anything (stdout from `UserPromptSubmit` / `SessionStart` hooks would
  land in the model's context), except `{}` for Codex's `Stop` /
  `SubagentStop` / `Interrupt`, where Codex's docs say plain text is invalid.
  `SessionEnd` is the one synchronous hook (3 s timeout), so the pet leaves
  before the session exits.
- **Waiting states are tracked per tool call.** With parallel tool calls, one
  finishing doesn't hide another that's still waiting on you. Writes are locked
  and atomic, so 40 events arriving at once lose nothing.
- **The git branch** is read straight from `.git/HEAD` (worktrees included),
  without running `git`.
- **Session names** come from the hook input (`session_title`, set when you name
  a session) and from Claude Code's transcript, which holds the generated title.
  Only the first and last 256 KB of the transcript are read, so a huge
  transcript costs the same as a small one. Context that IDE extensions add to
  your message (such as `<ide_opened_file>`) is stripped before it's shown.
- **The app** (`app/main.js`) checks the sessions folder every 300 ms and keeps
  one small frameless window per session. `app/renderer/` draws the pets: one
  SVG skeleton shared by all five, CSS animations, no libraries.
- **The theme** comes from `lib/system-theme.js` (GNOME's setting, or Electron's
  elsewhere). Opacity is a CSS property on each card.
- **The launcher** (`bin/start.js`) starts Electron with the right flags for
  your desktop and restarts it if it crashes.

## Privacy

- Everything stays on your machine, unless you set up a remote relay (and then
  it only travels through your own SSH tunnel to your own desktop).
- The status files hold your last prompt and the start of the agent's last
  reply, as plain JSON in `~/.nuzzles/sessions/`. Each one is deleted when its
  session ends; leftovers older than 3 days are swept up.
- `activity.log` holds only event names, times and session IDs.
- Nuzzles has no analytics and makes no network calls of its own, apart from
  the optional relay. Electron's spell checker, which would otherwise download a
  dictionary from Google on first start, is switched off.

## Known limits

- **Esc in Claude Code:** Claude Code doesn't fire `Stop` when you interrupt a
  turn, so the pet keeps saying "working" until Claude Code's idle notification
  arrives (about 60 s later). If a working pet has had no events for 3+ minutes,
  it adds "quiet for Xm" so you can tell.
- **Denied permission:** the pet goes back to working once that batch of tool
  calls resolves or the turn ends.
- **Crashed or killed sessions** (no `SessionEnd`): on Linux the app notices the
  Claude Code or Codex process is gone and retires the pet. On macOS and
  Windows, use **Forget this session** or **Clear finished and idle pets**.
- **Scripted-run detection** depends on the undocumented
  `CLAUDE_CODE_ENTRYPOINT` (see [Which sessions get a pet](#which-sessions-get-a-pet)).
- **Generated session titles** are read from the transcript's `ai-title` /
  `custom-title` lines. That format isn't documented either; if it changes, pets
  fall back to your first message as the name. Names you set with `/rename` also
  arrive through the documented `session_title` hook field.
- **Codex session names:** Codex doesn't pass a session name to hooks, so Codex
  pets are named after your first message, even if you `/rename` the session.
- **Codex output for `Stop`:** the hook prints `{}` there because Codex's docs
  say plain text is invalid. Whether empty output would also be fine isn't
  documented, so this plays it safe.
- **Name updates can lag a little:** Claude Code writes its transcript in the
  background, so a new title shows up on the pet's next update (usually within
  seconds while it works, or when the turn ends).
- **Wayland:** native Wayland doesn't let apps keep themselves on top or move
  their own windows, so the pets run under XWayland. This works on X11 and on
  GNOME / KDE Wayland sessions.
- **System theme outside GNOME** relies on Electron's detection and hasn't been
  tried on KDE, macOS or Windows.
- **macOS and Windows** code paths (LaunchAgent, Startup-folder script,
  menu-bar title, `screen-saver` window level, exec-form hooks on Windows) are
  written but untested.

## Development and contributing

```bash
npm test                          # hook state machine (Claude Code + Codex), races, relay;
                                  # installer (merge, uninstall, autostart, remote, Codex,
                                  # upgrades from old names); doctor; system theme detection
npm run demo                      # every state, with the pets running
npm run status                    # hooks, login entry, relay target, tracked sessions
python3 test/preview.py docs/     # regenerate docs/preview.png, pets.png, themes.png and hero.gif
                                  # (needs Playwright, Pillow, Chrome; ffmpeg for a small GIF)
python3 test/perf.py              # CPU and memory with 0–20 pets (needs an X display,
                                  # psutil and python-xlib); also: calm, light, dark, faded
```

Issues and pull requests are welcome. Before sending one, run `npm test` (it
must pass) and `npm run demo` to see every state.

Where things live:

| Change | Files |
|---|---|
| A new state | `hook/nuzzles-hook.js` (events → status), `app/renderer/` (how pets show it), `test/preview.py` (add it to the preview images) |
| A new pet | `.for-<pet>` parts in `app/renderer/pet.html` (body, face, a mini helper in `<defs>`), a few lines in `pet.css` if it moves differently, and its name in the `PETS` lists in `app/main.js` and `app/renderer/pet.js` |
| Light-theme colours | the `body.theme-light` block in `app/renderer/pet.css` |
| Menus and settings | `app/main.js` (`DEFAULTS`, `globalMenuItems`, `batMenu`) |
| Install, upgrade, login entry | `install.js`, `lib/autostart.js`, `lib/names.js` (current and old names) |

Nuzzles is a community project and isn't affiliated with or endorsed by
Anthropic or OpenAI.

## License

[Creative Commons Attribution-NonCommercial 4.0 International](https://creativecommons.org/licenses/by-nc/4.0/) (CC BY-NC 4.0). See [LICENSE](LICENSE). You may share and adapt it with credit, but not for commercial purposes. Electron is MIT-licensed.
