import { describe, expect, it } from 'vitest';
import { dash, popModel, PALETTE, REST_COLOR, CTX_HOT_COLOR } from './model';
import type { Snapshot } from '../stackd/api';
import type { SessionItem, WorktreeItem } from '@core/webview/types';

const agent = (state: SessionItem['state'], index = 0): SessionItem => ({ name: 'claude', kind: 'agent', state, index } as SessionItem);
const wt = (id: string, over: Partial<WorktreeItem> = {}): WorktreeItem => ({
  id, branch: id, path: `/r/${id}`, isMain: false, deleting: false, agent: 'idle', agentCount: 1, terminalCount: 0, sessions: [],
  git: {} as WorktreeItem['git'], ...over,
});
const task = (worktreeId: string, share: number, contextPercent?: number, updatedAt = 1) =>
  ({ key: worktreeId, worktreeId, label: worktreeId, inputTokens: 0, outputTokens: 0, windowTokens: 0, share, contextPercent, updatedAt });
const snap = (worktrees: WorktreeItem[], usage?: unknown, controlSession?: WorktreeItem): Snapshot =>
  ({ seq: 1, tmux: {}, repos: [{ repoRoot: '/x/stack', state: { worktrees, controlSession } as never }], ...(usage ? { usage: usage as never } : {}) });

describe('popover model', () => {
  const limits = { fiveHour: { percent: 40, resetsAt: 5 }, sevenDay: { percent: 12 }, seenAt: 1 };

  it('is empty without a snapshot', () => {
    expect(popModel(null)).toEqual({ session: null, segments: [], rows: [], quiet: 0, manager: null });
  });

  it('has no session without limits, yet still lists tasks', () => {
    const m = popModel(snap([wt('a', { sessions: [agent('active')] })], { limits: null, tasks: [] }));
    expect(m.session).toBeNull();
    expect(m.segments).toEqual([]);
    expect(m.rows.map((r) => r.id)).toEqual(['a']);
  });

  it('orders rows needs, working, review, idle and words their status', () => {
    const s = snap([
      wt('idle'),
      wt('rev', { review: { summary: 's', at: 1 }, sessions: [agent('waiting')] }),
      wt('work', { sessions: [agent('active')] }),
      wt('ask', { sessions: [agent('permission')] }),
    ]);
    const rows = popModel(snap(s.repos[0].state.worktrees, { limits, tasks: [task('idle', 0.1)] })).rows;
    expect(rows.map((r) => [r.id, r.statusText])).toEqual([['ask', 'Te necesita'], ['work', 'Trabajando'], ['rev', 'Para revisar'], ['idle', 'En espera']]);
  });

  it('takes share and context from the usage tasks, the context red from 80%', () => {
    const s = snap([wt('a'), wt('b')], { limits, tasks: [task('a', 0.5, 64), task('b', 0.25, 88)] });
    const [a, b] = popModel(s).rows;
    expect(a.share).toBe(0.5);
    expect(a.context).toBe(64);
    expect(a.ctxColor).not.toBe(CTX_HOT_COLOR);
    expect(b.ctxColor).toBe(CTX_HOT_COLOR);
    expect(a.color).toBe(PALETTE[0].color);
    expect(b.color).toBe(PALETTE[1].color);
  });

  it('splits the bar by share of the session percent; the rest is grey', () => {
    const s = snap([wt('a'), wt('b')], { limits, tasks: [task('a', 0.5), task('b', 0.25)] });
    const m = popModel(s);
    expect(m.session).toEqual({ percent: 40, resetsAt: 5, week: 12 });
    expect(m.segments.map((x) => [x.key, Math.round(x.width * 10) / 10])).toEqual([['a', 20], ['b', 10], ['rest', 10]]);
    expect(m.segments[2].color).toBe(REST_COLOR);
    expect(m.segments.reduce((a, x) => a + x.width, 0)).toBeCloseTo(40);
  });

  it('leaves the Manager out of the rows and sends to its agent', () => {
    const control = wt('ctl', { sessions: [agent('idle', 3)] });
    const m = popModel(snap([wt('a', { sessions: [agent('active')] })], undefined, control));
    expect(m.rows.map((r) => r.id)).toEqual(['a']);
    expect(m.manager).toEqual({ worktreeId: 'ctl', index: 3 });
    expect(popModel(snap([wt('a')])).manager).toBeNull();
  });

  it('leaves out idle tasks that spent nothing this window, and counts them', () => {
    const m = popModel(snap([wt('busy', { sessions: [agent('active')] }), wt('spent'), wt('quiet1'), wt('quiet2')], { limits, tasks: [task('spent', 0.2)] }));
    expect(m.rows.map((r) => r.id)).toEqual(['busy', 'spent']);
    expect(m.quiet).toBe(2);
  });

  it('dash fills a ring by a fraction, clamped', () => {
    const c = 2 * Math.PI * 12;
    expect(dash(0.5, 12)).toBe(`${c / 2} ${c}`);
    expect(dash(2, 12)).toBe(`${c} ${c}`);
    expect(dash(-1, 12)).toBe(`0 ${c}`);
  });
});
