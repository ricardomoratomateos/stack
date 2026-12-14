import { useMemo } from 'react';
import type { UsageSnapshot } from '@core/usage/types';
import { clock, groupUsage, marginLabel, percent, resetLabel, tokens } from './format';
import './usage.css';

export interface UsageTabProps {
  usage: UsageSnapshot | undefined;
  /** Tasks that run opencode: listed with "—", it reports no usage. */
  others: Array<{ id: string; name: string }>;
  /** Percent the guard stops new work at (0 = off), as the user last set it. */
  guardPercent: number;
  onGuard(percent: number): void;
}

/** Percent at which the switch turns the guard on. */
export const GUARD_ON = 90;

const hot = (p: number | undefined) => p !== undefined && p >= 80;

export function UsageTab({ usage, others, guardPercent, onGuard }: UsageTabProps) {
  const grouped = useMemo(() => (usage ? groupUsage(usage, others) : undefined), [usage, others]);
  const rows = grouped?.rows ?? [];
  const empty = !usage || (usage.tasks.length === 0 && usage.tokensToday === 0 && !usage.limits);
  const five = usage?.limits?.fiveHour;
  const week = usage?.limits?.sevenDay;
  const max = usage ? Math.max(1, ...usage.buckets.map((b) => b.total)) : 1;

  return (
    <div className="usage" role="region" aria-label="Usage">
      {empty ? (
        <div className="usage-empty">
          <p>No usage yet</p>
          <span>Numbers appear once a Claude Code agent started by Stack has answered. Stack reads them from Claude Code's status line.</span>
        </div>
      ) : usage && (
        <>
          <div className="usage-tiles">
            <div className="usage-tile">
              <span className="usage-k">Session 5 h</span>
              <span className="usage-v" data-hot={hot(five?.percent) || undefined}>{percent(five?.percent)}</span>
              <span className="usage-k">{five ? `resets ${resetLabel(five.resetsAt, usage.now)}` : 'not reported'}</span>
            </div>
            <div className="usage-tile">
              <span className="usage-k">Week</span>
              <span className="usage-v" data-hot={hot(week?.percent) || undefined}>{percent(week?.percent)}</span>
              <span className="usage-k">{week ? `resets ${resetLabel(week.resetsAt, usage.now)}` : 'not reported'}</span>
            </div>
            <div className="usage-tile">
              <span className="usage-k">Tokens today</span>
              <span className="usage-v">{tokens(usage.tokensToday)}</span>
              <span className="usage-k">{usage.cacheShare === null ? 'cache share unknown' : `${Math.round(usage.cacheShare * 100)}% from cache`}</span>
            </div>
            <div className="usage-tile">
              <span className="usage-k">Runs out at</span>
              <span className="usage-v" data-hot={usage.runsOutAt !== null || undefined}>{usage.runsOutAt === null ? '—' : clock(usage.runsOutAt)}</span>
              <span className="usage-k">{usage.runsOutAt === null ? (five ? 'not at this pace' : 'unknown') : marginLabel(usage.runsOutAt, five?.resetsAt) ?? ''}</span>
            </div>
          </div>
          {!usage.limits && <p className="usage-note">Plan limits unavailable (API key or not reported).</p>}

          <section className="usage-card">
            <header className="usage-card-head">
              <span className="usage-title">Current window · tokens every 15 min</span>
              <div className="usage-legends">
                {grouped?.legend.map((l) => (
                  <span key={l.id} className="usage-legend"><i style={{ background: l.color }} />{l.name}</span>
                ))}
                <span className="usage-legend"><i className="ghost" />projected</span>
              </div>
            </header>
            <div className="usage-chart" role="img" aria-label="Tokens per 15 minutes, by task">
              {(grouped?.buckets ?? []).map((b) => (
                <div key={b.start} className="usage-bar" title={`${clock(b.start)} · ${tokens(b.total)}${b.projected ? ' (projected)' : ''}`} data-now={usage.now >= b.start && usage.now < b.start + usage.bucketMs || undefined}>
                  {b.projected
                    ? <span className="usage-seg ghost" style={{ height: `${(b.total / max) * 100}%` }} />
                    : b.parts.map((p) => (
                      <span key={p.id} className="usage-seg" title={`${p.name} · ${tokens(p.tokens)}`} style={{ height: `${(p.tokens / max) * 100}%`, background: p.color }} />
                    ))}
                </div>
              ))}
            </div>
            <div className="usage-axis">
              <span>{clock(usage.buckets[0]?.start)}</span>
              <span>now {clock(usage.now)}</span>
              <span>{clock(usage.window.end)}</span>
            </div>
          </section>

          <section className="usage-card usage-table" aria-label="Tokens per task">
            <div className="usage-row usage-head">
              <span>Task</span><span className="n">Input</span><span className="n">Output</span><span className="n">Context</span><span className="n">Share</span>
            </div>
            {rows.length === 0 && <div className="usage-row"><span className="usage-k">No tasks reported yet.</span></div>}
            {rows.map((r) => (
              <div key={r.key} className="usage-row">
                <span className="usage-name" title={r.model ? `${r.name} · ${r.model}` : r.name}>
                  <i style={{ background: r.color }} />
                  <span className="usage-name-text">
                    <span>{r.name}</span>
                    {!r.unreported && r.model && <span className="usage-model">{r.model}</span>}
                  </span>
                </span>
                <span className="n dim">{r.unreported ? '—' : tokens(r.inputTokens)}</span>
                <span className="n dim">{r.unreported ? '—' : tokens(r.outputTokens)}</span>
                <span className="n" data-hot={hot(r.contextPercent) || undefined}>{r.unreported || r.merged ? '—' : percent(r.contextPercent)}</span>
                <span className="n">{r.unreported ? '—' : percent(r.share * 100)}</span>
              </div>
            ))}
          </section>
        </>
      )}

      <div className="usage-card usage-guard">
        <label htmlFor="usage-guard">
          At <b>{GUARD_ON}%</b> of the 5-hour session: don't start new tasks or agents, and notify me once.
          {usage?.guard.active && <em> The guard is on hold right now.</em>}
        </label>
        <button
          id="usage-guard" type="button" role="switch" aria-checked={guardPercent > 0} aria-label={`Turn the ${GUARD_ON}% guard ${guardPercent > 0 ? 'off' : 'on'}`}
          className="usage-switch" data-on={guardPercent > 0 || undefined}
          onClick={() => onGuard(guardPercent > 0 ? 0 : GUARD_ON)}
        ><span /></button>
      </div>
    </div>
  );
}
