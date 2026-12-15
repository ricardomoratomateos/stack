/** What the menu-bar popover shows, derived from stackd's snapshot. Pure. */
import { describe, type WorktreeGroup } from '@core/webview/derive';
import type { Snapshot } from '../stackd/api';
import { managerSession } from '../model';
import { sessionPercent } from '../notify/tray';

/** A task's colour and its lighter twin (the context ring); from the design. */
export const PALETTE: Array<{ color: string; light: string }> = [
  { color: '#cc7832', light: '#e8b48a' },
  { color: '#589df6', light: '#a9c9f8' },
  { color: '#7fae6b', light: '#b5d3a7' },
  { color: '#9876aa', light: '#c9b5d3' },
  { color: '#bbb529', light: '#dcd88a' },
];
export const REST_COLOR = '#606366';
export const CTX_HOT = 80;
export const CTX_HOT_COLOR = '#e5534b';

export type Status = 'needs' | 'working' | 'review' | 'idle';

export const STATUS_TEXT: Record<Status, string> = { needs: 'Te necesita', working: 'Trabajando', review: 'Para revisar', idle: 'En espera' };

export interface PopRow {
  id: string;
  name: string;
  status: Status;
  statusText: string;
  color: string;
  /** The context ring's colour: the light twin, red from 80%. */
  ctxColor: string;
  /** Fraction (0-1) of the 5-hour window's tokens; 0 when unknown. */
  share: number;
  /** Context window used, 0-100; undefined when unknown. */
  context?: number;
}

export interface Segment { key: string; color: string; /** Percent of the bar's full width. */ width: number }

export interface PopModel {
  /** null when stackd reports no limits. */
  session: { percent: number; resetsAt?: number; week?: number } | null;
  segments: Segment[];
  /** The tasks worth a glance: any that needs you, works or awaits review, plus idle ones that spent this window. */
  rows: PopRow[];
  /** Idle tasks left out of `rows`. */
  quiet: number;
  /** Where "Pídele algo al Manager" goes; null when no Manager agent lives. */
  manager: { worktreeId: string; index: number } | null;
}

const ORDER: Status[] = ['needs', 'working', 'review', 'idle'];
const statusOf = (g: WorktreeGroup): Status => (g === 'needs' || g === 'working' || g === 'review' ? g : 'idle');

export const pct = (n: number): string => `${Math.round(n)}%`;

/** stroke-dasharray for a ring of radius `r` filled to `fraction` (0-1). */
export function dash(fraction: number, r: number): string {
  const c = 2 * Math.PI * r;
  return `${Math.min(1, Math.max(0, fraction)) * c} ${c}`;
}

export function popModel(snapshot: Snapshot | null): PopModel {
  const usage = snapshot?.usage;
  const percent = sessionPercent(snapshot);
  const limits = usage?.limits;
  const week = limits?.sevenDay?.percent;
  const session = percent === undefined ? null : { percent, resetsAt: limits?.fiveHour?.resetsAt, ...(week !== undefined && Number.isFinite(week) ? { week } : {}) };

  const worktrees = (snapshot?.repos ?? []).flatMap((r) => r.state.worktrees.filter((w) => w.id !== r.state.controlSession?.id).map((w) => describe(w)));
  // Colours by id, so a task keeps its own as others come and go.
  const colorIx = new Map([...worktrees].map((d) => d.wt.id).sort().map((id, i) => [id, i % PALETTE.length]));
  const tasks = usage?.tasks ?? [];
  const rows: PopRow[] = worktrees.map((d) => {
    const mine = tasks.filter((t) => t.worktreeId === d.wt.id);
    const share = mine.reduce((a, t) => a + (Number.isFinite(t.share) ? t.share : 0), 0);
    const context = [...mine].sort((a, z) => z.updatedAt - a.updatedAt).find((t) => t.contextPercent !== undefined)?.contextPercent;
    const p = PALETTE[colorIx.get(d.wt.id) ?? 0];
    const status = statusOf(d.group);
    return {
      id: d.wt.id, name: d.name, status, statusText: STATUS_TEXT[status], color: p.color,
      ctxColor: context !== undefined && context >= CTX_HOT ? CTX_HOT_COLOR : p.light,
      share: Math.min(1, share), ...(context !== undefined ? { context } : {}),
    };
  }).map((r, i) => ({ r, i })).sort((a, z) => ORDER.indexOf(a.r.status) - ORDER.indexOf(z.r.status) || a.i - z.i).map((x) => x.r);
  const all = rows;
  const shown = all.filter((r) => r.status !== 'idle' || r.share > 0);

  // The bar is the session's percent, split by each task's share of it; what no row owns (Manager, other Claudes) is grey.
  const segments: Segment[] = [];
  if (percent !== undefined) {
    let owned = 0;
    for (const r of [...shown].sort((a, z) => z.share - a.share)) {
      if (r.share <= 0) continue;
      owned += r.share;
      segments.push({ key: r.id, color: r.color, width: r.share * percent });
    }
    if (owned < 1 && usage && usage.tasks.length > 0) segments.push({ key: 'rest', color: REST_COLOR, width: (1 - owned) * percent });
  }

  const control = (snapshot?.repos ?? []).map((r) => r.state.controlSession).find((c) => c && managerSession(c));
  const agent = managerSession(control);
  return { session, segments, rows: shown, quiet: all.length - shown.length, manager: control && agent ? { worktreeId: control.id, index: agent.index } : null };
}
