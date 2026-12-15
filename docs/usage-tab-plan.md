# Usage tab (Manager) — plan

> Status: done (9fbc8f4, 65896c1). It became a panel opened from the icon rail rather than a Manager tab; the menu-bar widget (f7a3d99) reads the same data. Kept as the design record.

Goal: a "Usage" tab in the Manager showing the Claude plan quota and per-task token use, live.

## Data source: Claude Code's statusLine

Claude Code (2.1.x) runs the `statusLine.command` from `~/.claude/settings.json` on every re-render and pipes
a JSON on stdin with, among others: `session_id`, `transcript_path`, `cwd`, `model.display_name`,
`cost.total_cost_usd`, `context_window` (`total_input_tokens`, `total_output_tokens`, `context_window_size`,
`used_percentage`, `current_usage`…) and, for claude.ai subscriptions, `rate_limits.five_hour` /
`rate_limits.seven_day` (`used_percentage`, `resets_at`). Field names: verify against a real payload (log
one) and handle any of them being missing.

1. **Reporter script.** Like the hook scripts stackd already installs (see `src/providers/shared/JsonHookInstaller.ts`,
   `src/server/HookServer.ts`, `src/mcp/discovery.ts`): a script under stackd's config dir that reads stdin,
   POSTs it to HookServer at a new route (e.g. `POST /statusline`, same token/discovery as `/hook`, fire and
   forget, short timeout, never blocks or fails Claude), then prints a short line
   (e.g. `5h 82% · wk 61% · ctx 64%`) or the output of the user's previous statusline command if we wrapped one.
2. **Install.** stackd sets `statusLine` in `~/.claude/settings.json` to the reporter when it is absent. If the user
   already has a non-Stack `statusLine`, keep it: store its command and have the reporter run it with the same stdin
   and print its output (wrap). Uninstall/restore path mirrors the hooks. Report it in Diagnostics (`doctor`).
3. **UsageStore (stackd, no vscode).** Keyed by `session_id` → task via `AgentSessionManager`'s `sessionId`
   (fall back to `cwd` → worktree). Keeps: latest snapshot per session (model, input/output tokens, context %),
   latest global `rate_limits` (+ when seen), and a series of token deltas per task in 15-minute buckets for the
   current 5-hour window (persist in the JSON store so restarts keep it). Projection: from the last ~30 min rate of
   `five_hour.used_percentage`, the time it reaches 100% (null if it won't before `resets_at`).
4. **API.** Add `usage` to the `GET /state` snapshot (or its own `GET /usage` + SSE event — pick whichever fits
   `src/daemon/api.ts` better), typed in shared types the desktop already imports.
5. **Desktop tab.** A non-terminal "Usage" tab at the end of the Manager's tabs (`desktop/src/App.tsx` ~L760/781),
   rendering design C: 4 tiles (5h session %, week %, tokens today + cache share if available, "runs out at"),
   stacked bars per 15 min per task with dashed projected slots, a per-task table (task, model, input, output,
   context %, share of session), colors from `desktop/src/theme/darcula.css` vars. Empty states: "No usage yet"
   and "Plan limits unavailable (API key or not reported)". Component in `desktop/src/usage/`.
6. **Guard toggle (90%).** Setting `usageGuardPercent` (default off). When on and `five_hour` ≥ threshold:
   `createTask`/`spawnAgent` refuse with a clear message and a notification fires once per window. Don't pause
   running agents in this pass.

opencode: no rate limits; skip it in this pass (tasks still listed, tokens "—").

## Done when

`npm run compile`, `npm test`, `npx tsc --noEmit` pass; desktop `npm run build` (in `desktop/`) passes; unit tests
for UsageStore (bucketing, mapping, projection) and the statusline install/wrap; CHANGELOG `[Unreleased]` entry.
No commit.
