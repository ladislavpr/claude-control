<p align="center">
  <img src="public/icon.png" alt="Claude Control" width="128" height="128">
</p>

<h1 align="center">Claude Control</h1>

<p align="center">
  A native macOS desktop app for monitoring and managing multiple <a href="https://docs.anthropic.com/en/docs/claude-code">Claude Code</a> sessions in real time.
</p>

When you're running several Claude Code instances across different repos and worktrees, it's hard to keep track of what each one is doing. Claude Control auto-discovers all running sessions and gives you a single dashboard with live status, git changes, conversation previews, and quick actions — without leaving the app.

![Dashboard](docs/screenshot.png)

## Features

- **Auto-discovery** — Detects all running `claude` CLI processes via the process table, uses Claude Code's session registry for authoritative PID-to-JSONL mapping with mtime-based fallback
- **Live status** — Classifies each session as Working, Idle, Waiting (needs input), Errored, or Finished using Claude Code's own session registry, with CPU/JSONL heuristic fallback
- **Git integration** — Shows branch name, changed files, additions/deletions, and detects open pull requests via `gh`
- **PR status badges** — Live CI check rollup (passing/failing/pending), review decision, unresolved threads, merge conflicts, and merged/closed state
- **Task context** — Extracts Linear issue titles and descriptions from MCP tool results to show what each session is working on
- **Conversation preview** — Shows the last assistant message, active tool, and user prompt for each session
- **Session summaries** — The Summarize button (grid view) asks Claude (Haiku) for a 1-2 sentence status of each session and whether it is done, in progress, blocked or needs you (see [Session summaries](#session-summaries))
- **Approve/reject from dashboard** — Approve or reject tool-use permission prompts directly from the dashboard without switching to the terminal
- **Keyboard shortcuts** — Number keys (1-9) to select sessions, Tab/Shift+Tab to cycle, A/X to approve/reject, Enter to focus terminal, E/G/F/P for editor/git/finder/PR
- **Desktop notifications** — Native macOS notifications when sessions finish working or need attention (configurable)
- **Notification sounds** — Subtle two-tone chime on status transitions (configurable)
- **Quick actions** — One-click buttons to focus the terminal tab, open your editor, git GUI, Finder, or PR link for any session
- **Multiple terminal support** — Full tab-level control for iTerm2, Terminal.app, kitty, WezTerm, and cmux; basic support for Ghostty, Warp, and Alacritty (see [Terminal support](#terminal-support))
- **tmux integration** — Run sessions inside tmux with per-project session grouping or manual session selection; approve/reject without terminal focus via `send-keys`
- **Configurable tools** — Choose your preferred terminal, code editor (VS Code, Cursor, Zed, etc.), git GUI (Fork, Sublime Merge, etc.), and browser (Chrome, Arc, Safari, etc.)
- **New session creation** — Create new Claude Code sessions with git worktree support, repo browsing, and custom initial prompts
- **PR workflow** — Send `/create-pr` to idle sessions and see PR links once created
- **Worktree cleanup** — Remove worktrees, branches, and kill sessions with a two-step confirmation flow
- **Multi-monitor support** — Target which display apps open on

## Requirements

- **macOS** (uses AppleScript for terminal integration, native folder picker, etc.)
- **Node.js** >= 18 (LTS 24 recommended — see `.node-version`)
- [**Claude Code CLI**](https://docs.anthropic.com/en/docs/claude-code) installed and running
- A supported terminal (see [Terminal support](#terminal-support) below)
- [**tmux**](https://github.com/tmux/tmux) for tmux integration (optional)
- [**GitHub CLI**](https://cli.github.com/) (`gh`) for PR detection (optional)

A `.node-version` file is included for version managers like [fnm](https://github.com/Schniz/fnm) and [nvm](https://github.com/nvm-sh/nvm). With auto-switching enabled, both will pick up the correct version when you `cd` into the project. Otherwise, run `fnm use` or `nvm use`.

## Install from DMG

Download the latest `.dmg` from the [Releases](../../releases) page, open it, and drag the app to Applications. Both Apple Silicon and Intel builds are available.

## Build from source

```bash
# Clone the repo
git clone https://github.com/sverrirsig/claude-control.git
cd claude-control

# Install dependencies
npm install

# Run in development mode (hot-reload)
npm run electron:dev

# Or build a distributable DMG
npm run electron:build
```

The Electron shell starts the server on `127.0.0.1:3200` and loads it. The API requires a token that Electron generates on every launch (see [Security](#security)), so the API only works inside the app window.

### Scripts

| Command | Description |
|---|---|
| `npm run electron:dev` | Dev mode with hot-reload (Next.js + Electron) |
| `npm run electron:build` | Production build → DMG + ZIP in `dist/` |
| `npm run electron:pack` | Production build → unpacked app in `dist/` |
| `npm run dev` | Next.js dev server only (no Electron shell, so no token: the API answers 503) |
| `npm run build` | Next.js production build only |
| `npm run test` | Run unit tests (Vitest) |
| `npm run test:watch` | Run tests in watch mode |
| `npm run lint` | Run ESLint |
| `npm run typecheck` | Run TypeScript type checking |

## How it works

### Session discovery

1. Finds all processes named `claude` via `ps`
2. Filters out Claude Desktop (only CLI instances)
3. Gets each process's working directory via `lsof`
4. Reads Claude Code's session registry (`~/.claude/sessions/<pid>.json`, the data behind `claude agents`) for authoritative PID→session mapping and live status. When the registry exists, only processes with a registry file count as sessions, which skips helpers also named `claude`, such as the Claude in Chrome bridge (`claude --chrome-native-host`)
5. Falls back to mtime-based JSONL discovery for sessions without a registry entry (older Claude Code versions)
6. Reads the tail of each JSONL file to extract conversation preview and task context

Claude Control only reads Claude Code's files; it installs nothing into Claude Code and never edits `~/.claude/settings.json`.

**Upgrading from a version that installed hooks:** earlier versions added a hook to `~/.claude/settings.json` for seven events, each with the command `~/.claude-control/hooks/status-hook.sh`. They are no longer used. Remove those entries (for example with `/hooks` in Claude Code), then delete `~/.claude-control/hooks` and `~/.claude-control/events`.

### Security

The API can type into terminals, kill processes and create worktrees, so the server guards every API route:

- It listens on `127.0.0.1` only.
- Each launch, Electron generates a random token and sets it as an `HttpOnly`, `SameSite=Strict` session cookie for the app window. Requests without it get `401`, so other local processes (e.g. an agent running `curl`) cannot drive your terminals.
- The server keeps the token in memory, never in its environment: every process it spawns (`ps`, `git`, `osascript`, terminals running new Claude sessions) inherits the environment, and `ps eww` shows it to any process of your user. The packaged app hands the token over the utility process's message port; `npm run electron:dev` uses a private temp file that the server reads and deletes at startup.
- Requests must name `127.0.0.1:3200` in the `Host` header (blocks DNS rebinding) and, when they send an `Origin`, come from that origin (blocks cross-site requests).
- Electron refuses to start when port 3200 is already taken, instead of loading a server it did not start.
- Text and keystrokes can only be sent to `claude` processes, and keystrokes only as named keys or single characters; `open-url` only opens `http`/`https` links; editor, Finder and git GUI only open directories; the screen index must be a small integer.

The token raises the bar but is not a hard boundary against code that already runs as your user. Such code can read the app's memory, or edit `~/.claude-control/config.json`, whose `initialCommand` runs in every new session the app creates. Anyone holding the token can run any command the same way.

### Session summaries

The Summarize button sends the end of each visible session's conversation (at most 12,000 characters of the latest messages, with tool calls reduced to their names) to `claude -p` on Haiku, through your Claude Code login and provider settings (Bedrock, Vertex or a gateway set in `settings.json` apply too). Each call:

- gets the conversation on stdin, never as a command-line argument, so `ps` does not show it;
- runs from the temp directory with no tools (`--tools ""`) and in `--safe-mode`: no `CLAUDE.md`, hooks, plugins, skills or MCP servers; it is not saved as a session;
- gets its instructions as the system prompt, with the conversation fenced as data in the message, and must answer in a fixed JSON schema (`--json-schema`) with a known phase and a short text. Anything else is shown as "No summary", so text inside a transcript cannot change what the card shows beyond the summary itself.

At most 3 calls run at once. Summaries are cached in memory until a session's transcript changes, and a second click while one is running shares that run, so clicking again only re-summarizes sessions that moved on. A summary of a session that has moved on since is dimmed and marked outdated. Each summary costs well under a cent. They are only made when you click; nothing runs in the background.

### Status classification

**Primary (Claude Code's session registry):**

| Status | Registry `status` |
|---|---|
| **Working** | `busy` |
| **Waiting** | `waiting` (a permission prompt or question blocks on you) |
| **Idle** | `idle` |

**Fallback (heuristic, without a registry entry or for an unknown registry status):**

| Status | Condition |
|---|---|
| **Working** | JSONL modified recently AND CPU > 5%, or CPU > 15% |
| **Waiting** | Pending tool use (after 3s settle) or asking for user input |
| **Idle** | Process alive, low activity |
| **Errored** | Last message contains error indicators |
| **Finished** | Process no longer running |

### Architecture

```
Electron shell (macOS native window)
    ↓
Browser (SWR polls /api/sessions every 1s)
    ↓
Next.js API Routes (standalone server)
    ↓
┌──────────────────────────────────────────┐
│  discovery.ts  →  process-utils.ts       │  ps, lsof
│                →  session-registry.ts    │  ~/.claude/sessions → status + transcript
│                →  paths.ts               │  ~/.claude/projects mapping
│                →  session-reader.ts       │  JSONL parsing
│                →  git-info.ts            │  git status, diff, PR detection
│                →  status-classifier.ts   │  Heuristic fallback
└──────────────────────────────────────────┘
```

No database — all state is derived from the process table, Claude Code's session registry, and JSONL transcripts on every request.

## Terminal support

Claude-control auto-detects which terminal each Claude session is running in by walking the process tree. Capabilities vary by terminal:

### Full support

These terminals support tab-level focus, text input, and keystroke sending — clicking "focus" in the dashboard switches to the exact tab running that session.

| Terminal | Focus method | How it works |
|---|---|---|
| [**Terminal.app**](https://support.apple.com/guide/terminal/) | AppleScript (TTY matching) | Matches tabs by TTY, uses System Events for keystrokes. Works out of the box. |
| [**iTerm2**](https://iterm2.com/) | iTerm API with AppleScript fallback | The API matches the exact TTY, including hotkey-window sessions. AppleScript fallback handles regular windows. Native `write text` for keystrokes. |
| [**kitty**](https://sw.kovidgoyal.net/kitty/) | Remote control (Unix socket) | Uses `kitten @` IPC to resolve window by PID, then focus by window ID. Supports tmux-in-kitty matching. Requires configuration (see below). |
| [**WezTerm**](https://wezfurlong.org/wezterm/) | CLI (`wezterm cli`) | Uses `wezterm cli` to list panes, focus by pane ID, and send text directly. Works out of the box. |
| [**cmux**](https://cmux.dev/) | AppleScript (panel ID) | Reads cmux's native session JSON to resolve TTY → panel ID, then focuses via AppleScript. Works out of the box. |

#### iTerm2 hotkey window configuration

Hotkey-window tab focus requires **iTerm2 → Settings → General → Magic → Enable Python API**. If the API is disabled or unavailable, Claude Control silently uses the AppleScript fallback, which still handles regular iTerm windows but cannot see hotkey windows.

#### kitty configuration

kitty requires remote control to be enabled. Add the following to `~/.config/kitty/kitty.conf`:

```conf
allow_remote_control socket-only
listen_on unix:/tmp/kitty-{kitty_pid}
```

**You must restart kitty** after making these changes (`listen_on` is not reloaded on config refresh).

- **`allow_remote_control socket-only`** — Allows external programs to control kitty via the Unix socket, while preventing programs running *inside* kitty (e.g. scripts you run) from doing so. This is the recommended security setting.
- **`listen_on unix:/tmp/kitty-{kitty_pid}`** — Creates a socket at `/tmp/kitty-<pid>` that claude-control uses to send commands. The `{kitty_pid}` placeholder ensures each kitty instance gets its own socket.

To verify it's working, run this inside kitty:

```bash
kitten @ ls
```

If it outputs JSON with your windows and tabs, remote control is active. Without these settings, claude-control falls back to basic app activation (no tab selection).

### Basic support

These terminals are detected and can be activated, but focus goes to the app — not a specific tab. Text and keystrokes are sent via macOS System Events.

| Terminal | Notes |
|---|---|
| [**Ghostty**](https://ghostty.org/) | Has AppleScript support since v1.3 but lacks PID/TTY properties for tab matching ([#10756](https://github.com/ghostty-org/ghostty/issues/10756)). Full support expected when 1.4 ships. |
| [**Warp**](https://www.warp.dev/) | No tab-level IPC available. |
| [**Alacritty**](https://alacritty.org/) | No tabs by design — use tmux for multi-session workflows. |

> **Tip:** For any terminal with basic support, enabling **tmux integration** gives you full per-session control. Claude-control sends commands directly to tmux panes via `send-keys`, bypassing the terminal entirely.

## First-time setup

On first launch, the app will ask you to select your code directory (the parent folder containing your git repos, e.g. `~/Code`). This is stored in `~/.claude-control/config.json` and used for the repo picker when creating new sessions.

You can add multiple code directories. The app scans up to two levels deep for git repositories.

## Project structure

```
├── electron/
│   └── main.js                  # Electron main process
├── src/
│   ├── app/
│   │   ├── page.tsx             # Dashboard
│   │   ├── session/[id]/        # Session detail view
│   │   ├── settings/            # Settings page
│   │   └── api/                 # API routes (sessions, actions, repos, PR status)
│   ├── components/              # React components
│   ├── hooks/                   # SWR hooks, keyboard shortcuts, notifications
│   └── lib/                     # Core logic (discovery, git, JSONL parsing)
├── scripts/
│   ├── prepare-build.js         # Assembles standalone Next.js app
│   └── after-pack.js            # Copies into Electron resources
└── public/
    └── icon.png
```

## Tech stack

- **Electron** — Native macOS window with hidden title bar
- **Next.js 16** (App Router, standalone output) — Serves both API and UI from a single process
- **TypeScript** (strict)
- **Tailwind CSS 4** — Dark theme
- **SWR** — Client-side polling with 1-second intervals

## Contributing

PRs welcome! To get started, clone the repo and run `npm run electron:dev` — that's it.

Some areas that could use work:
- Linux/Windows support (currently macOS-only due to AppleScript usage)
- Session history and cost/token tracking
- See [IDEAS.md](IDEAS.md) for more feature ideas

## License

MIT
