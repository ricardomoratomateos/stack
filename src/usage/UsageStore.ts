import type { KeyValueStore } from '../core/KeyValueStore';
import { readTranscript, type TranscriptUsage } from './transcript';
import type { UsageBucket, UsageLimit, UsageSnapshot, UsageTaskRow } from './types';

export const BUCKET_MS = 15 * 60 * 1000;
export const WINDOW_MS = 5 * 60 * 60 * 1000;
/** The pace is read from this much recent history. */
const PACE_MS = 30 * 60 * 1000;
const MIN_PACE_SPAN_MS = 2 * 60 * 1000;
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
/** Message ids remembered per session (streamed replies repeat an id; a re-read file repeats them all). */
const MAX_SEEN = 1000;
const KEY = 'stackd.usage';
const FLUSH_MS = 10_000;

interface SessionRec {
  key: string;
  worktreeId?: string;
  model?: string;
  /** The whole conversation, from its transcript: everything the model read (fresh + cache) and wrote. */
  input: number;
  output: number;
  /** Context window used, from the status line. */
  context?: number;
  /** The transcript to read (already validated by the caller), and how far we have read it. */
  transcript?: string;
  offset: number;
  /** message id → [input, output, cache creation, cache read] as last counted. Insertion order = age. */
  seen: Map<string, [number, number, number, number]>;
  updatedAt: number;
}

interface Persisted {
  sessions: Record<string, SessionRec>;
  limits?: { fiveHour?: UsageLimit; sevenDay?: UsageLimit; seenAt: number };
  /** bucket start (ms) → task key → tokens */
  buckets: Record<string, Record<string, number>>;
  day?: { date: string; tokens: number; input: number; cacheCreation: number; cacheRead: number };
  samples: Array<{ t: number; pct: number }>;
  guardNotified?: number;
  runOutNotified?: number;
}

export interface IngestContext {
  /** The task the session belongs to, when stackd could tell. */
  worktreeId?: string;
  /** The session's transcript, once validated (see safeTranscriptPath). */
  transcriptPath?: string;
}

const obj = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

/** `resets_at` as epoch ms: Claude Code sends epoch seconds; ms and ISO strings are accepted too. */
export function toEpochMs(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v < 1e11 ? v * 1000 : v;
  if (typeof v === 'string') {
    const t = Date.parse(v);
    return Number.isNaN(t) ? undefined : t;
  }
  return undefined;
}

function limitOf(v: unknown): UsageLimit | undefined {
  const o = obj(v);
  const percent = num(o?.['used_percentage']);
  if (percent === undefined) return undefined;
  return { percent, resetsAt: toEpochMs(o?.['resets_at']) };
}

function dayOf(t: number): string {
  const d = new Date(t);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

/**
 * What the statusline payloads say about usage, kept for the Usage tab.
 *
 * Pure of vscode and of the clock (`now` is injectable). Keyed by Claude's
 * `session_id`; the caller maps a session to a task. Persists (throttled)
 * through a KeyValueStore so a restart keeps the current window's buckets.
 */
export class UsageStore {
  private data: Persisted;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(private readonly kv?: KeyValueStore, private readonly clock: () => number = () => Date.now()) {
    const saved = kv?.get<Partial<Persisted>>(KEY, {}) ?? {};
    this.data = {
      sessions: Object.fromEntries(Object.entries(saved.sessions ?? {}).map(([id, r]) => {
        const rec = r as unknown as SessionRec & { seen?: Array<[string, number, number, number, number]> | Map<string, [number, number, number, number]> };
        const seen = new Map<string, [number, number, number, number]>(
          Array.isArray(rec.seen) ? rec.seen.map(([k, a, b, c, d]) => [k, [a, b, c, d]] as const) : [],
        );
        return [id, { ...rec, offset: rec.offset ?? 0, seen }];
      })),
      limits: saved.limits,
      buckets: saved.buckets ?? {},
      day: saved.day,
      samples: saved.samples ?? [],
      guardNotified: saved.guardNotified,
      runOutNotified: saved.runOutNotified,
    };
  }

  /** Takes one statusline payload. Returns false when it carried nothing usable. */
  ingest(payload: Record<string, unknown>, ctx: IngestContext = {}): boolean {
    const now = this.clock();
    const sessionId = str(payload['session_id']);
    let used = false;

    const limits = obj(payload['rate_limits']);
    if (limits) {
      const fiveHour = limitOf(limits['five_hour']);
      const sevenDay = limitOf(limits['seven_day']);
      if (fiveHour || sevenDay) {
        used = true;
        this.data.limits = { fiveHour, sevenDay, seenAt: now };
        if (fiveHour) this.sample(now, fiveHour);
      }
    }

    if (sessionId && (obj(payload['context_window']) || ctx.transcriptPath)) {
      used = true;
      this.session(sessionId, payload, ctx, now);
    }
    if (used) {
      this.prune(now);
      this.schedule();
    }
    return used;
  }

  private session(id: string, payload: Record<string, unknown>, ctx: IngestContext, now: number): void {
    const known = this.data.sessions[id];
    const worktreeId = ctx.worktreeId ?? known?.worktreeId;
    const cw = obj(payload['context_window']);
    // `context_window.total_input_tokens` is the CURRENT context size (the last request's), not spend: only the percentage is used.
    this.data.sessions[id] = {
      key: worktreeId ?? `session:${id}`,
      worktreeId,
      model: str(obj(payload['model'])?.['display_name']) ?? str(obj(payload['model'])?.['id']) ?? known?.model,
      input: known?.input ?? 0,
      output: known?.output ?? 0,
      context: num(cw?.['used_percentage']) ?? known?.context,
      transcript: ctx.transcriptPath ?? known?.transcript,
      offset: known?.offset ?? 0,
      seen: known?.seen ?? new Map(),
      updatedAt: now,
    };
  }

  private reading = new Map<string, Promise<boolean>>();
  private again = new Set<string>();

  /**
   * Reads what the session's transcript gained since last time and counts it: per message id (a streamed
   * reply is written several times; the largest usage wins), bucketed by the line's own timestamp. Resolves true
   * when something was counted. Never rejects; one read per session at a time, a call during one asks for another.
   */
  readTranscript(sessionId: string): Promise<boolean> {
    const running = this.reading.get(sessionId);
    if (running) { this.again.add(sessionId); return running; }
    const p = this.doRead(sessionId).finally(() => {
      this.reading.delete(sessionId);
      if (this.again.delete(sessionId)) void this.readTranscript(sessionId);
    });
    this.reading.set(sessionId, p);
    return p;
  }

  private async doRead(sessionId: string): Promise<boolean> {
    const rec = this.data.sessions[sessionId];
    if (!rec?.transcript) return false;
    try {
      const r = await readTranscript(rec.transcript, rec.offset);
      rec.offset = r.offset;
      let counted = false;
      for (const u of r.usages) counted = this.count(rec, u) || counted;
      if (counted) this.schedule();
      return counted;
    } catch {
      return false; // gone or unreadable: try again on the next render
    }
  }

  private count(rec: SessionRec, u: TranscriptUsage): boolean {
    const prev = rec.seen.get(u.id) ?? [0, 0, 0, 0];
    const next: [number, number, number, number] = [
      Math.max(prev[0], u.input), Math.max(prev[1], u.output), Math.max(prev[2], u.cacheCreation), Math.max(prev[3], u.cacheRead),
    ];
    const d = next.map((v, i) => v - prev[i]);
    rec.seen.delete(u.id);
    rec.seen.set(u.id, next);
    while (rec.seen.size > MAX_SEEN) rec.seen.delete(rec.seen.keys().next().value as string);
    const total = d[0] + d[1] + d[2] + d[3];
    if (total <= 0) return false;
    rec.input += d[0] + d[2] + d[3];
    rec.output += d[1];

    const now = this.clock();
    if (u.ts >= now - WINDOW_MS - BUCKET_MS) {
      const start = String(Math.floor(u.ts / BUCKET_MS) * BUCKET_MS);
      const bucket = (this.data.buckets[start] ??= {});
      bucket[rec.key] = (bucket[rec.key] ?? 0) + total;
    }
    const date = dayOf(now);
    if (dayOf(u.ts) === date) {
      const day = this.data.day?.date === date ? this.data.day : (this.data.day = { date, tokens: 0, input: 0, cacheCreation: 0, cacheRead: 0 });
      day.tokens += total;
      day.input += d[0];
      day.cacheCreation += d[2];
      day.cacheRead += d[3];
    }
    return true;
  }

  private sample(now: number, limit: UsageLimit): void {
    const last = this.data.samples[this.data.samples.length - 1];
    // A new window starts from zero: the old window's pace says nothing about it.
    if (last && limit.percent < last.pct) this.data.samples = [];
    this.data.samples.push({ t: now, pct: limit.percent });
  }

  private prune(now: number): void {
    const keep = now - WINDOW_MS - BUCKET_MS;
    for (const start of Object.keys(this.data.buckets)) if (Number(start) < keep) delete this.data.buckets[start];
    for (const [id, s] of Object.entries(this.data.sessions)) if (s.updatedAt < now - SESSION_TTL_MS) delete this.data.sessions[id];
    this.data.samples = this.data.samples.filter((s) => s.t >= now - 2 * PACE_MS).slice(-200);
  }

  /** The 5-hour limit as it stands, unless its window has already ended (the next payload brings the new one). */
  private fiveHour(now: number): UsageLimit | undefined {
    const l = this.data.limits?.fiveHour;
    return l && (l.resetsAt === undefined || l.resetsAt > now) ? l : undefined;
  }

  /** When the 5-hour limit hits 100% at the pace of the last ~30 minutes, or null (idle, or it resets first). */
  runsOutAt(): number | null {
    const now = this.clock();
    const limit = this.fiveHour(now);
    if (!limit) return null;
    const recent = this.data.samples.filter((s) => s.t >= now - PACE_MS);
    if (recent.length < 2) return null;
    const first = recent[0];
    const last = recent[recent.length - 1];
    if (last.t - first.t < MIN_PACE_SPAN_MS) return null;
    const slope = (last.pct - first.pct) / (last.t - first.t);
    if (slope <= 0) return null;
    const at = last.t + (100 - limit.percent) / slope;
    if (limit.resetsAt !== undefined && at >= limit.resetsAt) return null;
    return Math.round(at);
  }

  /**
   * True once per 5-hour window the first time `threshold` (a percent, 0 = off) is reached,
   * so the notification does not repeat on every render.
   */
  takeGuardNotice(threshold: number): boolean {
    if (threshold <= 0 || !this.guardActive(threshold)) return false;
    const window = this.fiveHour(this.clock())?.resetsAt ?? 0;
    if (this.data.guardNotified === window) return false;
    this.data.guardNotified = window;
    this.schedule();
    return true;
  }

  /**
   * When the 5-hour limit will run out (epoch ms), once per window, the first time that is within `withinMs`
   * (and before the window resets: runsOutAt() is null otherwise). null the rest of the time.
   */
  takeRunOutNotice(withinMs: number = 30 * 60_000): number | null {
    const at = this.runsOutAt();
    if (at === null || at - this.clock() > withinMs) return null;
    const window = this.fiveHour(this.clock())?.resetsAt ?? 0;
    if (this.data.runOutNotified === window) return null;
    this.data.runOutNotified = window;
    this.schedule();
    return at;
  }

  guardActive(threshold: number): boolean {
    const l = this.fiveHour(this.clock());
    return threshold > 0 && !!l && l.percent >= threshold;
  }

  view(opts: { guardPercent?: number; labelOf?: (worktreeId: string) => string | undefined } = {}): UsageSnapshot {
    const now = this.clock();
    const five = this.fiveHour(now);
    const end = five?.resetsAt ?? now + 1; // no reported window: the last 5 hours
    const start = five?.resetsAt !== undefined ? end - WINDOW_MS : now - WINDOW_MS;
    const first = Math.floor(start / BUCKET_MS) * BUCKET_MS;
    const lastStart = five?.resetsAt !== undefined ? Math.floor((end - 1) / BUCKET_MS) * BUCKET_MS : Math.floor(now / BUCKET_MS) * BUCKET_MS;
    const nowBucket = Math.floor(now / BUCKET_MS) * BUCKET_MS;

    const buckets: UsageBucket[] = [];
    for (let s = first; s <= lastStart; s += BUCKET_MS) {
      const tokens = { ...(this.data.buckets[String(s)] ?? {}) };
      buckets.push({ start: s, tokens, total: Object.values(tokens).reduce((a, b) => a + b, 0) });
    }

    // Future slots: the recent average per bucket, until the limit runs out (or the window ends).
    const runsOut = this.runsOutAt();
    const recentBuckets = buckets.filter((b) => b.start <= nowBucket && b.start > now - PACE_MS - BUCKET_MS);
    const avg = recentBuckets.length ? recentBuckets.reduce((a, b) => a + b.total, 0) / recentBuckets.length : 0;
    if (avg > 0) {
      for (const b of buckets) {
        if (b.start > nowBucket && (runsOut === null || b.start <= runsOut)) { b.projected = true; b.total = Math.round(avg); }
      }
    }

    const inWindow = (b: UsageBucket) => !b.projected;
    const perTask: Record<string, number> = {};
    for (const b of buckets.filter(inWindow)) for (const [k, v] of Object.entries(b.tokens)) perTask[k] = (perTask[k] ?? 0) + v;
    const windowTotal = Object.values(perTask).reduce((a, b) => a + b, 0);

    const tasks: UsageTaskRow[] = Object.values(this.data.sessions)
      .filter((s) => s.updatedAt >= start || (perTask[s.key] ?? 0) > 0)
      .map((s) => ({
        key: s.key,
        worktreeId: s.worktreeId,
        label: s.worktreeId ? opts.labelOf?.(s.worktreeId) : undefined,
        model: s.model,
        inputTokens: s.input,
        outputTokens: s.output,
        contextPercent: s.context,
        windowTokens: perTask[s.key] ?? 0,
        share: windowTotal > 0 ? (perTask[s.key] ?? 0) / windowTotal : 0,
        updatedAt: s.updatedAt,
      }))
      // A task with several sessions: its most recent one speaks for it.
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .filter((row, i, all) => all.findIndex((r) => r.key === row.key) === i)
      .sort((a, b) => b.windowTokens - a.windowTokens || b.updatedAt - a.updatedAt);

    const today = this.data.day?.date === dayOf(now) ? this.data.day.tokens : 0;
    const guardPercent = opts.guardPercent ?? 0;
    return {
      now,
      bucketMs: BUCKET_MS,
      limits: this.data.limits
        ? { fiveHour: five, sevenDay: this.sevenDay(now), seenAt: this.data.limits.seenAt }
        : null,
      window: { start, end: five?.resetsAt !== undefined ? end : now },
      buckets,
      tasks,
      tokensToday: today,
      cacheShare: this.cacheShare(now),
      runsOutAt: runsOut,
      guard: { percent: guardPercent, active: this.guardActive(guardPercent) },
    };
  }

  private sevenDay(now: number): UsageLimit | undefined {
    const l = this.data.limits?.sevenDay;
    return l && (l.resetsAt === undefined || l.resetsAt > now) ? l : undefined;
  }

  /** cache_read / (input + cache_creation + cache_read) over today's requests. */
  private cacheShare(now: number): number | null {
    const d = this.data.day;
    if (!d || d.date !== dayOf(now)) return null;
    const all = d.input + d.cacheCreation + d.cacheRead;
    return all > 0 ? d.cacheRead / all : null;
  }

  // ── Persistence ──

  private schedule(): void {
    if (!this.kv || this.timer) return;
    this.timer = setTimeout(() => { this.timer = undefined; this.flush(); }, FLUSH_MS);
    this.timer.unref?.();
  }

  flush(): void {
    if (!this.kv) return;
    if (this.timer) { clearTimeout(this.timer); this.timer = undefined; }
    const sessions = Object.fromEntries(Object.entries(this.data.sessions).map(([id, r]) => [id, { ...r, seen: [...r.seen].map(([k, v]) => [k, ...v]) }]));
    void Promise.resolve(this.kv.update(KEY, { ...this.data, sessions })).catch(() => { /* best effort */ });
  }
}
