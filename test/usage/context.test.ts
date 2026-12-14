import { describe, it, expect } from 'vitest';
import { contextByWorktree } from '../../src/usage/context';
import type { UsageSnapshot } from '../../src/usage/types';

const usage = (tasks: Array<Partial<UsageSnapshot['tasks'][number]>>): UsageSnapshot => ({ tasks } as never);

describe('contextByWorktree', () => {
  it('keeps tasks at 80% or more, rounded, and skips sessions outside Stack', () => {
    expect(contextByWorktree(usage([
      { key: 'a', worktreeId: 'a', contextPercent: 86.4 },
      { key: 'b', worktreeId: 'b', contextPercent: 79.9 },
      { key: 'session:x', contextPercent: 95 },
      { key: 'c', worktreeId: 'c' },
    ]))).toEqual({ a: 86 });
    expect(contextByWorktree(undefined)).toEqual({});
    expect(contextByWorktree(usage([{ key: 'b', worktreeId: 'b', contextPercent: 70 }]), 60)).toEqual({ b: 70 });
  });
});
