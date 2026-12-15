import { describe, expect, it } from 'vitest';
import { needsOf, trayModel, trayTitle } from './tray';
import type { Snapshot } from '../stackd/api';
import type { WorktreeItem } from '@core/webview/types';

const wt = (id: string, over: Partial<WorktreeItem> = {}): WorktreeItem => ({
  id, branch: id, path: `/r/${id}`, isMain: false, deleting: false, agent: 'idle', agentCount: 1, terminalCount: 0, sessions: [],
  git: {} as WorktreeItem['git'], ...over,
});
const snap = (worktrees: WorktreeItem[]): Snapshot => ({ seq: 1, tmux: {}, repos: [{ repoRoot: '/x/stack', state: { worktrees } as never }] });
const asking = (id: string, since: number) => wt(id, {
  agent: 'permission', since,
  sessions: [{ name: 'claude', kind: 'agent', state: 'permission', attention: 'Bash: npm test', index: 2 }],
});

describe('tray: the title next to the ring', () => {
  const at = (h: number, m: number) => new Date(2026, 0, 1, h, m).getTime();
  const withLimit = (percent: number | undefined, runsOutAt: number | null = null): Snapshot => ({ ...snap([]), usage: { limits: percent === undefined ? null : { fiveHour: { percent }, seenAt: 1 }, runsOutAt } as never });
  it('shows the percent, with the run-out hour from 80%, and nothing when no limit is known', () => {
    expect(trayModel(withLimit(32), false).title).toBe('32%');
    expect(trayModel(withLimit(32, at(7, 40)), false).title).toBe('32%');
    expect(trayModel(withLimit(79.6, at(7, 40)), false).title).toBe('80% · 7:40');
    expect(trayModel(withLimit(85, at(7, 5)), false).title).toBe('85% · 7:05');
    expect(trayModel(withLimit(85), false).title).toBe('85%');
    expect(trayModel(withLimit(undefined), false).title).toBe('');
    expect(trayModel(snap([]), false).title).toBe('');
  });
  it('passes the percent to the icon, clamped', () => {
    expect(trayModel(withLimit(32), false).percent).toBe(32);
    expect(trayModel(withLimit(140), false).percent).toBe(100);
    expect('percent' in trayModel(withLimit(undefined), false)).toBe(false);
  });
  it('gives way to the number of tasks needing you', () => {
    const s = { ...withLimit(90, at(7, 40)), repos: snap([asking('a', 1), asking('b', 2)]).repos };
    expect(trayModel(s, false).title).toBe('2');
    expect(trayTitle(1, undefined, null)).toBe('1');
    expect(trayTitle(0, 85, at(7, 40))).toBe('85% · 7:40');
  });
});

describe('tray', () => {
  it('counts needs and review and offers Allow for permission prompts', () => {
    const s = snap([asking('a', 2), wt('b', { review: { summary: 'x', at: 1 }, sessions: [{ name: 'claude', kind: 'agent', state: 'waiting', index: 0 }] }), wt('c')]);
    const m = trayModel(s, false);
    expect(m.title).toBe('1');
    expect(m.needs).toEqual([{ worktreeId: 'a', label: 'stack · a', allow: 2, ask: 'Bash: npm test' }]);
    expect(m.review.map((r) => r.worktreeId)).toEqual(['b']);
  });

  it('needsOf carries "<repo> · <worktree>" and the command, oldest first', () => {
    expect(needsOf(snap([asking('new', 9), asking('old', 1)]))).toEqual([
      { id: 'old', title: 'stack · old', body: 'npm test' },
      { id: 'new', title: 'stack · new', body: 'npm test' },
    ]);
  });

  it('is empty without a snapshot', () => {
    expect(trayModel(null, true)).toEqual({ title: '', needs: [], review: [], dnd: true });
  });
});
