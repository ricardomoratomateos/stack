import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { BUCKET_MS, UsageStore, toEpochMs, WINDOW_MS } from '../../src/usage/UsageStore';
import { safeTranscriptPath } from '../../src/usage/transcript';
import type { KeyValueStore } from '../../src/core/KeyValueStore';

const T0 = new Date(2026, 11, 14, 12, 0, 0).getTime(); // a bucket boundary (12:00)

function mem(): KeyValueStore & { data: Record<string, unknown> } {
  const data: Record<string, unknown> = {};
  return {
    data,
    get: <T,>(k: string, d: T) => (k in data ? (structuredClone(data[k]) as T) : d),
    update: async (k, v) => { data[k] = structuredClone(v); },
  };
}

function setup(kv?: KeyValueStore) {
  let now = T0;
  const store = new UsageStore(kv, () => now);
  return { store, at: (t: number) => { now = t; }, advance: (ms: number) => { now += ms; } };
}

const payload = (o: { sid?: string; five?: number; resets?: number; week?: number; model?: string; ctx?: number }) => ({
  session_id: o.sid ?? 's1',
  model: { display_name: o.model ?? 'Opus' },
  // The CURRENT context size, not spend: the store must ignore the token counts here.
  context_window: { total_input_tokens: 777_777, total_output_tokens: 1, used_percentage: o.ctx ?? 10 },
  ...(o.five !== undefined ? { rate_limits: {
    five_hour: { used_percentage: o.five, resets_at: (o.resets ?? (T0 + 3 * 3600_000)) / 1000 },
    ...(o.week !== undefined ? { seven_day: { used_percentage: o.week, resets_at: (T0 + 3 * 86400_000) / 1000 } } : {}),
  } } : {}),
});

let dir: string;
beforeEach(() => { dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'usage-'))); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

/** One transcript line of an assistant reply. */
const line = (id: string, ts: number, u: { i?: number; o?: number; cc?: number; cr?: number }) => JSON.stringify({
  type: 'assistant', timestamp: new Date(ts).toISOString(),
  message: { id, usage: { input_tokens: u.i ?? 0, output_tokens: u.o ?? 0, cache_creation_input_tokens: u.cc ?? 0, cache_read_input_tokens: u.cr ?? 0 } },
});
const transcript = (name = 's1.jsonl') => ({ file: path.join(dir, name), write: (text: string) => fs.writeFileSync(path.join(dir, name), text), append: (text: string) => fs.appendFileSync(path.join(dir, name), text) });

describe('UsageStore', () => {
  it('ignores a payload with nothing about usage', () => {
    const { store } = setup();
    expect(store.ingest({ session_id: 'x', cwd: '/a' })).toBe(false);
    expect(store.view().limits).toBeNull();
    expect(store.view().tasks).toEqual([]);
  });

  it('reads rate limits (epoch seconds, ms and ISO)', () => {
    expect(toEpochMs(1_800_000_000)).toBe(1_800_000_000_000);
    expect(toEpochMs(1_800_000_000_000)).toBe(1_800_000_000_000);
    expect(toEpochMs('2026-12-14T12:00:00Z')).toBe(Date.parse('2026-12-14T12:00:00Z'));
    expect(toEpochMs('nope')).toBeUndefined();
    const { store } = setup();
    store.ingest(payload({ five: 82, week: 61 }));
    const v = store.view();
    expect(v.limits?.fiveHour).toEqual({ percent: 82, resetsAt: T0 + 3 * 3600_000 });
    expect(v.limits?.sevenDay?.percent).toBe(61);
    // the window is the 5 hours that end at the reset
    expect(v.window).toEqual({ start: T0 + 3 * 3600_000 - WINDOW_MS, end: T0 + 3 * 3600_000 });
  });

  it('drops a limit whose window has ended', () => {
    const { store, advance } = setup();
    store.ingest(payload({ five: 82 }));
    advance(4 * 3600_000);
    expect(store.view().limits?.fiveHour).toBeUndefined();
    expect(store.guardActive(50)).toBe(false);
  });

  it('counts the transcript, not the status line: buckets by the line\'s own time, once per message id', async () => {
    const { store, advance } = setup();
    const t = transcript();
    t.write([
      line('m1', T0 - 60_000, { i: 10, o: 5 }), // 11:59, the previous bucket
      line('m2', T0 + 60_000, { i: 1, o: 1 }),
      line('m2', T0 + 61_000, { i: 1, o: 40, cc: 100, cr: 800 }), // the same reply, streamed: the last one wins
      line('m3', T0 + 16 * 60_000, { o: 7 }),
      'not json', JSON.stringify({ type: 'user', message: { id: 'u' } }),
    ].join('\n') + '\n');
    store.ingest(payload({}), { worktreeId: 'wt-a', transcriptPath: t.file });
    advance(20 * 60_000);
    expect(await store.readTranscript('s1')).toBe(true);
    const v = store.view();
    const at = (start: number) => v.buckets.find((b) => b.start === start)!;
    expect(at(T0 - BUCKET_MS).tokens).toEqual({ 'wt-a': 15 });
    expect(at(T0).tokens).toEqual({ 'wt-a': 941 });
    expect(at(T0 + BUCKET_MS).tokens).toEqual({ 'wt-a': 7 });
    expect(v.tokensToday).toBe(15 + 941 + 7);
    // the conversation's totals: input = fresh + cache, output apart
    expect(v.tasks[0]).toMatchObject({ inputTokens: 10 + 901, outputTokens: 5 + 40 + 7, contextPercent: 10 });
    expect(v.cacheShare).toBeCloseTo(800 / (10 + 1 + 100 + 800));
  });

  it('on first sight counts only the window and today in the buckets, but the whole conversation in the totals', async () => {
    const { store } = setup();
    const t = transcript();
    t.write([line('old', T0 - 30 * 3600_000, { o: 1000 }), line('new', T0 - 1000, { o: 10 })].join('\n') + '\n');
    store.ingest(payload({}), { transcriptPath: t.file });
    await store.readTranscript('s1');
    const v = store.view();
    expect(v.buckets.reduce((a, b) => a + b.total, 0)).toBe(10);
    expect(v.tasks[0].outputTokens).toBe(1010);
  });

  it('reads incrementally: a half-written last line waits for its newline', async () => {
    const { store } = setup();
    const t = transcript();
    const second = line('m2', T0, { o: 20 });
    t.write(line('m1', T0, { o: 10 }) + '\n' + second.slice(0, 30));
    store.ingest(payload({}), { transcriptPath: t.file });
    await store.readTranscript('s1');
    expect(store.view().tasks[0].outputTokens).toBe(10);
    t.append(second.slice(30) + '\n');
    expect(await store.readTranscript('s1')).toBe(true);
    expect(store.view().tasks[0].outputTokens).toBe(30);
    expect(await store.readTranscript('s1')).toBe(false); // nothing new: nothing counted twice
    expect(store.view().tokensToday).toBe(30);
  });

  it('survives a truncated or replaced transcript without counting its messages twice', async () => {
    const { store } = setup();
    const t = transcript();
    t.write(line('m1', T0, { o: 10 }) + '\n' + line('m2', T0, { o: 20 }) + '\n');
    store.ingest(payload({}), { transcriptPath: t.file });
    await store.readTranscript('s1');
    t.write(line('m2', T0, { o: 20 }) + '\n'); // shorter than what was read
    await store.readTranscript('s1');
    expect(store.view().tasks[0].outputTokens).toBe(30);
    t.append(line('m4', T0, { o: 5 }) + '\n' + line('m5', T0, { o: 5 }) + '\n');
    await store.readTranscript('s1');
    expect(store.view().tasks[0].outputTokens).toBe(40);
  });

  it('keeps a bounded memory of message ids and resumes where it stopped after a restart', async () => {
    const kv = mem();
    const first = setup(kv);
    const t = transcript();
    t.write(line('m1', T0, { o: 10 }) + '\n');
    first.store.ingest(payload({}), { worktreeId: 'a', transcriptPath: t.file });
    await first.store.readTranscript('s1');
    first.store.flush();
    const second = new UsageStore(kv, () => T0);
    second.ingest(payload({}), { transcriptPath: t.file });
    t.append(line('m2', T0, { o: 5 }) + '\n');
    await second.readTranscript('s1');
    const v = second.view();
    expect(v.tokensToday).toBe(15);
    expect(v.tasks[0]).toMatchObject({ worktreeId: 'a', outputTokens: 15 });
  });

  it('maps sessions to tasks and keeps the latest snapshot per task', async () => {
    const { store, advance } = setup();
    const a = transcript('old.jsonl');
    const b = transcript('new.jsonl');
    a.write(line('a1', T0, { i: 100, o: 10 }) + '\n');
    b.write(line('b1', T0, { i: 500, o: 50 }) + '\n');
    store.ingest(payload({ sid: 'old', model: 'Sonnet', ctx: 20 }), { worktreeId: 'wt-a', transcriptPath: a.file });
    advance(1000);
    store.ingest(payload({ sid: 'new', model: 'Opus', ctx: 64 }), { worktreeId: 'wt-a', transcriptPath: b.file });
    store.ingest(payload({ sid: 'free' }));
    await store.readTranscript('old');
    await store.readTranscript('new');
    const rows = store.view({ labelOf: (id) => (id === 'wt-a' ? 'AS-1234' : undefined) }).tasks;
    const rowsA = rows.filter((r) => r.worktreeId === 'wt-a');
    expect(rowsA).toHaveLength(1);
    expect(rowsA[0]).toMatchObject({ label: 'AS-1234', model: 'Opus', inputTokens: 500, outputTokens: 50, contextPercent: 64, windowTokens: 660 });
    expect(rowsA[0].share).toBe(1);
    expect(rows.find((r) => r.key === 'session:free')).toBeDefined();
  });

  it('keeps a session mapped to its task when later payloads cannot place it', () => {
    const { store } = setup();
    store.ingest(payload({}), { worktreeId: 'wt-a' });
    store.ingest(payload({}));
    expect(store.view().tasks[0].worktreeId).toBe('wt-a');
  });

  it('only reads transcripts under ~/.claude/projects', () => {
    const projects = path.join(dir, '.claude', 'projects', 'p');
    fs.mkdirSync(projects, { recursive: true });
    const ok = path.join(projects, 's.jsonl');
    fs.writeFileSync(ok, '');
    fs.writeFileSync(path.join(dir, 'outside.jsonl'), '');
    fs.symlinkSync(path.join(dir, 'outside.jsonl'), path.join(projects, 'link.jsonl'));
    expect(safeTranscriptPath(ok, dir)).toBe(ok);
    expect(safeTranscriptPath(path.join(dir, 'outside.jsonl'), dir)).toBeUndefined();
    expect(safeTranscriptPath(path.join(projects, 'link.jsonl'), dir)).toBeUndefined();
    expect(safeTranscriptPath(path.join(projects, '..', '..', '..', 'outside.jsonl'), dir)).toBeUndefined();
    expect(safeTranscriptPath('relative.jsonl', dir)).toBeUndefined();
    expect(safeTranscriptPath(path.join(projects, 's.txt'), dir)).toBeUndefined();
    expect(safeTranscriptPath(undefined, dir)).toBeUndefined();
  });

  describe('projection', () => {
    it('is null with a single sample, an idle pace, or a different window', () => {
      const { store, advance } = setup();
      store.ingest(payload({ five: 40 }));
      expect(store.runsOutAt()).toBeNull();
      advance(10 * 60_000);
      store.ingest(payload({ five: 40 }));
      expect(store.runsOutAt()).toBeNull(); // flat
    });

    it('extrapolates the last 30 minutes to 100%', () => {
      const { store, advance } = setup();
      store.ingest(payload({ five: 50, resets: T0 + 5 * 3600_000 }));
      advance(30 * 60_000);
      store.ingest(payload({ five: 60, resets: T0 + 5 * 3600_000 })); // 10 points / 30 min
      // 40 points left = 120 minutes from now
      expect(store.runsOutAt()).toBe(T0 + 150 * 60_000);
      const v = store.view();
      expect(v.runsOutAt).toBe(T0 + 150 * 60_000);
    });

    it('is null when the window resets first', () => {
      const { store, advance } = setup();
      store.ingest(payload({ five: 50, resets: T0 + 2 * 3600_000 }));
      advance(30 * 60_000);
      store.ingest(payload({ five: 60, resets: T0 + 2 * 3600_000 }));
      expect(store.runsOutAt()).toBeNull();
    });

    it('forgets the pace of the window before (percent went down)', () => {
      const { store, advance } = setup();
      store.ingest(payload({ five: 90 }));
      advance(10 * 60_000);
      store.ingest(payload({ five: 3, resets: T0 + 6 * 3600_000 }));
      expect(store.runsOutAt()).toBeNull();
    });

    it('draws projected slots from the recent average until it runs out', async () => {
      const { store, advance } = setup();
      const t = transcript();
      store.ingest(payload({ five: 50, resets: T0 + 5 * 3600_000 }), { worktreeId: 'a', transcriptPath: t.file });
      advance(20 * 60_000);
      t.write(line('m1', T0 + 10 * 60_000, { o: 2000 }) + '\n');
      store.ingest(payload({ five: 60, resets: T0 + 5 * 3600_000 }), { worktreeId: 'a', transcriptPath: t.file });
      await store.readTranscript('s1');
      const v = store.view();
      const projected = v.buckets.filter((b) => b.projected);
      expect(projected.length).toBeGreaterThan(0);
      expect(projected.every((b) => b.start > T0 + 15 * 60_000 && b.total > 0)).toBe(true);
      expect(v.buckets.find((b) => b.start === T0 + 30 * 60_000)?.projected).toBe(true);
      expect(v.buckets.filter((b) => b.start <= v.now).some((b) => b.projected)).toBe(false);
    });
  });

  describe('guard', () => {
    it('is off at 0, on from the threshold, and notifies once per window', () => {
      const { store, advance } = setup();
      store.ingest(payload({ five: 89 }));
      expect(store.guardActive(90)).toBe(false);
      expect(store.guardActive(0)).toBe(false);
      store.ingest(payload({ five: 91 }));
      expect(store.guardActive(90)).toBe(true);
      expect(store.takeGuardNotice(90)).toBe(true);
      expect(store.takeGuardNotice(90)).toBe(false);
      advance(4 * 3600_000);
      store.ingest(payload({ five: 95, resets: T0 + 9 * 3600_000 }));
      expect(store.takeGuardNotice(90)).toBe(true); // the next window
      expect(store.view({ guardPercent: 90 }).guard).toEqual({ percent: 90, active: true });
    });
  });

  it('drops buckets older than the window', async () => {
    const { store, advance } = setup();
    const t = transcript();
    t.write(line('m1', T0, { o: 100 }) + '\n');
    store.ingest(payload({}), { worktreeId: 'a', transcriptPath: t.file });
    await store.readTranscript('s1');
    expect(store.view().buckets.some((b) => b.start === T0)).toBe(true);
    advance(6 * 3600_000);
    store.ingest(payload({}), { worktreeId: 'a' });
    expect(store.view().buckets.some((b) => b.start === T0)).toBe(false);
  });

  it('persists limits across a restart', () => {
    const kv = mem();
    const first = setup(kv);
    first.store.ingest(payload({ five: 50 }), { worktreeId: 'a' });
    first.store.flush();
    const v = new UsageStore(kv, () => T0).view();
    expect(v.limits?.fiveHour?.percent).toBe(50);
    expect(v.tasks[0].worktreeId).toBe('a');
  });

  describe('run-out notice', () => {
    const pace = (store: UsageStore, advance: (ms: number) => void, resets = T0 + 5 * 3600_000) => {
      store.ingest(payload({ five: 50, resets }));
      advance(30 * 60_000);
      store.ingest(payload({ five: 60, resets })); // +10 points per 30 min: runs out in 120 min
    };
    it('is quiet while the end is more than 30 minutes away, then fires once per window', () => {
      const { store, advance } = setup();
      pace(store, advance);
      expect(store.takeRunOutNotice()).toBeNull(); // 120 min away
      advance(20 * 60_000);
      store.ingest(payload({ five: 80, resets: T0 + 5 * 3600_000 })); // 20 points in 20 min: out in 20 min
      const at = store.takeRunOutNotice();
      expect(at).toBe(T0 + 70 * 60_000);
      expect(store.takeRunOutNotice()).toBeNull(); // once
    });
    it('never fires when the window resets first, and fires again in the next window', () => {
      const a = setup();
      pace(a.store, a.advance, T0 + 60 * 60_000); // would end after the reset
      a.advance(10 * 60_000);
      a.store.ingest(payload({ five: 65, resets: T0 + 60 * 60_000 }));
      expect(a.store.takeRunOutNotice()).toBeNull();

      const b = setup();
      b.store.ingest(payload({ five: 80, resets: T0 + 3600_000 }));
      b.advance(10 * 60_000);
      b.store.ingest(payload({ five: 90, resets: T0 + 3600_000 })); // 10 points / 10 min: out in 10 min
      expect(b.store.takeRunOutNotice()).not.toBeNull();
      b.advance(2 * 3600_000);
      b.store.ingest(payload({ five: 40, resets: T0 + 6 * 3600_000 }));
      b.advance(10 * 60_000);
      b.store.ingest(payload({ five: 60, resets: T0 + 6 * 3600_000 })); // 20 points / 10 min
      expect(b.store.takeRunOutNotice()).not.toBeNull();
    });
  });
});
