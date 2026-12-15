/** What the menu-bar item shows, derived from stackd's snapshot. Pure. */
import { attentionOf, describe, nameOf, type Described } from '@core/webview/derive';
import type { Snapshot } from '../stackd/api';
import type { Need } from './policy';

export interface TrayEntry {
  worktreeId: string;
  label: string;
  /** The session asking for permission: the menu offers Allow for it. */
  allow?: number;
  /** What it asks (its `attention`): the Allow item names it, and sends it back as `expect`. */
  ask?: string;
}

export interface TrayModel {
  /** Text next to the icon (see trayTitle). */
  title: string;
  /** The 5-hour percent the icon's ring shows; absent when unknown. */
  percent?: number;
  needs: TrayEntry[];
  review: TrayEntry[];
  dnd: boolean;
}

const baseName = (p: string) => p.replace(/\/+$/, '').split('/').pop() || p;

interface Row { repo: string; d: Described }

function rows(snapshot: Snapshot | null): Row[] {
  return (snapshot?.repos ?? []).flatMap((r) => r.state.worktrees.map((wt) => ({ repo: baseName(r.repoRoot), d: describe(wt) })));
}


function bodyOf(d: Described): string {
  const a = attentionOf(d.wt);
  return a?.command ?? a?.text ?? 'Needs you';
}

/** Every worktree needing you, with the repo's name and the pending command/question. */
export function needsOf(snapshot: Snapshot | null): Need[] {
  return rows(snapshot)
    .filter((r) => r.d.group === 'needs')
    .sort((a, b) => (a.d.wt.since ?? Infinity) - (b.d.wt.since ?? Infinity))
    .map((r) => ({
      id: r.d.wt.id,
      title: `${r.repo} · ${nameOf(r.d.wt)}`,
      body: bodyOf(r.d),
    }));
}

/** From this 5-hour percent the menu-bar title adds the hour the session runs out. */
export const TRAY_WARN = 80;

/** 7:40, not 07:40 (the design's icon states). */
export function shortClock(ms: number): string {
  const d = new Date(ms);
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** The 5-hour percent, 0-100, or undefined when no limit is known. */
export function sessionPercent(snapshot: Snapshot | null): number | undefined {
  const p = snapshot?.usage?.limits?.fiveHour?.percent;
  return p === undefined || !Number.isFinite(p) ? undefined : Math.min(100, Math.max(0, p));
}

/**
 * Text next to the menu-bar ring: the number of tasks needing you when there are any; else the 5-hour percent,
 * with the hour it runs out from 80% ("85% · 7:40"); empty when no limit is known.
 */
export function trayTitle(needs: number, percent: number | undefined, runsOutAt: number | null | undefined): string {
  if (needs > 0) return String(needs);
  if (percent === undefined) return '';
  const p = `${Math.round(percent)}%`;
  return Math.round(percent) >= TRAY_WARN && runsOutAt ? `${p} · ${shortClock(runsOutAt)}` : p;
}

export function trayModel(snapshot: Snapshot | null, dnd: boolean): TrayModel {
  const all = rows(snapshot);
  const entry = (r: Row): TrayEntry => {
    const ask = r.d.group === 'needs' ? r.d.wt.sessions.find((s) => s.kind === 'agent' && s.state === 'permission') : undefined;
    return { worktreeId: r.d.wt.id, label: `${r.repo} · ${nameOf(r.d.wt)}`, allow: ask?.index, ...(ask?.attention ? { ask: ask.attention } : {}) };
  };
  const needs = all.filter((r) => r.d.group === 'needs').map(entry);
  const review = all.filter((r) => r.d.group === 'review').map(entry);
  const percent = sessionPercent(snapshot);
  return { title: trayTitle(needs.length, percent, snapshot?.usage?.runsOutAt), ...(percent === undefined ? {} : { percent }), needs, review, dnd };
}
