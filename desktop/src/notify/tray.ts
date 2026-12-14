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
  /** Text next to the icon: "2 · 1" with a diamond each. */
  title: string;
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

/** From this 5-hour percent the menu-bar item turns to the warning glyph. */
export const TRAY_WARN = 80;

/**
 * The 5-hour session next to the icon: "◔ 32%", or "⚠︎ 85%" from 80% (a macOS menu-bar title cannot be
 * coloured, so the glyph carries the amber). Empty when no limit is known.
 */
export function usageTitle(snapshot: Snapshot | null): string {
  const p = snapshot?.usage?.limits?.fiveHour?.percent;
  if (p === undefined || !Number.isFinite(p)) return '';
  return `${p >= TRAY_WARN ? '⚠︎' : '◔'} ${Math.round(p)}%`;
}

export function trayModel(snapshot: Snapshot | null, dnd: boolean): TrayModel {
  const all = rows(snapshot);
  const entry = (r: Row): TrayEntry => {
    const ask = r.d.group === 'needs' ? r.d.wt.sessions.find((s) => s.kind === 'agent' && s.state === 'permission') : undefined;
    return { worktreeId: r.d.wt.id, label: `${r.repo} · ${nameOf(r.d.wt)}`, allow: ask?.index, ...(ask?.attention ? { ask: ask.attention } : {}) };
  };
  const needs = all.filter((r) => r.d.group === 'needs').map(entry);
  const review = all.filter((r) => r.d.group === 'review').map(entry);
  const usage = usageTitle(snapshot);
  return { title: `◆ ${needs.length}  ◇ ${review.length}${usage ? `  ${usage}` : ''}`, needs, review, dnd };
}
