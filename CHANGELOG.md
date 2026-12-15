# Changelog

All notable changes to Stack are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased] — v1

Stack is now a macOS desktop app over a background daemon, `stackd`. Migration steps are in the README ("Migrating from the VS Code extension").

### Removed (breaking)

- **The VS Code extension.** The desktop app (`Stack.app`) and `stackd` are the only clients. Features that only existed in VS Code are gone with it: editor tab scoping, search scoping, focus mode, session tabs, the walkthrough, and the `Stack:` commands.
- **Docker support.** Compose up/down, container badges, `STACK_COMPOSE_PROJECT`/`COMPOSE_*` env and the compose block of `stack_env` are removed. A `docker` key is ignored.
- **PR/CI status, per-worktree ports, debug port and .vscode files, branch drift.** Stack no longer polls `gh` for a task's pull request and checks (no PR chip, no `pr` in `stack_status`, no merged-PR "Clean up"); no longer hands out ports per worktree (`ports`, `basePort`, `portStride`: no `*_PORT` env for scripts and agents, no ports in `stack_env` or `stack_status`, no port chips); no longer has a debug port or writes `.vscode/launch.json` / `.vscode/settings.json` into worktrees (`debugBasePort`, `debugTemplate`; files already written are left alone); and no longer reports how far a branch is ahead of or behind its upstream and base, nor fetches the base on "check again". Those keys are ignored in `settings.json` and skipped without a warning in `.stack/config.json`, and stored tasks drop their old debug port on load. The delete warning about uncommitted changes and unpushed commits stays: it is now read from git when you delete (`git status` and one count of the commits the upstream, or the base, does not have), not from a watcher. The row's +added −removed and the "ready for review" grouping still follow the worktree's changes.
- **Sidebar styles.** Aside is the only style. `sidebarStyle` is ignored.
- **Codex support.** Stack runs Claude Code and opencode only. A `codexCommand` setting is ignored, and a `defaultProvider` of `codex` falls back to Claude. State saved by an earlier version loads as before: a task whose agent was Codex is kept, a Codex window that is still running shows as a plain terminal, and a Codex conversation is not offered for resume. On its first start, stackd removes Stack's own hook entries from `~/.codex/hooks.json` (if the file exists) and leaves other tools' hooks and the rest of the file untouched.

### Added

- **Stack desktop app (macOS).** `Stack.app`, built from `desktop/` with Tauri. It has tasks and agent terminals in one window, the Manager, Full / Half / Float modes, notifications, a menu-bar item and global shortcuts. It starts stackd when it opens. It shows a banner with **Restart** when the running stackd is from another build. "Start stackd at login" installs a launchd user agent.
- **stackd replaces the extension's hooks.** Hook entries pointing at the extension's `notify.sh` in `~/.claude/settings.json` are replaced, not left behind. The extension's tasks are imported once.
- **Settings → "Stack tools in Claude Code".** Shows whether Claude Code's `stack` MCP server is this stackd's, and registers it at user scope, together with the `/stack` skill and commands.
- **Code tab.** Click a task's title, beside its session tabs, to browse its worktree: the files it changed, a file tree, quick open (⌘P), and go to definition / find references for PHP (Phpactor, set `phpactorPath` or put `phpactor.phar` in `~/.config/stack/tools/`) and JS/TS. A file or a line clicked in the Review opens there. Read-only.
- **Resume.** A task whose tmux session did not survive a reboot reopens its agent's conversation (`claude --resume`, `opencode --session`).
- **Diagnostics.** Settings → Diagnostics and `node dist/stackd.js doctor` check tmux, Node ≥ 20, the stackd version and socket, the hooks, the MCP registration and the agent CLIs. **Copy** gives the results as text for an issue.
- **Manager at the side or at the bottom.** In Full, the button at the end of the Manager's tabs moves it between a column beside the session and a panel under it. The choice and the panel's height are remembered.
- **Usage tab.** A Usage panel, opened from the icon rail on the right edge of the window docks beside the Manager column in Full (in Half and Float it opens over the session area instead), resizable (its width is remembered) and closed by the icon again or Esc. The icon shows a badge with the session percentage from 80%. It shows your Claude plan quota and where the tokens go: the 5-hour session and weekly percentages with their reset times, tokens today (and how much came from the cache), when the session runs out at the current pace, tokens per 15 minutes by task for the current window (with projected slots), and a table of model, input, output, context and share per task. The plan limits come from Claude Code's status line and the token counts from the conversation transcripts it names (read incrementally from `~/.claude/projects`, each reply counted once, by its own timestamp): stackd sets `statusLine` in `~/.claude/settings.json` to a small reporter (`<config dir>/statusline.sh`). If you already had a command status line it is kept and still printed (Stack wraps it, and takes it out again on uninstall); Diagnostics checks it. Plan limits show only for claude.ai subscriptions that report them; opencode tasks are listed without numbers.
- **Icon rail.** In every mode, a narrow rail on the window's right edge holds the window-mode menu (Full / Half / Float, as ⇧⌘M) and the Usage toggle.
- **Session in the menu bar.** The menu-bar item shows the 5-hour session (see the popover below). It is hidden while no limit is known.
- **Menu-bar popover.** A left click on the menu-bar item opens a small window (340 px, under the icon, hides when it loses focus) instead of the menu; right click keeps the native menu. It shows the 5-hour session ("Sesión 32%", the reset hour, the week, a bar split by each task's share), one row per task (a double ring: share of the session outside, context inside and red from 80%; "Te necesita / Trabajando / Para revisar / En espera"; click to open it in Stack), a line to send a message to the Manager's agent, and "Abrir Stack" / "Nueva tarea". The icon is now a ring drawn with the session's percent, and the title is the number of tasks needing you, else "32%", with the hour it runs out from 80% ("85% · 7:40"). Desktop only.
- **Run-out alert.** When the 5-hour limit will run out within 30 minutes, before it resets, stackd notifies once per window ("Claude session runs out at 17:55"). Notifications have no buttons and Stack cannot pause agents yet, so the text points to the Usage panel. It follows "notify on attention".
- **Context chip.** A task row shows an amber "ctx 86%" chip when its live agent has 80% or more of its context window used ("Context almost full; the agent will compact soon"). Desktop only.
- **Usage guard.** The `usageGuardPercent` setting (0 = off; the Usage tab has a switch for 90) refuses `createTask`, `spawnAgent` and the Manager's task and agent tools once Claude's 5-hour limit reaches it, with the reset time in the message, and notifies once per window. Running agents are not paused.

### Changed

- **Allow checks before it answers.** `respondPermission` sends nothing unless the agent is still asking, its request is the one shown (`expect`), and a permission prompt is on its screen. The Float list and the menu-bar item show the command being allowed.
- **Agent state survives stackd restarts.** A working agent comes back working, and the "took a turn" flag is persisted.
- **A new look for the desktop app.** The window is a grey ground with rounded panels on it (tasks, session, Manager); tabs are pills and the gaps between panels are the splitters. The colours are a Darcula skin (`desktop/src/theme/darcula.css`), with JetBrains Mono when it is installed; a light skin, Niebla, is in the same folder and is chosen in `desktop/src/main.tsx`. The terminal lifts low-contrast text (xterm's `minimumContrastRatio`), so an agent's dimmed text stays readable.
- **No New task button in the sidebar's header.** Tasks are created through the Manager; the button of the empty state stays.
- **The trash button spins while the delete is checked.** Until stackd answers with what deleting would lose, the task's trash icon turns and cannot be pressed again.

### Fixed

- **Clicking a session in the sidebar's Manager card switches the Manager to it.** It used to be treated as a task and fell back to the first one.

## [0.2.1] — 2026-11-04

### Fixed

- **The control session opens again from the sidebar.** Clicking its card did nothing: it is not a worktree, so the switch that reveals a worktree's terminal skipped it, and once its tab was closed or its agent had exited the only way back was a new window. A click now reopens its terminal, and starts a new agent when the old one has exited.

## [0.2.0] — 2026-10-28

### Added

- **`stack_delete_task` (MCP) and `/stack-task-remove`.** The manager agent can now tear a task down itself: agent session, tmux windows, teardown script, docker stack, the git worktree, and — only with `delete_branch: true` — its local branch. No confirm dialog (the sidebar's "Delete" still asks); the manager agent is expected to check `stack_status` first.
- **A standing control session, pinned above the task list.** One per window, started automatically and kept to a single agent — not a git worktree (no branch, no diff, not in `stack_status`/`stack_delete_task`/reconcile), just the Stack MCP tools and a place that is always on screen instead of one more row among the tasks. Reattaches to its existing tmux session on reload instead of spawning a second one.
- **`stack_send_to_agent` wakes an idle task.** A task with no agent running (never started, or exited) now gets one launched with your message as its first prompt, instead of being refused — the result says `launched` rather than `delivered`.
- **`stack.promptPrefix`.** Text prepended to the first prompt of every agent you launch — new tasks, the control session, a woken idle task — and sent on its own when there is no other prompt. For reminders a fresh agent would not pick up otherwise, such as which skill to check first. A personal setting, not part of `.stack/config.json`.

## [0.1.1] — 2026-10-23

### Fixed

- **Stack no longer holds `.git/index.lock`.** Its background `git status` and `git diff` refreshed the index as a side effect, taking the lock every few seconds on every worktree — and its own watcher saw that write and ran status again — so your `git commit`, `checkout` or `rebase` failed with "index.lock: File exists". Every git command Stack runs now sets `GIT_OPTIONAL_LOCKS=0`, like VS Code's own git extension.

## [0.1.0] — 2026-10-18

First release.

### Added

- **Manager agent (MCP).** Stack is now an MCP server, so a Claude Code session — the VS Code panel with your Jira and Slack servers, say — can turn tickets into tasks and run them: `stack_status`, `stack_create_task` (idempotent per ticket, branch `<KEY>-<slug>`, the ticket's text handed to the worker as data), `stack_send_to_agent`, `stack_read_agent`, `stack_wait` (event-driven, up to 110 s), `stack_env` and `stack_request_review`. **Stack: Enable Manager (MCP)** registers it with Claude Code (user scope); **Stack: Disable Manager (MCP)** removes it. Claude and Codex agents Stack starts get it for their own task, beside your own servers. Each window answers on 127.0.0.1 with a per-window token from a 0600 discovery file the server reads by itself; requests from browsers are refused. A task created from a ticket shows the key as a small chip next to its name (all three sidebar styles), and an agent that asks for review moves to *Ready for review* with its summary as the row's line.
- **A terminal tab per session.** An agent and a shell of the same worktree no longer take turns in one terminal: each session opens in its own tab (`<worktree> · <session>`), which you can drag into another editor group, resize and reorder like any editor. Clicking a session's row brings its tab forward, **Stack: Open Session to the Side** moves the focused one beside the active group, killing a session closes its tab, and a dropped screenshot or `Cmd+Alt+V` goes to the session whose tab it landed in. `"stack.sessionTabs": "single"` keeps the one-terminal-per-worktree layout.
- **Three sidebar styles**, switchable live with `stack.sidebarStyle`, **Stack: Switch Sidebar Style** or the settings panel: `aside` (monochrome, one lime accent), `claude` (terracotta, worktrees grouped by what they need from you) and `mission` (state counters that filter, an attention queue, cards with a metadata grid). All three show the same things and offer the same actions; worktrees are grouped as needs you / ready for review / working / idle / missing, with the diff size, the age in that state, and the agent's own question when it asks for permission.
- **A worktree whose folder is gone** now shows under "Missing" with a **Forget** button, instead of silently vanishing.
- **Docker state on the sidebar**: the stack's start/stop is disabled while Stack is working on it, a failed start shows compose's error on the worktree, and a docker daemon that is down says so in the health strip instead of looking like an empty stack.
- **The window is named after the project**: "aside (Workspace)" instead of "Untitled (Workspace)". When the first worktree folder (or the main folder's branch label) turns a single-folder window into a workspace, Stack writes a `<repo>.code-workspace` into the repository's `.git/stack/` (inside the trusted repo, so the window does not open in Restricted Mode, and invisible to git) and opens that — the same single restart as before, no extra reload. The file holds the folders Stack adds (main first, then the worktrees) and your workspace-level `stack.*` settings; the window's Stack state (selected worktree and the like) comes along, and agents re-attach from tmux. A window that is already "Untitled (Workspace)" is asked once per repository (**Name it** / **Not now**, remembered); **Stack: Name This Workspace** does it any time. Reopening the folder later goes back to the same file. If the file cannot be written, Stack does what it did before and says why in the Stack output.
- **Stack: Focus Next Worktree Needing Attention** (`Cmd+Alt+J`) walks the attention queue, longest-waiting first, and lands where the work is: the terminal of an agent that is asking, the Review panel of one that has finished.
- **A redesigned Review panel.** It wears your theme's own diff colours (added, removed, and the words that changed inside a line), with quiet hunk headers, a sticky header per file with a status pill and `+N −M`, and **Viewed** / collapse per file (remembered). The file list is a folder tree (single-child chains folded: `agent/src/brain`) with full names, a filter, comment badges and the current file highlighted as you scroll. Long lines scroll sideways per file with the line numbers pinned, or wrap with the **Wrap** toggle. Keyboard: `j`/`k` files, `n`/`p` changes, `c` comments on the line under the pointer, `Cmd+Enter` adds a comment (or sends them), `/` filters, `?` lists them. The accent follows `stack.sidebarStyle`, live. Large diffs stay quick: files are built only near the viewport, and generated or very large files start collapsed behind a "Show diff" button.
  - The prompt sent to the agent now says whether a line number is from the old file or the new one, and names the old path of a renamed file.
  - A refresh button re-reads the diff, and switching between branch and working tree keeps the comments whose line is still in the diff instead of dropping them all.
- **Worktree manager** in the sidebar — create, rename, and delete git worktrees, branching off a configurable base (`stack.defaultBaseBranch`, default `develop`) rather than whatever the main checkout happens to be parked on. The Explorer's root folder is labelled by its branch, like the sidebar, instead of by the directory name.
- **AI agents per worktree** — launch Claude Code, Codex CLI or opencode (pluggable providers); multiple agent and shell sessions per worktree, each tracked separately. The card's split button starts your primary agent and its chevron opens an in-sidebar menu for the others, dimming any whose command is not on `PATH`.
- **tmux-backed sessions** that survive VS Code window reloads and reconnect automatically. If tmux is missing, the Worktrees view says so and installs it in one click.
- **New agent panel** — a full editor page, not a modal squeezed into the sidebar: title, base branch, and room to write the task. It opens on its own when a repository window has no tabs open. Creating a worktree selects it the way clicking its card would, its terminal appears at once so the agent's boot is watched rather than waited out, and the first prompt is pasted whole and submitted only once the agent's own `SessionStart` hook says it is listening — never through the shell, so `${...}` and backticks survive intact.
- **State at a glance** — per-session status with live task titles, a sidebar attention badge, and an optional native notification when an agent needs you.
- **Active-worktree scoping** for text search, Quick Open, and breakpoints — plus editor tabs and terminals via the opt-in `stack.focusMode`.
- **Instant worktree switching** — switching reveals the target worktree's agent terminal without tearing down tabs or terminals, so there is no flicker and VS Code keeps your tab order. `stack.focusMode` restores the clean-slate behaviour (close and reopen everything) for those who prefer it.
- **Diff review panel** comparing against the branch the worktree was actually cut from, with per-line comments fed straight back to the agent.
- **Screenshots go where you drop them.** Drop an image onto an agent's terminal and Stack hands it to that agent — the one you dropped on, not merely the active one — leaving images you opened on purpose alone; a toast offers "Open instead". `Cmd+Alt+V` in the agent's terminal attaches the latest screenshot from your screenshots folder.
- **Settings panel** behind the gear beside **+**: one editor page for everything Stack can be told. The project half (worktree folder, base branch, setup/teardown scripts, a Docker stack per worktree, a debugger per worktree) saves to `.stack/config.json`; the personal half (primary agent and its commands, notifications, focus mode, search scoping) saves to your own VS Code settings. It prefills from the repository — compose files and the `${HTTP_PORT}`-style variables inside them, the language stack for a debugger preset (Node, PHP/Xdebug, Python, Go) — offers native file pickers, writes starter scripts on request, reads the saved file back through the same validator the extension uses, and says when your own settings.json overrides the file for this repo.
- **Per-worktree debugging** — a `launch.json` generated per worktree on a unique debug port, from a template you control; any debugger VS Code supports, Node by default.
- **Per-worktree Docker** orchestration with auto-generated, collision-free ports (opt-in). Ports are validated by binding them, so a slot is only handed out when the whole block is actually free on the machine, and checked again just before a stack comes up; a worktree whose port was taken in the meantime moves to a free slot instead of failing inside `docker compose`. Each card lists the ports it owns, clickable to open `http://localhost:<port>`.
- **Per-worktree setup/teardown scripts** with `STACK_*` environment variables.
- **Committable repo configuration** — `.stack/config.json` carries the settings that describe the project so a teammate who clones the repo inherits a working setup. Precedence is your own explicit setting, then the repo file, then the shipped default; per-user settings such as which agent you prefer are refused rather than silently applied.
- **Drift against the base branch** — each card shows how far its branch has fallen behind the one it was cut from (`origin/develop ↓12`), a different question from ahead/behind against your own upstream. Stack never fetches on its own; it names which ref it compared against and fetches only when you click the row.
- **Renameable sessions** and **shell sessions that say what they are running** (`npm`, `vim`, `psql`), read from tmux.
- **A Get started walkthrough** (opens on install; later under Help → Welcome, or `Stack: Getting Started`), and a one-time offer, per repository, to set up Docker and debugging when Stack first sees a compose file or a PHP stack.

[Unreleased]: https://github.com/ricardomoratomateos/stack/compare/v0.2.1...HEAD
[0.2.1]: https://github.com/ricardomoratomateos/stack/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/ricardomoratomateos/stack/compare/v0.1.1...v0.2.0
[0.1.1]: https://github.com/ricardomoratomateos/stack/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/ricardomoratomateos/stack/releases/tag/v0.1.0
