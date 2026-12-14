import { useEffect, useRef } from 'react';
import { MODES, RAIL_W, type Mode } from '../modes/layout';
/** From this 5-hour percent the Usage icon carries a badge. */
export const BADGE_FROM = 80;

const MODE_LABEL: Record<Mode, string> = { full: 'Full', half: 'Half', float: 'Float' };

export interface ToolRailProps {
  mode: Mode;
  onMode(mode: Mode): void;
  menuOpen: boolean;
  onMenu(open: boolean): void;
  usageOpen: boolean;
  onUsage(): void;
  /** The 5-hour limit, 0-100, when reported. */
  usagePercent?: number;
}

/** The icon rail on the window's right edge (tool-window bar): window mode on top, then Usage. */
export function ToolRail({ mode, onMode, menuOpen, onMenu, usageOpen, onUsage, usagePercent }: ToolRailProps) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menuOpen) return;
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) onMenu(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onMenu(false); } };
    window.addEventListener('mousedown', away);
    window.addEventListener('keydown', esc, true);
    return () => { window.removeEventListener('mousedown', away); window.removeEventListener('keydown', esc, true); };
  }, [menuOpen, onMenu]);

  const badge = usagePercent !== undefined && usagePercent >= BADGE_FROM ? `${Math.round(usagePercent)}` : undefined;
  return (
    <nav className="tool-rail" aria-label="Tools" ref={ref} style={{ width: RAIL_W }}>
      <div className="tool-rail-item">
        <button type="button" className="rail-btn" data-selected={menuOpen || undefined} title="Window mode (⇧⌘M)" aria-label="Window mode" aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => onMenu(!menuOpen)}>
          <i className="codicon codicon-multiple-windows" aria-hidden="true" />
        </button>
        {menuOpen && (
          <div className="rail-menu" role="menu" aria-label="Window mode">
            {MODES.map((m) => (
              <button key={m} type="button" role="menuitemradio" aria-checked={m === mode} onClick={() => { onMode(m); onMenu(false); }}>
                <i className={`codicon codicon-${m === mode ? 'check' : 'blank'}`} aria-hidden="true" />{MODE_LABEL[m]}
              </button>
            ))}
          </div>
        )}
      </div>
      <button type="button" className="rail-btn" data-selected={usageOpen || undefined} title="Usage" aria-label={badge ? `Usage, session at ${badge}%` : 'Usage'} aria-pressed={usageOpen} onClick={onUsage}>
        <i className="codicon codicon-graph" aria-hidden="true" />
        {badge && <span className="rail-badge" aria-hidden="true">{badge}</span>}
      </button>
    </nav>
  );
}
