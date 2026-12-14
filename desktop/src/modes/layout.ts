/**
 * Window modes and panel sizes. Pure: the app keeps one `LayoutState`, the
 * Rust side only moves/sizes the window. Sizes are remembered per mode.
 */
export type Mode = 'full' | 'half' | 'float';
export type Side = 'left' | 'right';
/** Where the Manager sits in Full: a column beside the session, or a panel under it. */
export type ManagerAt = 'side' | 'bottom';
export const MODES: readonly Mode[] = ['full', 'half', 'float'];

/** Height of one line of the Manager strip, in px (the strip snaps to whole lines). */
export const LINE_H = 16;
export const LINES = { min: 3, max: 12, default: 6 } as const;

export interface Sizes {
  /** Sidebar width, px (Full and Half). */
  sidebar: number;
  /** Manager column width, px (Full). */
  manager: number;
  /** Manager strip: lines shown (Half and Float). */
  lines: number;
  /** Manager panel height, px (Full, with the Manager at the bottom). */
  managerHeight: number;
  /** Usage panel width, px (Full, docked between the Manager column and the icon rail). */
  usage: number;
}
export type SizeKey = keyof Sizes;

export interface LayoutState {
  mode: Mode;
  side: Side;
  managerAt: ManagerAt;
  sizes: Record<Mode, Sizes>;
}

export const DEFAULT_SIZES: Record<Mode, Sizes> = {
  full: { sidebar: 340, manager: 440, lines: LINES.default, managerHeight: 280, usage: 380 },
  half: { sidebar: 220, manager: 440, lines: LINES.default, managerHeight: 280, usage: 380 },
  float: { sidebar: 220, manager: 440, lines: LINES.default, managerHeight: 280, usage: 380 },
};

/** Min/max per size (px, or lines). Half keeps the sidebar narrower so the session has room. */
export function limits(mode: Mode, key: SizeKey): { min: number; max: number } {
  if (key === 'lines') return { min: LINES.min, max: LINES.max };
  if (key === 'manager') return { min: 280, max: 900 };
  if (key === 'usage') return { min: 300, max: 800 };
  if (key === 'managerHeight') return { min: 120, max: 720 };
  return mode === 'half' ? { min: 160, max: 360 } : { min: 200, max: 600 };
}

export const clampTo = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v));

export function clampSize(mode: Mode, key: SizeKey, v: number): number {
  const { min, max } = limits(mode, key);
  const n = Number.isFinite(v) ? v : DEFAULT_SIZES[mode][key];
  return clampTo(key === 'lines' ? Math.round(n) : n, min, max);
}

export const initialLayout = (): LayoutState => ({ mode: 'full', side: 'right', managerAt: 'side', sizes: structuredClone(DEFAULT_SIZES) });

export function setMode(s: LayoutState, mode: Mode, side: Side = s.side): LayoutState {
  return mode === s.mode && side === s.side ? s : { ...s, mode, side };
}

/** Full only: the Manager as a column beside the session, or as a panel under it. */
export function setManagerAt(s: LayoutState, managerAt: ManagerAt): LayoutState {
  return managerAt === s.managerAt ? s : { ...s, managerAt };
}

/** Full → Half → Float → Full. */
export function nextMode(mode: Mode): Mode {
  return MODES[(MODES.indexOf(mode) + 1) % MODES.length];
}

export function resize(s: LayoutState, mode: Mode, key: SizeKey, v: number): LayoutState {
  const value = clampSize(mode, key, v);
  if (s.sizes[mode][key] === value) return s;
  return { ...s, sizes: { ...s.sizes, [mode]: { ...s.sizes[mode], [key]: value } } };
}

export const resetSize = (s: LayoutState, mode: Mode, key: SizeKey): LayoutState => resize(s, mode, key, DEFAULT_SIZES[mode][key]);

/** Strip height for `lines` lines, px. */
export const heightFromLines = (lines: number): number => lines * LINE_H;
/** The whole number of lines closest to `px`, within the allowed range. */
export const linesFromHeight = (px: number): number => clampSize('half', 'lines', Math.round(px / LINE_H));

/**
 * New size while dragging a splitter that started at `start` and moved by `delta` px.
 * `invert`: the panel is on the far side of the handle (growing means moving towards the origin).
 */
export function dragValue(start: number, delta: number, min: number, max: number, invert = false): number {
  return clampTo(start + (invert ? -delta : delta), min, max);
}

/** Widest a side panel may be so the session in the middle keeps `centreMin` px. */
export function maxPanelWidth(containerWidth: number, others: number, centreMin = 320): number {
  return Math.max(0, containerWidth - others - centreMin);
}

// ── Full's right-hand dock: Manager column, Usage panel, icon rail ──────────

/** Width of the icon rail, px. It is always on screen in Full. */
export const RAIL_W = 40;
/** The gap between panels (--app-gap), px; also the width of a splitter. */
export const PANEL_GAP = 10;
export const CENTRE_MIN = 320;

export interface DockInput {
  /** The .app width, px (padding included). */
  width: number;
  /** The sidebar's width, 0 when it is not shown. */
  sidebar: number;
  managerOn: boolean;
  manager: number;
  usageOn: boolean;
  usage: number;
}
export interface DockFit {
  manager: number;
  usage: number;
  /** Usage takes the Manager column's place: the two do not fit beside the session. */
  hideManager: boolean;
}

/**
 * What the Manager column and the Usage panel get so the rail stays visible and the session keeps its
 * CENTRE_MIN. The remembered sizes are wishes. The Manager shrinks first (down to its minimum), then the
 * Usage panel is capped to what is left; if that is under its own minimum, Usage replaces the Manager column.
 */
export function fitDock(i: DockInput): DockFit {
  const fixed = 2 * PANEL_GAP + RAIL_W + i.sidebar + (i.sidebar > 0 ? PANEL_GAP : 0) + CENTRE_MIN;
  const room = Math.max(0, i.width - fixed);
  const alone = (want: number) => Math.max(0, Math.min(want, room - PANEL_GAP));
  if (!i.usageOn) return { manager: i.managerOn ? alone(i.manager) : i.manager, usage: i.usage, hideManager: false };
  if (!i.managerOn) return { manager: i.manager, usage: alone(i.usage), hideManager: false };
  const both = room - 2 * PANEL_GAP;
  if (i.manager + i.usage <= both) return { manager: i.manager, usage: i.usage, hideManager: false };
  const manager = Math.min(i.manager, Math.max(limits('full', 'manager').min, both - i.usage));
  const usage = Math.min(i.usage, both - manager);
  if (usage >= limits('full', 'usage').min) return { manager, usage, hideManager: false };
  return { manager: i.manager, usage: alone(i.usage), hideManager: true };
}

export interface DockPlan {
  /** The icon rail: every mode. */
  rail: boolean;
  /** Full: the Usage panel docked beside the Manager column (nothing maximized). */
  usagePanel: boolean;
  /** Half and Float: Usage floats over the session area instead, so it never squeezes the columns. */
  usageOverlay: boolean;
  fit: DockFit;
}

/**
 * Everything the rail and Usage take from the width, in one place. The rail is 40px in every mode.
 * Full docks Usage; Half and Float overlay it (`fit.usage` is then its width: the wish, capped to the window).
 * `usageOpen` is remembered across modes.
 */
export function dockPlan(i: DockInput & { mode: Mode; usageOpen: boolean; maximized: Maximized }): DockPlan {
  if (i.mode !== 'full') {
    const room = Math.max(0, i.width - RAIL_W - 4 * PANEL_GAP);
    return { rail: true, usagePanel: false, usageOverlay: i.usageOpen, fit: { manager: i.manager, usage: Math.min(i.usage, room), hideManager: false } };
  }
  const usagePanel = i.usageOpen && i.maximized === null;
  const managerOn = i.managerOn && i.maximized === null;
  return { rail: true, usagePanel, usageOverlay: false, fit: fitDock({ ...i, managerOn, usageOn: usagePanel }) };
}

// ── maximize (double-click a tab / the Manager header, ⌘⇧Enter) ─────────────

/** Which panel fills the window; `null` = the normal layout. Not stored with the sizes, so restoring is just `null`. */
export type Maximized = 'session' | 'manager' | null;

/** Double-click on a panel: maximize it, or restore when it already is. */
export const toggleMaximized = (cur: Maximized, target: 'session' | 'manager'): Maximized => (cur === target ? null : target);

/**
 * ⌘⇧Enter. Full/Half: maximize the session, or restore. Float: session -> Manager-only -> restore.
 */
export function cycleMaximized(cur: Maximized, mode: Mode): Maximized {
  if (cur === null) return 'session';
  if (mode === 'float' && cur === 'session') return 'manager';
  return null;
}

// ── persistence ─────────────────────────────────────────────────────────────

export const LAYOUT_KEY = 'stack.layout';

export const serializeLayout = (s: LayoutState): string => JSON.stringify(s);

/** Lenient: anything missing or out of range falls back to the defaults. */
export function parseLayout(raw: string | null | undefined): LayoutState {
  const out = initialLayout();
  if (!raw) return out;
  let j: unknown;
  try { j = JSON.parse(raw); } catch { return out; }
  if (!j || typeof j !== 'object') return out;
  const o = j as { mode?: unknown; side?: unknown; managerAt?: unknown; sizes?: Record<string, Partial<Record<SizeKey, unknown>>> };
  if (MODES.includes(o.mode as Mode)) out.mode = o.mode as Mode;
  if (o.side === 'left' || o.side === 'right') out.side = o.side;
  if (o.managerAt === 'side' || o.managerAt === 'bottom') out.managerAt = o.managerAt;
  for (const m of MODES) {
    for (const k of ['sidebar', 'manager', 'lines', 'managerHeight', 'usage'] as const) {
      const v = o.sizes?.[m]?.[k];
      if (typeof v === 'number' && Number.isFinite(v)) out.sizes[m][k] = clampSize(m, k, v);
    }
  }
  return out;
}

export function loadLayout(): LayoutState {
  try { return parseLayout(localStorage.getItem(LAYOUT_KEY)); } catch { return initialLayout(); }
}

export function saveLayout(s: LayoutState): void {
  try { localStorage.setItem(LAYOUT_KEY, serializeLayout(s)); } catch { /* the layout lasts until reload */ }
}

/** `?mode=half|float|full` (dev: start in a mode without touching the saved one). */
export function modeFromQuery(search: string): Mode | undefined {
  const v = new URLSearchParams(search).get('mode');
  return MODES.find((m) => m === v);
}

// ── Manager strip ───────────────────────────────────────────────────────────

/** What typing a line into the strip sends to the Manager pane: the text, then Enter. */
export function stripInput(text: string): number[] {
  return [...new TextEncoder().encode(text.replace(/[\r\n]+/g, ' ')), 13];
}

/** The strip shows `n` rows; pad at the top so a short buffer still fills it. */
export function stripRows(lines: string[], n: number): string[] {
  const tail = lines.slice(-n);
  return [...Array<string>(Math.max(0, n - tail.length)).fill(''), ...tail];
}
