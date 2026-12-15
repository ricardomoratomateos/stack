# Stack desktop

A native macOS window for Stack: worktrees, agent terminals, a Manager strip, notifications, Claude usage, a menu-bar widget. It is a client of `stackd`, the Stack core (see the [root README](../README.md)).

## Prerequisites (fresh Mac)

- macOS 12+ (the bundle's minimum), Apple silicon or Intel.
- Xcode Command Line Tools: `xcode-select --install` (also gives you git).
- Node 20+ (stackd is built for node20; it runs on your own Node, it is not bundled).
- Rust via rustup: `curl https://sh.rustup.rs -sSf | sh`, then `. "$HOME/.cargo/env"` (cargo is not on the default PATH).
- tmux (`brew install tmux`).
- Agent CLIs on your login shell's PATH: `claude` and/or `opencode`.

## Build from a fresh clone

```sh
git clone https://github.com/ricardomoratomateos/stack.git && cd stack
npm install                    # root: stackd, MCP bridge
npm --prefix desktop install   # desktop: Vite/React UI + Tauri CLI
. "$HOME/.cargo/env"
```

Root `npm run compile` (esbuild.js) writes `dist/`: `stack-mcp.js` (MCP bridge) and `stackd.js` (daemon). Use `npm run watch` while developing.

### Desktop

Dev mode (hot reload; run `npm run compile` at the root first so `dist/stackd.js` exists):

```sh
cd desktop
npm run tauri dev
```

Release bundle:

```sh
cd desktop
npm run bundle     # = root `npm run compile`, then `tauri build` (first Rust build takes minutes)
```

Output under `desktop/target/release/bundle/`: `macos/Stack.app` and `dmg/Stack_<version>_<arch>.dmg`. `dist/stackd.js` and `dist/stack-mcp.js` are copied into the app (`Contents/Resources/stackd/`). The app is ad-hoc signed (no Developer ID), bundle id `dev.stack.desktop`.

Install:

```sh
cp -R desktop/target/release/bundle/macos/Stack.app /Applications/
```

First open: right-click, **Open**, then **Open** again. If macOS says "damaged": `xattr -dr com.apple.quarantine /Applications/Stack.app`.

Tests: `npm test` (root and `desktop/`); `cargo test` from `desktop/` for the Rust side. CI runs the root's `npm run typecheck` and `npm run test:coverage`, whose thresholds in `vitest.config.ts` are a floor at the current coverage: raise them as tests are added.

## stackd

When the app opens and no daemon answers, it starts one: through the login agent below when it is installed (`launchctl kickstart`), else as one detached run (until you log out or reboot). If that fails, the app says why and offers:

- **Start stackd now**: the same start, again.
- **Start stackd at login**: installs a launchd user agent (`~/Library/LaunchAgents/dev.stack.stackd.plist`, runs at login, restarts after a crash, log in `~/.config/stack/stackd.log`). The same switch is in the menu-bar item's right-click menu; turning it off unloads and removes the agent.

stackd reports its version (the root `package.json`'s, baked in by esbuild); the app, built from the same file, compares. A daemon from another build (the app was updated while stackd kept running) gets a banner, **stackd is an older version — Restart**: the app stops that process (SIGTERM) and starts its own, as above. Agents are not interrupted: they run in tmux sessions, which belong to the tmux server, not to stackd; the new daemon reattaches to them.

stackd runs on your own Node (it is not bundled yet): `STACK_NODE`, else your login shell's `node`, else `~/.nvm`, else Homebrew. The path found is stored in the plist; switch it off and on again after changing Node. Its PATH is your login shell's, so tmux, git and the agent CLIs are found.

Socket: `~/.config/stack/stackd.sock` (state in `~/.config/stack/`). By hand, from the repo root: `node dist/stackd.js serve`; `node dist/stackd.js status [repo]` prints worktrees and sessions. Check the LaunchAgent with `launchctl print gui/$(id -u)/dev.stack.stackd`.

## MCP (Claude Code manager)

stackd hands the bridge (`stack-mcp.js`) to the workers it starts. To use the `stack_*` tools from your own Claude Code session, use **Settings › Stack tools in Claude Code › Register** (stackd registers its copy, `~/.config/stack/stack-mcp.js`, with the node it runs on, and installs the `/stack` skill and commands), or register the bridge yourself: `claude mcp add --scope user stack -- node ~/.config/stack/stack-mcp.js`. Then in Claude Code run `/mcp` and reconnect `stack` (or start a new session).

## Logs

- App: `~/Library/Logs/Stack/app.log`
- stackd: `~/.config/stack/stackd.log` (when started by the app or launchd)

## Shortcuts

| Key | Action |
|---|---|
| `⌃Tab` / `⌃⇧Tab` | Agent switcher (forwards / backwards) |
| `⌥⌘↓` / `⌥⌘↑` | Next / previous worktree |
| `⌘1`..`⌘9` | Select worktree N; again on the selected one cycles its session tabs |
| `⌘0` | Focus the Manager; again cycles its tabs |
| `⌥⌘←` / `⌥⌘→` | Previous / next session tab |
| `⌘⇧J` | Next worktree that needs you |
| `⌘⇧1` / `⌘⇧2` / `⌘⇧3` | Full / Half / Float |
| `⌘⇧M` | Cycle window mode (Full → Half → Float) |
| `⌘F` / `⌘⇧F` | Search the code: find in the file, Find in Path (opens the task's Code tab) |
| `⌘⇧0` | Expand / collapse the Manager |
| `⌘⇧Enter` | Maximize |
| `⌘,` | Settings |
| `⌘⇧[` / `⌘⇧]` | Previous / next |

Global (anywhere): `⌃⌥⌘J` next needing you, `⌃⌥⌘M` Manager, `⌃⌥⌘S` show/hide Stack, `⌃⌥⌘F` Float (again to hide).

## Window modes

- **Full**: sidebar, session area and Manager.
- **Half**: snaps to the left/right half of the screen, narrow sidebar, the Manager as a bottom strip with its last lines.
- **Float**: always-on-top compact list; Allow a permission prompt straight from it.

Notifications ("needs you") have no action buttons for now (no Developer ID): clicking one focuses that session; Allow lives in the Float list and the menu-bar item's right-click menu.

## Menu bar and usage

- **Menu-bar item**: a ring with the 5-hour session percent. Beside it, the number of tasks that need you, else the percent (from 80%, also the hour it runs out: `85% · 7:40`).
- **Left click**: a small widget (`desktop/tray.html`, `src/tray/`): the session and week quota, a bar split by task, one row per task that needs you, works, awaits review or spent this window (outer ring: its share of the session; inner ring: its context, red from 80%), the idle rest counted in one line, and an input that sends to the Manager's agent. Click a row to open that task. It hides when it loses focus.
- **Right click**: the native menu: tasks that need you (with Allow) and ready for review, Show Stack, Manager, Full / Half / Float, Settings, Do not disturb, Start stackd at login, Quit.
- **Usage panel**: the second icon of the rail on the window's right edge. Quota, tokens per 15 minutes by task, a per-task table, and the 90% guard switch.

The numbers come from Claude Code's status line: stackd installs a small reporter as `statusLine` in `~/.claude/settings.json` (wrapping yours, if you had one). Plan limits appear only for claude.ai subscriptions.

## Troubleshooting

- **Terminal stuck on "Connecting…"**: tmux is not found or the locale is not UTF-8. Install tmux (`brew install tmux`) so it is on the PATH of your login shell, then relaunch. The app, when opened from Finder, has a bare PATH; try `open -a Stack` from a terminal where `tmux -V` works.
- **Blank terminal**: select another tab and back (or resize the window) to force a redraw; check `~/Library/Logs/Stack/app.log`.
- **No worktrees / "start stackd" buttons**: stackd is not running. Use **Start stackd now**, or `node dist/stackd.js serve` from the repo root; read `~/.config/stack/stackd.log`. "Node.js was not found" means set `STACK_NODE` or install Node 20+.
- **Stale agent paths after changing Node**: switch "Start stackd at login" off and on again (the plist stores the node path).
