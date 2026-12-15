import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useStackd } from '../stackd/useStackd';
import { shortClock } from '../notify/tray';
import { dash, pct, popModel, type PopRow } from './model';

const R_OUT = 12;
const R_IN = 7;

function Ring({ row }: { row: PopRow }) {
  const label = `${pct(row.share * 100)} de la sesión${row.context !== undefined ? `, contexto al ${pct(row.context)}` : ''}`;
  return (
    <svg width="30" height="30" viewBox="0 0 30 30" role="img" aria-label={label} className="ring">
      <circle cx="15" cy="15" r={R_OUT} fill="none" className="ring-track-out" strokeWidth="3" />
      <circle cx="15" cy="15" r={R_OUT} fill="none" stroke={row.color} strokeWidth="3" strokeLinecap="round" strokeDasharray={dash(row.share, R_OUT)} transform="rotate(-90 15 15)" />
      <circle cx="15" cy="15" r={R_IN} fill="none" className="ring-track-in" strokeWidth="2" />
      <circle cx="15" cy="15" r={R_IN} fill="none" stroke={row.ctxColor} strokeWidth="2" strokeLinecap="round" strokeDasharray={dash((row.context ?? 0) / 100, R_IN)} transform="rotate(-90 15 15)" />
    </svg>
  );
}

/** The menu-bar popover: the session's quota, one row per task, and a line to the Manager. */
export function Popover() {
  const { snapshot, api } = useStackd();
  const model = popModel(snapshot);
  const root = useRef<HTMLElement>(null);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  // The window is as tall as its content.
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    let last = 0;
    const fit = () => {
      const h = Math.ceil(el.getBoundingClientRect().height);
      if (h > 0 && h !== last) { last = h; void invoke('tray_fit', { height: h }).catch(() => { last = 0; }); }
    };
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    fit();
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!note) return;
    const t = window.setTimeout(() => setNote(null), note.ok ? 2000 : 6000);
    return () => window.clearTimeout(t);
  }, [note]);

  const send = async () => {
    const body = text.trim();
    if (!body || !model.manager || sending) return;
    setSending(true);
    try {
      await api.command('sendToAgent', { worktreeId: model.manager.worktreeId, windowIndex: model.manager.index, text: body });
      setText('');
      setNote({ ok: true, text: 'Enviado' });
    } catch (e) {
      setNote({ ok: false, text: String(e instanceof Error ? e.message : e) });
    } finally {
      setSending(false);
    }
  };

  const { session } = model;
  return (
    <section aria-label="Stack" className="pop" ref={root}>
      <div className="quota">
        {session ? (
          <>
            <div className="quota-line">
              <span className="quota-k">Sesión</span>
              <span className="mono">{pct(session.percent)}</span>
              <span className="grow" />
              <span className="dim">
                {session.resetsAt !== undefined ? `reinicia ${shortClock(session.resetsAt)}` : ''}
                {session.resetsAt !== undefined && session.week !== undefined ? ' · ' : ''}
                {session.week !== undefined ? `semana ${pct(session.week)}` : ''}
              </span>
            </div>
            <div className="bar" role="img" aria-label={`Sesión al ${pct(session.percent)}`}>
              {model.segments.map((s) => <span key={s.key} style={{ width: `${s.width}%`, background: s.color }} />)}
            </div>
          </>
        ) : (
          <div className="quota-line dim">Sin datos de cuota</div>
        )}
      </div>

      <div className="rows">
        {model.rows.length === 0 && <div className="empty">{model.quiet > 0 ? 'Nada en marcha' : 'No hay tareas'}</div>}
        {model.rows.map((r) => (
          <button key={r.id} type="button" className="row" data-status={r.status} onClick={() => void invoke('tray_select', { id: r.id })}>
            <Ring row={r} />
            <span className="row-text">
              <span className="row-name">{r.name}</span>
              <span className="row-status">
                <span className="st">{r.statusText}</span>
                {r.context !== undefined && <span className="dim"> · ctx {pct(r.context)}</span>}
              </span>
            </span>
            <span className="mono share">{r.share > 0 ? pct(r.share * 100) : ''}</span>
          </button>
        ))}
        {model.quiet > 0 && (
          <button type="button" className="quiet" onClick={() => void invoke('tray_open', { newTask: false })}>
            {model.quiet === 1 ? '1 tarea más en espera' : `${model.quiet} tareas más en espera`}
          </button>
        )}
      </div>

      <form className="ask" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <label htmlFor="manager-ask" className="sr">Pídele algo al Manager</label>
        <input id="manager-ask" placeholder="Pídele algo al Manager…" value={text} disabled={!model.manager} autoComplete="off" spellCheck={false} onChange={(e) => setText(e.target.value)} />
        <button type="submit" aria-label="Enviar al Manager" disabled={!model.manager || sending || !text.trim()}>
          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M7 12 V2 M2.5 6.5 L7 2 L11.5 6.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
      </form>
      {note && <div className={`note${note.ok ? '' : ' err'}`} role="status">{note.text}</div>}

      <footer>
        <button type="button" className="link" onClick={() => void invoke('tray_open', { newTask: false })}>Abrir Stack</button>
        <span className="grow" />
        <button type="button" className="link dimlink" onClick={() => void invoke('tray_open', { newTask: true })}>Nueva tarea</button>
      </footer>
    </section>
  );
}
