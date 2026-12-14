import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { StackDaemon } from '../../src/daemon/StackDaemon';

function postStatusline(url: string, body: unknown, workspace = ''): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = http.request(`${url}/statusline`, { method: 'POST', headers: { 'X-Stack-Workspace': workspace } }, (res) => {
      let text = '';
      res.on('data', (c: Buffer) => { text += c; });
      res.on('end', () => resolve(text));
    });
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
}

describe('stackd usage (statusLine reporter)', () => {
  let root: string;
  let home: string;
  let configDir: string;
  let daemon: StackDaemon;
  let notices: string[];
  const settings = () => path.join(home, '.claude', 'settings.json');

  async function boot(): Promise<string> {
    daemon = new StackDaemon({ configDir, home, tmuxSocket: `stackd-usage-${process.pid}`, deferImport: true, notify: (m) => notices.push(m) });
    await daemon.start();
    return `http://127.0.0.1:${daemon.hooks.listeningPort}`;
  }

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sd-usage-')));
    home = path.join(root, 'home');
    configDir = path.join(root, 'cfg');
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    notices = [];
  });
  afterEach(async () => {
    await daemon?.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const transcriptFile = () => path.join(home, '.claude', 'projects', 'p', 'abc-123.jsonl');
  const payload = (five: number) => ({
    session_id: 'abc-123', cwd: root, transcript_path: transcriptFile(),
    model: { display_name: 'Opus' },
    context_window: { total_input_tokens: 99999, total_output_tokens: 3, used_percentage: 12 },
    rate_limits: { five_hour: { used_percentage: five, resets_at: Math.floor(Date.now() / 1000) + 3600 }, seven_day: { used_percentage: 40, resets_at: Math.floor(Date.now() / 1000) + 86400 } },
  });

  it('installs its statusLine at start, wrapping the one the user had', async () => {
    fs.writeFileSync(settings(), JSON.stringify({ statusLine: { type: 'command', command: 'echo mine' } }));
    await boot();
    const sl = JSON.parse(fs.readFileSync(settings(), 'utf8')).statusLine;
    expect(sl.command).toBe(`"${path.join(configDir, 'statusline.sh')}"`);
    expect(fs.readFileSync(path.join(configDir, 'statusline-prev.cmd'), 'utf8')).toBe('echo mine');
    const checks = await daemon.command('doctor', {}) as Array<{ id: string; ok: boolean; detail: string }>;
    // Claude Code is not on PATH in CI, so the check may be absent; when present it must pass.
    const c = checks.find((x) => x.id === 'statusline');
    if (c) { expect(c.ok).toBe(true); expect(c.detail).toContain('echo mine'); }
  });

  it('turns a statusLine post into usage in the snapshot, and answers with the line', async () => {
    fs.mkdirSync(path.dirname(transcriptFile()), { recursive: true });
    fs.writeFileSync(transcriptFile(), JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message: { id: 'm1', usage: { input_tokens: 1000, output_tokens: 300, cache_creation_input_tokens: 0, cache_read_input_tokens: 200 } } }) + '\n');
    const url = await boot();
    expect(daemon.snapshot().usage.limits).toBeNull();
    const answer = await postStatusline(url, payload(82));
    expect(answer).toBe('stack-reply:5h 82% · wk 40% · ctx 12%');
    const usage = daemon.snapshot().usage;
    expect(usage.limits?.fiveHour?.percent).toBe(82);
    expect(usage.tasks[0]).toMatchObject({ model: 'Opus', contextPercent: 12 });
    // the transcript is read after the answer, off the response path
    await vi.waitFor(() => expect(daemon.snapshot().usage.tasks[0]).toMatchObject({ inputTokens: 1200, outputTokens: 300 }));
    expect(usage.guard).toEqual({ percent: 0, active: false });
  });

  it('guards at the configured percent: refuses new work and notifies once per window', async () => {
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(path.join(configDir, 'settings.json'), JSON.stringify({ usageGuardPercent: 90 }));
    const url = await boot();
    await postStatusline(url, payload(80));
    expect(notices).toEqual([]);
    await expect(daemon.command('spawnAgent', { worktreeId: 'x' })).rejects.toThrow(/No worktree/); // below the guard: goes on

    await postStatusline(url, payload(93));
    await postStatusline(url, payload(94));
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatch(/90%/);
    await expect(daemon.command('createTask', { branch: 'x' })).rejects.toThrow(/Usage guard.*93%|Usage guard.*94%/);
    await expect(daemon.command('spawnAgent', { worktreeId: 'x' })).rejects.toThrow(/Usage guard/);
    expect(daemon.snapshot().usage.guard).toEqual({ percent: 90, active: true });
  });

  it('keeps what it saw across a restart', async () => {
    const url = await boot();
    await postStatusline(url, payload(50));
    await daemon.stop(); // flushes
    await boot();
    expect(daemon.snapshot().usage.limits?.fiveHour?.percent).toBe(50);
  });

  it('notifies once per window when the 5-hour limit is about to run out', async () => {
    fs.mkdirSync(configDir, { recursive: true });
    const url = await boot();
    const now = Date.now();
    const at = (five: number, t: number) => ({ ...payload(five), rate_limits: { five_hour: { used_percentage: five, resets_at: Math.floor((now + 3 * 3600_000) / 1000) } } });
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(now);
      await postStatusline(url, at(70, now));
      vi.setSystemTime(now + 10 * 60_000);
      await postStatusline(url, at(80, now)); // 10 points / 10 min: out in 20 min
      await postStatusline(url, at(81, now));
    } finally { vi.useRealTimers(); }
    const runOut = notices.filter((n) => /runs out at/.test(n));
    expect(runOut).toHaveLength(1);
    expect(runOut[0]).toMatch(/Open Usage/);
  });
});
