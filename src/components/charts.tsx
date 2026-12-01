'use client';
/**
 * Lightweight HTML charts (no chart library): every mark has a hover tooltip; text stays in text ink;
 * status colours always come with a label (legend / tooltip). Palette: see globals.css tokens.
 */
import { parseIst } from '@/lib/client';

/** Single-series daily bars (no legend: the panel title names the series). */
export function DailyBars({ timestamps, days = 14, label = 'updates' }: { timestamps: string[]; days?: number; label?: string }) {
  const dayKey = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const today = new Date();
  const buckets: { key: string; date: Date; n: number }[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(today.getTime() - i * 86_400_000);
    buckets.push({ key: dayKey(d), date: d, n: 0 });
  }
  const idx = new Map(buckets.map((b, i) => [b.key, i]));
  timestamps.forEach((t) => { const d = parseIst(t); if (d) { const i = idx.get(dayKey(d)); if (i !== undefined) buckets[i].n++; } });
  const max = Math.max(1, ...buckets.map((b) => b.n));
  const total = buckets.reduce((s, b) => s + b.n, 0);
  const fmt = (d: Date, o: Intl.DateTimeFormatOptions) => d.toLocaleDateString('en-IN', { ...o, timeZone: 'Asia/Kolkata' });
  return (
    <div className="chart" role="img" aria-label={`${total} ${label} in the last ${days} days`}>
      <div className="bars">
        {buckets.map((b) => (
          <div className="col" key={b.key}>
            <div className={'bar' + (b.n ? '' : ' zero')} style={{ height: `${b.n ? Math.max(4, (b.n / max) * 100) : 1.5}%` }} />
            <div className="tip"><b>{b.n}</b> {label} · {fmt(b.date, { weekday: 'short', day: 'numeric', month: 'short' })}</div>
          </div>
        ))}
      </div>
      <div className="bars-x">
        {buckets.map((b, i) => <span key={b.key}>{i % 2 === (days - 1) % 2 ? fmt(b.date, { day: 'numeric', month: 'short' }) : ''}</span>)}
      </div>
    </div>
  );
}

/** Ordinal pipeline: one hue stepping light → dark; value labels in text ink at the end of each row. */
export function Funnel({ rows }: { rows: { label: string; value: number; onClick?: () => void; hint?: string }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <div className="funnel">
      {rows.map((r, i) => (
        <div className="funnel-row" key={r.label} onClick={r.onClick} role={r.onClick ? 'button' : undefined} tabIndex={r.onClick ? 0 : undefined}
          onKeyDown={(e) => { if (e.key === 'Enter') r.onClick?.(); }}>
          <span className="name">{r.label}</span>
          <div className="track"><div className="fill" style={{ width: `${r.value ? Math.max(2, (r.value / max) * 100) : 0}%`, background: `var(--r${Math.min(6, i + 1)})` }} /></div>
          <span className="val">{r.value}</span>
          <div className="tip"><b>{r.value}</b> · {r.hint ?? r.label}</div>
        </div>
      ))}
    </div>
  );
}

export type Part = { label: string; value: number; cls: string };

/** Segmented 100% bar with 2px gaps, per-segment tooltip and an always-present legend with counts. */
export function StackBar({ parts, tall, legend = true }: { parts: Part[]; tall?: boolean; legend?: boolean }) {
  const total = parts.reduce((s, p) => s + p.value, 0);
  return (
    <div>
      <div className={'stack' + (tall ? ' tall' : '')} role="img" aria-label={parts.map((p) => `${p.label} ${p.value}`).join(', ')}>
        {total === 0 ? <div className="seg-part c-neutral" style={{ flex: 1, opacity: .25 }} /> : parts.filter((p) => p.value > 0).map((p) => (
          <div key={p.label} className={'seg-part ' + p.cls} style={{ flex: p.value }}>
            <div className="tip"><b>{p.value}</b> {p.label} · {Math.round((p.value / total) * 100)}%</div>
          </div>
        ))}
      </div>
      {legend && (
        <div className="legend">
          {parts.map((p) => <span key={p.label}><i className={p.cls} />{p.label} <b>{p.value}</b></span>)}
        </div>
      )}
    </div>
  );
}

/** Ring (donut) for one share: "selected of decided", etc. */
export function Ring({ value, total, size = 96, cls = 'good' }: { value: number; total: number; size?: number; cls?: 'good' | 'info' }) {
  const r = size / 2 - 8, c = 2 * Math.PI * r, pct = total ? value / total : 0;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={`${value} of ${total}`}>
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--line)" strokeWidth={9} />
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={`var(--${cls})`} strokeWidth={9} strokeLinecap="round"
        strokeDasharray={`${c * pct} ${c}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} style={{ transition: 'stroke-dasharray .5s' }} />
      <text x="50%" y="50%" dominantBaseline="central" textAnchor="middle" fontSize={size / 4.6} fontWeight={750} fill="var(--text)">{total ? Math.round(pct * 100) : 0}%</text>
    </svg>
  );
}
