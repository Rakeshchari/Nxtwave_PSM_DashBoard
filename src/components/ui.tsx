'use client';
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './icons';

export function Pill({ label, kind }: { label?: string; kind?: string }) {
  if (!label) return <span className="muted">—</span>;
  return <span className={'pill ' + String(kind ?? label).replace(/\s+/g, '')}>{label}</span>;
}

export function Modal({ onClose, children, narrow, sheet, fit }: { onClose: () => void; children: ReactNode; narrow?: boolean; sheet?: boolean; fit?: boolean }) {
  // the page behind stays still, so there is only one scrollbar
  useEffect(() => {
    const root = document.documentElement;
    const before = root.style.overflow;
    root.style.overflow = 'hidden';
    return () => { root.style.overflow = before; };
  }, []);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  }, [onClose]);
  // Rendered on <body> so the page's entrance animation can never confine the full-screen overlay to a strip of the page.
  const view = (
    <div className="modal" role="dialog" aria-modal="true" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={'modal-box' + (narrow ? ' narrow' : '') + (sheet ? ' sheet' : '') + (fit ? ' fit' : '')}>
        <button className="modal-close" aria-label="Close" onClick={onClose}>×</button>
        {children}
      </div>
    </div>
  );
  return typeof document === 'undefined' ? view : createPortal(view, document.body);
}

type Toast = { id: number; text: string; error?: boolean };
const ToastCtx = createContext<(text: string, error?: boolean) => void>(() => {});
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((text: string, error?: boolean) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-3), { id, text, error }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), error ? 8000 : 4500);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toast-stack" aria-live="polite">
        {toasts.map((t) => <div key={t.id} className={'toast' + (t.error ? ' error' : '')}>{t.text}</div>)}
      </div>
    </ToastCtx.Provider>
  );
}

/** Animated number: counts up to `value` (instantly when the user prefers reduced motion). */
export function CountUp({ value, ms = 700 }: { value: number; ms?: number }) {
  const [shown, setShown] = useState(value);
  useEffect(() => {
    const reduce = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduce || !Number.isFinite(value)) { setShown(value); return; }
    let raf = 0; const from = 0, t0 = performance.now();
    const tick = (t: number) => {
      const k = Math.min(1, (t - t0) / ms), e = 1 - Math.pow(1 - k, 3);
      setShown(Math.round(from + (value - from) * e));
      if (k < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, ms]);
  return <>{shown}</>;
}

export function Empty({ children, icon }: { children: ReactNode; icon?: string }) {
  if (children === 'Loading…') return <div className="loading" role="status" aria-label="Loading"><div className="sk" /><div className="sk" /><div className="sk" /></div>;
  return <div className="empty">{icon && <Icon name={icon} size={28} />}<div>{children}</div></div>;
}

const AVATAR = ['#2a78d6', '#d95926', '#199e70', '#d55181', '#008300', '#6250d6', '#e34948', '#475467'];
export function colorFor(s: string) {
  let h = 0;
  for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return AVATAR[h % AVATAR.length];
}
export function initials(name: string) {
  const parts = String(name || '?').trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '?') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}
export function Avatar({ name, lg }: { name: string; lg?: boolean }) {
  return <span className={'avatar' + (lg ? ' lg' : '')} style={{ background: colorFor(name || '?') }} aria-hidden="true">{initials(name)}</span>;
}
export function Person({ name, sub }: { name: string; sub?: ReactNode }) {
  return <div className="person"><Avatar name={name} /><div style={{ minWidth: 0 }}><b>{name || '—'}</b>{sub ? <small>{sub}</small> : null}</div></div>;
}

/** "Empty → Selected" with status pills. */
const OUTCOME: Record<string, string> = { selected: 'Selected', yes: 'Selected', cleared: 'Selected', rejected: 'Rejected', no: 'Rejected', 'not selected': 'Rejected', 'on hold': 'OnHold', hold: 'OnHold' };
export function outcomeOf(status: string) {
  const s = String(status || '').toLowerCase().trim();
  if (OUTCOME[s]) return OUTCOME[s];
  if (/reject|not (selected|shortlisted)|drop/.test(s)) return 'Rejected';
  if (/select|clear|pass|shortlist|offer|join/.test(s)) return 'Selected';
  if (/hold/.test(s)) return 'OnHold';
  if (/schedul|progress|pending/.test(s)) return 'InProgress';
  return '';
}
export function Transition({ prev, next }: { prev?: string; next?: string }) {
  return (
    <span className="trans">
      <Pill label={prev || 'Empty'} kind={prev ? outcomeOf(prev) || 'x' : 'x'} />
      <span className="arrow">→</span>
      <Pill label={next || 'Empty'} kind={next ? outcomeOf(next) || 'x' : 'x'} />
    </span>
  );
}

export function Skeleton({ h = 18, w = '100%' }: { h?: number; w?: number | string }) {
  return <div className="sk" style={{ height: h, width: w }} />;
}
