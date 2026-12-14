import type { UsageSnapshot } from './types';

/** From this context percent an agent's row gets the "ctx" chip. */
export const CONTEXT_WARN = 80;

/**
 * Context used (0-100) per worktree id, for the agents whose context is at or past `from`.
 * Rows of usage are per task already (the most recent session speaks); sessions outside Stack have no worktree.
 */
export function contextByWorktree(usage: UsageSnapshot | undefined, from: number = CONTEXT_WARN): Record<string, number> {
  const out: Record<string, number> = {};
  for (const t of usage?.tasks ?? []) {
    if (!t.worktreeId || t.contextPercent === undefined || t.contextPercent < from) continue;
    out[t.worktreeId] = Math.max(out[t.worktreeId] ?? 0, Math.round(t.contextPercent));
  }
  return out;
}
