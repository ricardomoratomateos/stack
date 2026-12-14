import type { UsageSnapshot } from '@core/usage/types';

/** 4_900_000 -> "4.9M", 310_000 -> "310k", 950 -> "950". */
export function tokens(n: number | undefined): string {
  if (n === undefined || !Number.isFinite(n)) return '—';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
  if (n >= 10_000) return `${Math.round(n / 1000)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(Math.round(n));
}

export const percent = (n: number | undefined): string => (n === undefined || !Number.isFinite(n) ? '—' : `${Math.round(n)}%`);

export function clock(ms: number | undefined | null): string {
  if (ms === undefined || ms === null) return '—';
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
}

/** "Mon 09:00" when it is not today, "18:40" when it is. */
export function resetLabel(ms: number | undefined, now: number): string {
  if (ms === undefined) return 'reset unknown';
  const d = new Date(ms);
  const same = d.toDateString() === new Date(now).toDateString();
  return same ? clock(ms) : `${d.toLocaleDateString([], { weekday: 'short' })} ${clock(ms)}`;
}

/** "45 min before the reset", or null when it would not run out. */
export function marginLabel(runsOutAt: number | null, resetsAt: number | undefined): string | null {
  if (runsOutAt === null || resetsAt === undefined) return null;
  const min = Math.max(0, Math.round((resetsAt - runsOutAt) / 60000));
  return min >= 120 ? `${Math.round(min / 60)} h before the reset` : `${min} min before the reset`;
}

export interface Row {
  key: string;
  name: string;
  color: string;
  model?: string;
  inputTokens: number;
  outputTokens: number;
  contextPercent?: number;
  windowTokens: number;
  share: number;
  /** No token numbers for this one (opencode reports none, a merged series has no single model). */
  unreported?: boolean;
  /** A merged series: no model or context of its own. */
  merged?: boolean;
}

export interface SeriesBucket { start: number; total: number; projected?: true; parts: Array<{ id: string; color: string; name: string; tokens: number }> }

export const MAX_TASK_SERIES = 5;
export const OUTSIDE = 'Outside Stack';
export const OTHER = 'Other tasks';
/** Distinct colours for the task series; the two merged ones have their own greys. */
export const PALETTE = ['var(--fm-needs)', 'var(--fm-review)', 'var(--fm-ok)', 'var(--fm-warn)', 'var(--fm-bad)'];
const OUTSIDE_COLOR = 'var(--app-text-faint)';
const OTHER_COLOR = 'var(--fm-idle)';

export interface Grouped { rows: Row[]; buckets: SeriesBucket[]; legend: Array<{ id: string; name: string; color: string }> }

/**
 * One series per Stack task (the Manager once), every Claude session no task owns merged into "Outside Stack"
 * (the status line fires for every Claude Code on the machine), and past MAX_TASK_SERIES the smallest tasks
 * merged into "Other tasks". Colours are by series, so the legend never repeats one.
 * `others`: tasks on opencode, listed in the table without numbers.
 */
export function groupUsage(usage: UsageSnapshot, others: Array<{ id: string; name: string }> = []): Grouped {
  const byKey = new Map(usage.tasks.map((t) => [t.key, t]));
  // key -> series id; a task is its worktree, the Manager is one whichever repo it belongs to.
  const seriesOf = (key: string): string => {
    const t = byKey.get(key);
    if (!t?.worktreeId) return key.startsWith('session:') ? OUTSIDE : `task:${key}`;
    return t.label === 'Manager' ? 'task:manager' : `task:${t.worktreeId}`;
  };
  const nameOfSeries = (id: string): string => {
    if (id === 'task:manager') return 'Manager';
    const t = usage.tasks.find((x) => seriesOf(x.key) === id);
    return t?.label ?? 'Task';
  };
  const spend = new Map<string, number>();
  const keys = new Set<string>([...usage.tasks.map((t) => t.key), ...usage.buckets.flatMap((b) => Object.keys(b.tokens))]);
  for (const b of usage.buckets) for (const [k, v] of Object.entries(b.tokens)) spend.set(seriesOf(k), (spend.get(seriesOf(k)) ?? 0) + v);
  for (const k of keys) if (!spend.has(seriesOf(k))) spend.set(seriesOf(k), 0);

  const tasks = [...spend.keys()].filter((id) => id !== OUTSIDE).sort((a, z) => (spend.get(z) ?? 0) - (spend.get(a) ?? 0) || a.localeCompare(z));
  const kept = new Set(tasks.slice(0, MAX_TASK_SERIES));
  const colorOf = new Map<string, string>([...kept].sort().map((id, i) => [id, PALETTE[i % PALETTE.length]]));
  const final = (id: string): string => (id === OUTSIDE ? OUTSIDE : kept.has(id) ? id : OTHER);
  const meta = (id: string) => id === OUTSIDE ? { name: OUTSIDE, color: OUTSIDE_COLOR } : id === OTHER ? { name: OTHER, color: OTHER_COLOR } : { name: nameOfSeries(id), color: colorOf.get(id)! };

  const buckets: SeriesBucket[] = usage.buckets.map((b) => {
    const sums = new Map<string, number>();
    for (const [k, v] of Object.entries(b.tokens)) if (v > 0) sums.set(final(seriesOf(k)), (sums.get(final(seriesOf(k))) ?? 0) + v);
    const parts = [...sums].sort(([a], [z]) => a.localeCompare(z)).map(([id, tokens]) => ({ id, tokens, ...meta(id) }));
    return { start: b.start, total: b.total, ...(b.projected ? { projected: true as const } : {}), parts };
  });

  const total = [...spend.values()].reduce((a, b) => a + b, 0);
  const rowsById = new Map<string, Row>();
  for (const t of [...usage.tasks].sort((a, z) => z.updatedAt - a.updatedAt)) {
    const id = final(seriesOf(t.key));
    const m = meta(id);
    const prev = rowsById.get(id);
    const merged = id === OUTSIDE || id === OTHER;
    if (!prev) {
      rowsById.set(id, { key: id, name: m.name, color: m.color, model: merged ? undefined : t.model, inputTokens: t.inputTokens, outputTokens: t.outputTokens, contextPercent: merged ? undefined : t.contextPercent, windowTokens: 0, share: 0, merged });
    } else {
      prev.inputTokens += t.inputTokens;
      prev.outputTokens += t.outputTokens;
    }
  }
  for (const [id, row] of rowsById) {
    const w = [...spend].filter(([sid]) => final(sid) === id).reduce((a, [, v]) => a + v, 0);
    row.windowTokens = w;
    row.share = total > 0 ? w / total : 0;
  }
  const rows = [...rowsById.values()].sort((a, z) => (a.key === OUTSIDE ? 1 : 0) - (z.key === OUTSIDE ? 1 : 0) || z.windowTokens - a.windowTokens);
  for (const o of others) {
    if (usage.tasks.some((t) => t.worktreeId === o.id)) continue;
    rows.push({ key: o.id, name: o.name, color: OUTSIDE_COLOR, inputTokens: 0, outputTokens: 0, windowTokens: 0, share: 0, unreported: true });
  }
  const legend = [...rowsById.values()].filter((r) => r.windowTokens > 0 || buckets.some((b) => b.parts.some((p) => p.id === r.key))).map((r) => ({ id: r.key, name: r.name, color: r.color }));
  return { rows, buckets, legend };
}
