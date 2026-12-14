import * as fs from 'node:fs';
import * as path from 'node:path';
import { CLAUDE_SETTINGS_PATH } from '../constants';
import { readJsonObject, writeFileAtomic } from '../providers/shared/configFile';

/**
 * The reporter Claude Code runs as its `statusLine`.
 *
 * Like notify.sh it is byte-for-byte stable and holds no endpoint: the daemon's
 * URL is read at run time from the `routes/<worktree>` file or `hook-url`, the
 * payload is forwarded untouched, and the daemon decides what to print (a
 * `stack-reply:` body, as for hooks). If the user already had a statusLine,
 * `statusline-prev.cmd` holds its command: it is run with the same stdin and
 * its output is what Claude Code shows, so wrapping costs them nothing.
 * Never fails and never waits long: a status line re-renders constantly.
 */
export const STATUSLINE_HEADER = '# Stack statusline reporter — generated, do not edit manually.';

export const STATUSLINE_SCRIPT = `#!/bin/bash
${STATUSLINE_HEADER}
#
# Claude Code's statusLine command: reports usage (rate limits, tokens) to
# stackd and prints a short line, or the output of the statusline Stack wrapped.
DIR="$(dirname "$0")"
PAYLOAD=$(cat)

ANSWER=""
if command -v curl >/dev/null 2>&1; then
  WORKSPACE_ID="\${STACK_WORKSPACE_ID:-}"
  ROUTE=""
  case "$WORKSPACE_ID" in
    ""|*[!A-Za-z0-9_-]*) ;;
    *) ROUTE=$(cat "$DIR/routes/$WORKSPACE_ID" 2>/dev/null) || ROUTE="" ;;
  esac
  FALLBACK=$(cat "$DIR/hook-url" 2>/dev/null) || FALLBACK=""
  TRIED=" "
  for URL in "$ROUTE" "\${STACK_HOOK_URL:-}" "$FALLBACK"; do
    [ -n "$URL" ] || continue
    case "$TRIED" in *" $URL "*) continue ;; esac
    TRIED="$TRIED$URL "
    ANSWER=$(printf '%s' "$PAYLOAD" | curl -sf --connect-timeout 1 --max-time 1 \\
      -X POST "$URL/statusline" \\
      -H "Content-Type: application/json" \\
      -H "X-Stack-Workspace: $WORKSPACE_ID" \\
      -H "X-Stack-Pane: \${TMUX_PANE:-}" \\
      --data-binary @- 2>/dev/null)
    case $? in
      7|22) ANSWER=""; continue ;;
    esac
    break
  done
fi

PREV=$(cat "$DIR/statusline-prev.cmd" 2>/dev/null) || PREV=""
if [ -n "$PREV" ]; then
  printf '%s' "$PAYLOAD" | sh -c "$PREV"
  exit 0
fi
case "$ANSWER" in
  stack-reply:*) printf '%s\\n' "\${ANSWER#stack-reply:}" ;;
esac
exit 0
`;

/** `5h 82% · wk 61% · ctx 64%`, from whichever of them the payload carries; '' when none. */
export function statuslineText(payload: Record<string, unknown>): string {
  const o = (v: unknown) => (v && typeof v === 'object' ? (v as Record<string, unknown>) : undefined);
  const pct = (v: unknown): string | undefined => {
    const n = o(v)?.['used_percentage'];
    return typeof n === 'number' && Number.isFinite(n) ? `${Math.round(n)}%` : undefined;
  };
  const limits = o(payload['rate_limits']);
  const parts = [
    ['5h', pct(limits?.['five_hour'])],
    ['wk', pct(limits?.['seven_day'])],
    ['ctx', pct(payload['context_window'])],
  ].filter((p): p is [string, string] => p[1] !== undefined);
  return parts.map(([k, v]) => `${k} ${v}`).join(' · ');
}

export type StatuslineState = 'installed' | 'wrapped' | 'missing' | 'foreign' | 'error';

export interface StatuslineStatus {
  file: string;
  state: StatuslineState;
  /** The user's own command Stack wraps, when `wrapped`. */
  wrapped?: string;
  error?: string;
}

/**
 * Puts the reporter in `statusLine` of `~/.claude/settings.json`.
 *
 * - No statusLine: ours is set.
 * - A statusLine of the user's (a `command`): ours replaces it and its command is
 *   kept, in `statusline-prev.json` (to put back, whole) and `statusline-prev.cmd`
 *   (what the script runs). Idempotent: ours already there changes nothing.
 * - Any other shape: left alone (state `foreign`).
 */
export class StatuslineInstaller {
  readonly scriptPath: string;
  private readonly prevJson: string;
  private readonly prevCmd: string;

  constructor(storagePath: string, private readonly settingsPath: string) {
    this.scriptPath = path.join(storagePath, 'statusline.sh');
    this.prevJson = path.join(storagePath, 'statusline-prev.json');
    this.prevCmd = path.join(storagePath, 'statusline-prev.cmd');
  }

  static forHome(storagePath: string, home: string): StatuslineInstaller {
    return new StatuslineInstaller(storagePath, path.join(home, CLAUDE_SETTINGS_PATH));
  }

  private get command(): string { return `"${this.scriptPath}"`; }

  /** Ours iff it runs our script, or a statusline.sh Stack wrote somewhere else (an older config dir). */
  private isOurs(sl: unknown): boolean {
    const c = (sl as { command?: unknown } | null)?.command;
    if (typeof c !== 'string') return false;
    if (c.includes(this.scriptPath)) return true;
    const m = /^"([^"]+)"/.exec(c.trim()) ?? /^(\S+)/.exec(c.trim());
    if (!m || path.basename(m[1]) !== 'statusline.sh') return false;
    try { return fs.readFileSync(m[1], 'utf8').split('\n', 3).includes(STATUSLINE_HEADER); } catch { return false; }
  }

  /** Throws ConfigFileError when settings.json cannot be edited safely; the file is then untouched. */
  install(): StatuslineState {
    this.writeScript();
    const settings = readJsonObject(this.settingsPath, 'install its status line');
    const sl = settings['statusLine'];
    if (sl !== undefined && sl !== null && this.isOurs(sl)) {
      return fs.existsSync(this.prevCmd) ? 'wrapped' : 'installed';
    }
    if (sl === undefined || sl === null) {
      this.dropPrev();
      settings['statusLine'] = { type: 'command', command: this.command };
      this.write(settings);
      return 'installed';
    }
    const cur = sl as Record<string, unknown>;
    if (typeof sl !== 'object' || Array.isArray(sl) || cur['type'] !== 'command' || typeof cur['command'] !== 'string' || !cur['command'].trim()) {
      return 'foreign';
    }
    fs.mkdirSync(path.dirname(this.prevJson), { recursive: true });
    fs.writeFileSync(this.prevJson, JSON.stringify(cur, null, 2));
    fs.writeFileSync(this.prevCmd, cur['command']);
    settings['statusLine'] = { ...cur, type: 'command', command: this.command };
    this.write(settings);
    return 'wrapped';
  }

  /** Takes ours out: the wrapped statusLine goes back as it was, otherwise the key is removed. */
  uninstall(): void {
    if (!fs.existsSync(this.settingsPath)) return;
    const settings = readJsonObject(this.settingsPath, 'remove its status line');
    if (settings['statusLine'] !== undefined && this.isOurs(settings['statusLine'])) {
      let prev: unknown;
      try { prev = JSON.parse(fs.readFileSync(this.prevJson, 'utf8')); } catch { prev = undefined; }
      if (prev && typeof prev === 'object') settings['statusLine'] = prev;
      else delete settings['statusLine'];
      this.write(settings);
    }
    this.dropPrev();
  }

  /** What install() would change, read only. */
  status(): StatuslineStatus {
    const status: StatuslineStatus = { file: this.settingsPath, state: 'missing' };
    try {
      const sl = readJsonObject(this.settingsPath, 'check its status line')['statusLine'];
      if (sl === undefined || sl === null) return status;
      if (this.isOurs(sl) && fs.existsSync(this.scriptPath)) {
        if (fs.existsSync(this.prevCmd)) return { ...status, state: 'wrapped', wrapped: fs.readFileSync(this.prevCmd, 'utf8') };
        return { ...status, state: 'installed' };
      }
      return { ...status, state: 'foreign' };
    } catch (e) {
      return { ...status, state: 'error', error: e instanceof Error ? e.message : String(e) };
    }
  }

  private write(settings: Record<string, unknown>): void {
    writeFileAtomic(this.settingsPath, JSON.stringify(settings, null, 2), { backup: true });
  }

  private dropPrev(): void {
    for (const f of [this.prevJson, this.prevCmd]) fs.rmSync(f, { force: true });
  }

  private writeScript(): void {
    if (fs.existsSync(this.scriptPath) && fs.readFileSync(this.scriptPath, 'utf8') === STATUSLINE_SCRIPT) return;
    fs.mkdirSync(path.dirname(this.scriptPath), { recursive: true });
    const tmp = `${this.scriptPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, STATUSLINE_SCRIPT, { mode: 0o755 });
    fs.chmodSync(tmp, 0o755);
    fs.renameSync(tmp, this.scriptPath);
  }
}
