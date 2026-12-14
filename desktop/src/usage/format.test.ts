import { describe, expect, it } from 'vitest';
import { groupUsage, marginLabel, tokens, MAX_TASK_SERIES, OUTSIDE, OTHER } from './format';
import type { UsageSnapshot } from '@core/usage/types';

const base: UsageSnapshot = {
  now: 0, bucketMs: 900000, limits: null, window: { start: 0, end: 1 }, buckets: [], tasks: [],
  tokensToday: 0, cacheShare: null, runsOutAt: null, guard: { percent: 0, active: false },
};

describe('usage format', () => {
  it('abbreviates tokens', () => {
    expect([tokens(950), tokens(1500), tokens(310_000), tokens(4_900_000), tokens(undefined)]).toEqual(['950', '1.5k', '310k', '4.9M', '—']);
  });
  it('words the margin before the reset', () => {
    expect(marginLabel(1000, 1000 + 45 * 60000)).toBe('45 min before the reset');
    expect(marginLabel(null, 5)).toBeNull();
  });
  const task = (key: string, label: string | undefined, tokensIn: number, extra: Record<string, unknown> = {}) =>
    ({ key, worktreeId: key.startsWith('session:') ? undefined : key, label, model: 'Opus', inputTokens: tokensIn, outputTokens: 1, windowTokens: tokensIn, share: 0, updatedAt: 1, ...extra });

  it('one series per task, the Manager once, sessions outside Stack merged into one grey series', () => {
    const tasks = [task('a', 'AS-1', 100), task('m1', 'Manager', 50), task('m2', 'Manager', 30), task('session:x1', undefined, 20), task('session:x2', undefined, 10)];
    const usage: UsageSnapshot = { ...base, tasks, buckets: [{ start: 0, total: 210, tokens: { a: 100, m1: 50, m2: 30, 'session:x1': 20, 'session:x2': 10 } }] };
    const g = groupUsage(usage);
    expect(g.legend.map((l) => l.name).sort()).toEqual(['AS-1', 'Manager', OUTSIDE].sort());
    expect(new Set(g.legend.map((l) => l.color)).size).toBe(3);
    expect(g.rows.map((r) => r.name)).toEqual(['AS-1', 'Manager', OUTSIDE]); // outside Stack last
    expect(g.rows.find((r) => r.name === 'Manager')!.windowTokens).toBe(80);
    expect(g.rows.find((r) => r.name === OUTSIDE)).toMatchObject({ windowTokens: 30, model: undefined, merged: true });
    expect(g.buckets[0].parts.map((p) => [p.name, p.tokens]).sort()).toEqual([['AS-1', 100], ['Manager', 80], [OUTSIDE, 30]]);
  });

  it('keeps the five biggest tasks and merges the rest into "Other tasks"', () => {
    const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    const tasks = ids.map((id, i) => task(id, id.toUpperCase(), 1000 - i * 100));
    const usage: UsageSnapshot = { ...base, tasks, buckets: [{ start: 0, total: 0, tokens: Object.fromEntries(tasks.map((t) => [t.key, t.windowTokens])) }] };
    const g = groupUsage(usage);
    expect(g.legend).toHaveLength(MAX_TASK_SERIES + 1);
    expect(g.legend.map((l) => l.name)).toContain(OTHER);
    expect(g.rows.find((r) => r.name === OTHER)!.windowTokens).toBe(500 + 400);
    expect(new Set(g.legend.map((l) => l.color)).size).toBe(g.legend.length);
  });

  it('lists opencode tasks without numbers, once', () => {
    const usage: UsageSnapshot = { ...base, tasks: [task('a', 'AS-1', 5)] };
    const g = groupUsage(usage, [{ id: 'a', name: 'AS-1' }, { id: 'o', name: 'Oc' }]);
    expect(g.rows.map((r) => [r.name, r.unreported ?? false])).toEqual([['AS-1', false], ['Oc', true]]);
  });
});
