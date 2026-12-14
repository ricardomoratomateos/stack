/** What stackd reports about Claude usage; the desktop's Usage tab renders it as is (type-only imports, erased at build). */

export interface UsageLimit {
  /** 0–100, as Claude Code reports it. */
  percent: number;
  /** Epoch ms when this window resets; undefined when not reported. */
  resetsAt?: number;
}

export interface UsageBucket {
  /** Epoch ms of the bucket's start (15-minute buckets). */
  start: number;
  /** Tokens per task key (see UsageTaskRow.key). */
  tokens: Record<string, number>;
  total: number;
  /** A forecast, not a measurement: drawn dashed. */
  projected?: true;
}

export interface UsageTaskRow {
  /** Worktree id, or `session:<id>` for a session no task owns. */
  key: string;
  worktreeId?: string;
  label?: string;
  model?: string;
  inputTokens: number;
  outputTokens: number;
  /** Context window used, 0–100. */
  contextPercent?: number;
  /** Tokens this task spent in the current 5-hour window. */
  windowTokens: number;
  /** Fraction (0–1) of the window's tokens. */
  share: number;
  updatedAt: number;
}

export interface UsageSnapshot {
  now: number;
  bucketMs: number;
  /** The plan's limits as last reported; null when Claude Code never sent them (API key, older version). */
  limits: { fiveHour?: UsageLimit; sevenDay?: UsageLimit; seenAt: number } | null;
  /** The current 5-hour window the buckets cover. */
  window: { start: number; end: number };
  buckets: UsageBucket[];
  tasks: UsageTaskRow[];
  tokensToday: number;
  /** Share (0–1) of input read from the prompt cache, from the latest turns; null when unknown. */
  cacheShare: number | null;
  /** When the 5-hour limit reaches 100% at the recent pace, before it resets; null when it will not. */
  runsOutAt: number | null;
  guard: { percent: number; active: boolean };
}
