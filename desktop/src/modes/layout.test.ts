import { describe, expect, it } from 'vitest';
import {
  CENTRE_MIN, PANEL_GAP, RAIL_W, fitDock, dockPlan, DEFAULT_SIZES, LINE_H, clampSize, dragValue, heightFromLines, initialLayout, linesFromHeight, maxPanelWidth, modeFromQuery,
  cycleMaximized, toggleMaximized, nextMode, parseLayout, resetSize, resize, serializeLayout, setManagerAt, setMode, stripInput, stripRows,
} from './layout';

describe('mode state', () => {
  it('starts in full with the default sizes', () => {
    const s = initialLayout();
    expect(s.mode).toBe('full');
    expect(s.sizes).toEqual(DEFAULT_SIZES);
  });
  it('cycles full -> half -> float -> full', () => {
    expect(nextMode('full')).toBe('half');
    expect(nextMode('half')).toBe('float');
    expect(nextMode('float')).toBe('full');
  });
  it('setMode changes mode and side, and is stable when nothing changes', () => {
    const s = initialLayout();
    expect(setMode(s, 'half', 'left')).toMatchObject({ mode: 'half', side: 'left' });
    expect(setMode(s, 'full')).toBe(s);
  });
  it('remembers sizes per mode', () => {
    let s = resize(initialLayout(), 'full', 'sidebar', 400);
    s = resize(s, 'half', 'sidebar', 250);
    s = resize(s, 'full', 'manager', 500);
    s = resize(s, 'float', 'lines', 9);
    expect(s.sizes.full).toMatchObject({ sidebar: 400, manager: 500 });
    expect(s.sizes.half.sidebar).toBe(250);
    expect(s.sizes.float.lines).toBe(9);
    expect(s.sizes.half.lines).toBe(6);
  });
  it('clamps widths and lines', () => {
    expect(clampSize('full', 'sidebar', 10)).toBe(200);
    expect(clampSize('full', 'sidebar', 5000)).toBe(600);
    expect(clampSize('half', 'sidebar', 5000)).toBe(360);
    expect(clampSize('full', 'manager', 10)).toBe(280);
    expect(clampSize('half', 'lines', 1)).toBe(3);
    expect(clampSize('half', 'lines', 99)).toBe(12);
    expect(clampSize('half', 'lines', 6.4)).toBe(6);
    expect(clampSize('full', 'sidebar', NaN)).toBe(340);
  });
  it('double-click reset goes back to the default of that mode', () => {
    const s = resetSize(resize(initialLayout(), 'half', 'sidebar', 300), 'half', 'sidebar');
    expect(s.sizes.half.sidebar).toBe(220);
  });
  it('round-trips through JSON and survives garbage', () => {
    const s = resize(setMode(initialLayout(), 'float', 'left'), 'full', 'sidebar', 410);
    expect(parseLayout(serializeLayout(s))).toEqual(s);
    expect(parseLayout('nope')).toEqual(initialLayout());
    expect(parseLayout(null)).toEqual(initialLayout());
    expect(parseLayout('{"mode":"x","sizes":{"full":{"sidebar":"wide","manager":1}}}').sizes.full).toEqual({ sidebar: 340, manager: 280, lines: 6, managerHeight: 280, usage: 380 });
  });
  it('puts the Manager at the side or at the bottom, and remembers it', () => {
    const s = initialLayout();
    expect(s.managerAt).toBe('side');
    expect(setManagerAt(s, 'side')).toBe(s);
    const b = resize(setManagerAt(s, 'bottom'), 'full', 'managerHeight', 5000);
    expect(b.managerAt).toBe('bottom');
    expect(b.sizes.full.managerHeight).toBe(720);
    expect(parseLayout(serializeLayout(b))).toEqual(b);
    expect(parseLayout('{"managerAt":"top"}').managerAt).toBe('side');
  });
  it('reads ?mode=', () => {
    expect(modeFromQuery('?mode=half')).toBe('half');
    expect(modeFromQuery('?mode=nope')).toBeUndefined();
    expect(modeFromQuery('')).toBeUndefined();
  });
});

describe('splitters', () => {
  it('drag moves by the delta within min/max, inverted for a panel on the far side', () => {
    expect(dragValue(300, 40, 200, 600)).toBe(340);
    expect(dragValue(300, -400, 200, 600)).toBe(200);
    expect(dragValue(440, 40, 280, 900, true)).toBe(400);
    expect(dragValue(440, -900, 280, 900, true)).toBe(900);
  });
  it('the strip snaps to whole lines and the drag changes N', () => {
    expect(linesFromHeight(heightFromLines(8))).toBe(8);
    expect(linesFromHeight(6 * LINE_H + 5)).toBe(6);
    expect(linesFromHeight(6 * LINE_H + 9)).toBe(7);
    expect(linesFromHeight(0)).toBe(3);
    expect(linesFromHeight(10_000)).toBe(12);
    const px = dragValue(heightFromLines(6), -3 * LINE_H - 2, heightFromLines(3), heightFromLines(12), true);
    expect(linesFromHeight(px)).toBe(9);
  });
  it('leaves the centre its minimum width', () => {
    expect(maxPanelWidth(1200, 440)).toBe(440);
    expect(maxPanelWidth(300, 440)).toBe(0);
  });
});

describe('manager strip', () => {
  it('types the text then Enter, as one line', () => {
    expect(stripInput('ls')).toEqual([108, 115, 13]);
    expect(stripInput('a\nb')).toEqual([97, 32, 98, 13]);
    expect(stripInput('')).toEqual([13]);
  });
  it('shows exactly N rows, the last ones, padded on top', () => {
    expect(stripRows(['a', 'b', 'c', 'd'], 3)).toEqual(['b', 'c', 'd']);
    expect(stripRows(['a'], 3)).toEqual(['', '', 'a']);
  });
});

describe('maximize', () => {
  it('double-click maximizes a panel and restores on the second', () => {
    expect(toggleMaximized(null, 'session')).toBe('session');
    expect(toggleMaximized('session', 'session')).toBeNull();
    expect(toggleMaximized('session', 'manager')).toBe('manager');
    expect(toggleMaximized('manager', 'manager')).toBeNull();
  });
  it('⌘⇧Enter toggles in Full/Half and walks session, Manager, restore in Float', () => {
    expect(cycleMaximized(null, 'full')).toBe('session');
    expect(cycleMaximized('session', 'half')).toBeNull();
    expect(cycleMaximized('manager', 'full')).toBeNull();
    expect(cycleMaximized(null, 'float')).toBe('session');
    expect(cycleMaximized('session', 'float')).toBe('manager');
    expect(cycleMaximized('manager', 'float')).toBeNull();
  });
  it('restoring keeps the splitter sizes (maximize does not touch them)', () => {
    const s = resize(initialLayout(), 'full', 'sidebar', 420);
    const max = toggleMaximized(null, 'session');
    expect(toggleMaximized(max, 'session')).toBeNull();
    expect(s.sizes.full.sidebar).toBe(420);
  });

  it('remembers the Usage panel width per mode, clamped', () => {
    let s = resize(initialLayout(), 'full', 'usage', 500);
    expect(s.sizes.full.usage).toBe(500);
    expect(resize(s, 'full', 'usage', 5000).sizes.full.usage).toBe(800);
    expect(resize(s, 'full', 'usage', 10).sizes.full.usage).toBe(300);
    expect(s.sizes.half.usage).toBe(380);
    s = parseLayout(serializeLayout(s));
    expect(s.sizes.full.usage).toBe(500);
    expect(parseLayout('{"sizes":{"full":{"usage":"wide"}}}').sizes.full.usage).toBe(380);
  });

  describe('fitDock (the right-hand dock of Full)', () => {
    const W = 1150;
    const centre = (f: ReturnType<typeof fitDock>, o: { sidebar: number; managerOn: boolean; usageOn: boolean; width?: number }) =>
      (o.width ?? W) - 2 * PANEL_GAP - RAIL_W - o.sidebar - PANEL_GAP - (o.managerOn && !f.hideManager ? f.manager + PANEL_GAP : 0) - (o.usageOn ? f.usage + PANEL_GAP : 0);

    it('with no Usage, leaves the Manager as it is while the session keeps its minimum', () => {
      const f = fitDock({ width: W, sidebar: 340, managerOn: true, manager: 440, usageOn: false, usage: 380 });
      expect(f.manager).toBeLessThanOrEqual(440);
      expect(centre(f, { sidebar: 340, managerOn: true, usageOn: false })).toBeGreaterThanOrEqual(CENTRE_MIN);
    });

    it('at 1150px sidebar 340 + session + Manager 440 + Usage 380 cannot all fit: Usage replaces the Manager, the session keeps its minimum, the rail is inside', () => {
      const o = { width: W, sidebar: 340, managerOn: true, manager: 440, usageOn: true, usage: 380 };
      const f = fitDock(o);
      expect(f.hideManager).toBe(true);
      expect(centre(f, { sidebar: 340, managerOn: true, usageOn: true })).toBeGreaterThanOrEqual(CENTRE_MIN);
    });

    it('shrinks the Manager first, then caps Usage to what is left', () => {
      const o = { width: 1500, sidebar: 340, managerOn: true, manager: 440, usageOn: true, usage: 380 };
      const f = fitDock(o);
      expect(f.hideManager).toBe(false);
      expect(f.manager).toBeLessThan(440);
      expect(f.manager).toBeGreaterThanOrEqual(280);
      expect(f.usage).toBe(380);
      expect(centre(f, { sidebar: 340, managerOn: true, usageOn: true, width: 1500 })).toBeGreaterThanOrEqual(CENTRE_MIN);
      const tight = fitDock({ ...o, width: 1370 });
      expect(tight.manager).toBe(280);
      expect(tight.usage).toBeLessThan(380);
      expect(tight.usage).toBeGreaterThanOrEqual(300);
      expect(centre(tight, { sidebar: 340, managerOn: true, usageOn: true, width: 1370 })).toBeGreaterThanOrEqual(CENTRE_MIN);
    });

    it('with room for everything, nothing shrinks', () => {
      expect(fitDock({ width: 2000, sidebar: 340, managerOn: true, manager: 440, usageOn: true, usage: 380 })).toEqual({ manager: 440, usage: 380, hideManager: false });
    });

    it('Usage alone (Manager at the bottom) is capped to the room', () => {
      const f = fitDock({ width: W, sidebar: 340, managerOn: false, manager: 440, usageOn: true, usage: 700 });
      expect(centre(f, { sidebar: 340, managerOn: false, usageOn: true })).toBeGreaterThanOrEqual(CENTRE_MIN);
    });
  });

  describe('dockPlan: the rail and Usage belong to Full', () => {
    const base = { width: 900, sidebar: 220, managerOn: false, manager: 440, usageOn: false, usage: 380, usageOpen: true, maximized: null } as const;
    it('Half and Float have the rail and overlay Usage instead of docking it', () => {
      for (const [mode, width] of [['half', 760], ['float', 520]] as const) {
        const p = dockPlan({ ...base, mode, width, managerOn: true });
        expect(p).toMatchObject({ rail: true, usagePanel: false, usageOverlay: true });
        expect(p.fit.manager).toBe(440); // nothing is taken from the columns
        expect(p.fit.usage).toBeLessThanOrEqual(width - RAIL_W - 4 * PANEL_GAP);
      }
      expect(dockPlan({ ...base, mode: 'half', width: 760 }).fit.usage).toBe(380);
      expect(dockPlan({ ...base, mode: 'float', width: 300 }).fit.usage).toBe(300 - RAIL_W - 4 * PANEL_GAP);
      expect(dockPlan({ ...base, mode: 'half', usageOpen: false })).toMatchObject({ rail: true, usageOverlay: false });
    });
    it('Full shows the panel; back from Half it is as it was', () => {
      const full = dockPlan({ ...base, mode: 'full', width: 1600, sidebar: 340, managerOn: true });
      expect(full).toMatchObject({ rail: true, usagePanel: true, usageOverlay: false });
      expect(dockPlan({ ...base, mode: 'full', width: 1600, sidebar: 340, managerOn: true })).toEqual(full);
    });
    it('a maximized panel hides Usage but keeps the rail', () => {
      expect(dockPlan({ ...base, mode: 'full', width: 1600, maximized: 'manager' })).toMatchObject({ rail: true, usagePanel: false });
    });
    it('layouts saved before the Usage size, or while the bug was live, load sanely', () => {
      const old = parseLayout('{"mode":"half","side":"right","managerAt":"side","sizes":{"full":{"sidebar":340,"manager":440,"lines":6,"managerHeight":280},"half":{"sidebar":220}}}');
      expect(old.mode).toBe('half');
      expect(old.sizes.full.usage).toBe(380);
      expect(old.sizes.half.usage).toBe(380);
      const bad = parseLayout('{"mode":"half","sizes":{"half":{"usage":99999,"manager":-5,"sidebar":0},"full":{"usage":null}}}');
      expect(bad.sizes.half).toMatchObject({ usage: 800, manager: 280, sidebar: 160 });
      expect(bad.sizes.full.usage).toBe(380);
    });
  });
});
