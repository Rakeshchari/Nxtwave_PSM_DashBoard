'use client';
/** Phase 3 — interview prep from the "Edge Team drill down" tab: the PSM named by the ISE records prep, drilldown and RSA call details. */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, fmtDateTime } from '@/lib/client';
import { Icon } from './icons';
import { Empty, Modal, Person, Pill, useToast } from './ui';
import { PrepDocBuilder } from './PrepDocs';

interface PrepRow {
  key: string; row: number; present: boolean; baseline: boolean; interviewMs: number | null;
  candidate: string; mobile: string; company: string; jobId: string; product: string; pc: string;
  interviewDate: string; interviewTime: string; round: string; za: string; status: string;
  resume: string; hubspot: string; mode: string; meeting: string; recording: string; transcript: string; dateOfEntry: string;
  values: Record<string, string>; form: { prepDate: string; prepTime: string };
  prepGiven: string; prepBy: string; assignedEmails: string[];
  submission: null | { fields: Record<string, string>; by: string; at: string };
  write: { status: string; error: string; at: string; attempts: number; possible: boolean };
  firstSeenAt: string;
}

const DAY = 86_400_000;
const isOpen = (p: PrepRow) => !p.prepGiven && (p.interviewMs === null ? !p.baseline : p.interviewMs >= Date.now() - 2 * DAY);
/** The sheet's "Interview Date" cell holds a status instead of a date for interviews not fixed yet. */
const dateKind = (t: string): '' | 'yet' | 'tbf' => (/yet\s+to\s+(be\s+)?(final|schedul)/i.test(t) ? 'yet' : /to\s+be\s+(final|schedul)/i.test(t) ? 'tbf' : '');
// The same lists as the drop-downs of the sheet's drill-down tab.
const DRILL_BY = ['Parinitha', 'Tirupathi', 'Sujatha', 'chandana', 'Pramod', 'Arun', 'Lakshmi', 'Hemanth', 'Ahmed', 'Rakesh'];
const RSA_BY = ['Ahmed', 'Rakesh', 'Hemanth'];
const CALL_REMARKS = ['Call Done', "Didn't respond", 'Her voice is not audible', 'Need to call back at 1 PM', 'Not Answering', 'Not reachable', "User didn't remember the interview process", 'Call back', 'Busy', 'Switched off'];
const pad = (n: number) => String(n).padStart(2, '0');
/** The sheet text ("8-12-2026 12:32PM", "08-12-2026 14:30") → the value of a date-time picker ("2026-12-08T12:32"); '' when it is not a date-time. */
function dtInput(text: string): string {
  const m = String(text || '').trim().match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})[ ,T]+(\d{1,2}):(\d{2})\s*([AaPp][Mm])?$/);
  if (!m) return '';
  let h = +m[4]; const ap = (m[6] || '').toUpperCase();
  if (ap === 'PM' && h < 12) h += 12; if (ap === 'AM' && h === 12) h = 0;
  if (+m[2] < 1 || +m[2] > 12 || h > 23 || +m[5] > 59) return '';
  return `${m[3]}-${pad(+m[2])}-${pad(+m[1])}T${pad(h)}:${m[5]}`;
}
/** A date-time picker value → the sheet's own style: "8-12-2026 12:32PM". */
function dtSheet(v: string): string {
  const m = v.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) return '';
  const h = +m[4];
  return `${+m[3]}-${+m[2]}-${m[1]} ${((h + 11) % 12) + 1}:${m[5]}${h >= 12 ? 'PM' : 'AM'}`;
}
const nowInput = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const isUrl = (s?: string) => /^https?:\/\//i.test(s || '');
const tone = (g: string) => (g === 'Yes' ? 'Selected' : /dnp|missed|cancled|busy|not /i.test(g) ? 'OnHold' : g ? 'InProgress' : 'x');

function Link({ href, label, icon = 'arrow' }: { href?: string; label: string; icon?: string }) {
  return isUrl(href) ? <a className="btn ghost sm" href={href} target="_blank" rel="noreferrer"><Icon name={icon} size={13} /> {label}</a> : null;
}

export function PrepPage({ scopeAs, adminView, stamp, onChanged, openKey, setOpenKey }: {
  scopeAs: string; adminView: boolean; stamp: string; onChanged: () => void; openKey: string | null; setOpenKey: (k: string | null) => void;
}) {
  const toast = useToast();
  const [res, setRes] = useState<any>(null);
  const [view, setView] = useState<'todo' | 'done' | 'all'>('todo');
  const [q, setQ] = useState('');
  const [company, setCompany] = useState('');
  const [day, setDay] = useState('');
  const [kind, setKind] = useState<'' | 'yet' | 'tbf'>('');
  const [limit, setLimit] = useState(100);
  const load = useCallback(() => {
    api('GET', `prep${scopeAs ? `?viewAs=${encodeURIComponent(scopeAs)}` : ''}`).then(setRes).catch((e) => toast(e.message, true));
  }, [scopeAs, toast]);
  useEffect(() => { load(); }, [load, stamp]);

  const rows: PrepRow[] = res?.rows ?? [];
  const counts = useMemo(() => ({ todo: rows.filter(isOpen).length, done: rows.filter((r) => r.prepGiven).length, all: rows.length }), [rows]);
  const companies = useMemo(() => Array.from(new Set(rows.map((r) => r.company).filter(Boolean))).sort((a, b) => a.localeCompare(b)), [rows]);
  const dayOf = (ms: number | null) => { if (ms === null) return ''; const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const kinds = useMemo(() => ({ yet: rows.filter((r) => dateKind(r.interviewDate) === 'yet').length, tbf: rows.filter((r) => dateKind(r.interviewDate) === 'tbf').length }), [rows]);
  const filtered = !!(company || day || kind);
  const term = q.trim().toLowerCase();
  const shown = rows
    .filter((r) => (view === 'all' ? true : view === 'done' ? !!r.prepGiven : isOpen(r)))
    .filter((r) => !company || r.company === company)
    .filter((r) => !day || dayOf(r.interviewMs) === day)
    .filter((r) => !kind || dateKind(r.interviewDate) === kind)
    .filter((r) => !term || [r.candidate, r.mobile, r.company, r.round, r.za, r.status, r.prepBy, r.jobId].join(' ').toLowerCase().includes(term))
    .sort((a, b) => (view === 'todo' ? (a.interviewMs ?? 9e15) - (b.interviewMs ?? 9e15) : (b.interviewMs ?? 0) - (a.interviewMs ?? 0)));

  if (!res) return <Empty>Loading…</Empty>;
  const sheet = res.sheet;
  return (
    <>
      {!sheet.configured && (
        <div className="alert warn"><Icon name="sheet" size={18} /><div>
          <b>The PSM sheet is not connected yet.</b> An admin sets it in <b>Settings &amp; imports</b> (the same sheet as the task sheet; the drill-down tab is chosen there).</div></div>
      )}
      {sheet.configured && sheet.lastError && <div className="alert bad"><Icon name="sheet" size={18} /><div><b>The drill-down tab could not be read:</b> {sheet.lastError}</div></div>}
      {sheet.configured && !sheet.canWrite && (
        <div className="alert warn"><Icon name="sheet" size={18} /><div>
          <b>Updates cannot be written to the sheet yet.</b> They are saved and written automatically once an admin connects a Google account that can edit the sheet.</div></div>
      )}
      <div className="toolbar">
        {([['todo', 'To prep'], ['done', 'Prep given'], ['all', 'All']] as const).map(([k, l]) => (
          <button key={k} className={'chip' + (view === k ? ' on' : '')} onClick={() => setView(k)}>{l} <b className="tnum">{counts[k]}</b></button>))}
        <input type="search" placeholder="Search candidate, mobile, company, round…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={company} onChange={(e) => setCompany(e.target.value)} aria-label="Company">
          <option value="">All companies</option>
          {companies.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <label className="small muted" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>Interview date
          <input type="date" value={day} onChange={(e) => { setDay(e.target.value); setKind(''); }} /></label>
        <button className={'chip' + (day === dayOf(Date.now()) ? ' on' : '')} onClick={() => { setDay(dayOf(Date.now())); setKind(''); }}>Today</button>
        <button className={'chip' + (day === dayOf(Date.now() + DAY) ? ' on' : '')} onClick={() => { setDay(dayOf(Date.now() + DAY)); setKind(''); }}>Tomorrow</button>
        <button className={'chip' + (kind === 'yet' ? ' on' : '')} onClick={() => { setKind(kind === 'yet' ? '' : 'yet'); setDay(''); }}>Interview – yet to schedule <b className="tnum">{kinds.yet}</b></button>
        <button className={'chip' + (kind === 'tbf' ? ' on' : '')} onClick={() => { setKind(kind === 'tbf' ? '' : 'tbf'); setDay(''); }}>Interview – to be finalised <b className="tnum">{kinds.tbf}</b></button>
        {filtered && <button className="btn ghost sm" onClick={() => { setCompany(''); setDay(''); setKind(''); }}>Clear filters</button>}
        {sheet.link && <a className="btn ghost sm spacer" href={sheet.link} target="_blank" rel="noreferrer"><Icon name="sheet" size={14} /> Open the sheet</a>}
      </div>
      {!shown.length ? (
        <div className="panel"><Empty icon="inbox">{view === 'todo' ? 'Nothing waiting for prep. When an ISE picks you in “Prep given by”, the interview appears here and you get a notification.' : 'No interviews match.'}</Empty></div>
      ) : (
        <div className="panel table-wrap"><table>
          <thead><tr><th>Candidate</th><th>Company</th><th>Interview</th><th>Round</th>{adminView && <th>PSM</th>}<th>Prep</th><th></th></tr></thead>
          <tbody>{shown.slice(0, limit).map((r) => (
            <tr key={r.key} className="click" onClick={() => setOpenKey(r.key)}>
              <td><Person name={r.candidate} sub={r.mobile} /></td>
              <td><b>{r.company || '—'}</b><div className="small muted">{r.product}</div></td>
              <td className="small">{r.interviewDate || '—'}<div className="muted">{r.interviewTime}</div></td>
              <td className="small"><b>{r.round || '—'}</b><div className="muted cell-clip" title={r.za}>{r.za}</div></td>
              {adminView && <td className="small">{r.prepBy || '—'}</td>}
              <td>{r.prepGiven ? <Pill label={r.prepGiven} kind={tone(r.prepGiven)} /> : <Pill label="To prep" kind="OnHold" />}
                {r.write.status === 'PENDING' && <div className="small warn-text">waiting to write</div>}
                {r.write.status === 'FAILED' && <div className="small" style={{ color: 'var(--bad-ink)' }}>not written</div>}</td>
              <td style={{ textAlign: 'right' }}>
                <div style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                  {([['Drilldown', r.values.ddLink], ['RSA', r.values.links]] as const).map(([label, href]) => {
                    const url = /https?:\/\/[^\s,]+/i.exec(href ?? '')?.[0];
                    return url ? <a key={label} className="btn ghost sm" href={url} target="_blank" rel="noreferrer" title={`Open the ${label} link`} onClick={(e) => e.stopPropagation()}>{label} ↗</a> : null;
                  })}
                  <button className="btn ghost sm" onClick={(e) => { e.stopPropagation(); setOpenKey(r.key); }}>Open</button>
                </div></td>
            </tr>))}</tbody>
        </table>
          {shown.length > limit && <div style={{ padding: 12, textAlign: 'center' }}><button className="btn ghost sm" onClick={() => setLimit(limit + 200)}>Show more ({shown.length - limit} left)</button></div>}
        </div>
      )}
      {openKey && <PrepModal rowKey={openKey} onClose={() => setOpenKey(null)} onSaved={() => { load(); onChanged(); }} />}
    </>
  );
}

const nowIso = () => {
  const d = new Date(Date.now() + 330 * 60_000); // IST wall clock (toISOString then reads as IST)
  return { date: d.toISOString().slice(0, 10), time: d.toISOString().slice(11, 16) };
};

type Form = Record<string, string>;
const MORE: { id: 'drilldown' | 'rsa'; label: string; icon: string; fields: [string, string, ('area' | 'url' | 'dt' | 'select')?, string[]?][] }[] = [
  { id: 'drilldown', label: 'Drilldown call', icon: 'pencil', fields: [['ddLink', 'Drilldown link', 'url'], ['ddDoneAt', 'Completion date & time', 'dt'], ['ddBy', 'Drilldown by', 'select', DRILL_BY], ['ddCallRemarks', 'Call remarks', 'select', CALL_REMARKS], ['ddRemarks', 'Remarks', 'area']] },
  { id: 'rsa', label: 'RSA call', icon: 'clock', fields: [['rsaBy', 'RSA call by', 'select', RSA_BY], ['rsaCallRemarks', 'Call remarks on RSA', 'select', CALL_REMARKS], ['rsaRemarks', 'RSA remarks', 'area'], ['links', 'Links', 'url']] },
];

function PrepModal({ rowKey, onClose, onSaved }: { rowKey: string; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [res, setRes] = useState<any>(null);
  const [form, setForm] = useState<Form>({});
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const fill = (r: any) => {
    setRes(r);
    const v = r.row.values;
    setForm({ ...v, prepDate: r.row.form.prepDate, prepTime: r.row.form.prepTime });
    setOpen((o) => ({ drilldown: o.drilldown ?? !!(v.ddLink || v.ddBy || v.ddCallRemarks || v.ddRemarks), rsa: o.rsa ?? !!(v.rsaBy || v.rsaCallRemarks || v.rsaRemarks || v.links) }));
  };
  useEffect(() => {
    api('GET', 'prep/' + encodeURIComponent(rowKey)).then(fill).catch((e) => { toast(e.message, true); onClose(); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rowKey]);
  if (!res) return <Modal onClose={onClose}><Empty>Loading…</Empty></Modal>;
  const p: PrepRow = res.row;
  const opts = res.options as { prepGiven: string[]; psmNames: string[] };
  const set = (k: string) => (e: any) => setForm({ ...form, [k]: e.target.value });

  const baseline = (k: string) => (k === 'prepDate' ? p.form.prepDate : k === 'prepTime' ? p.form.prepTime : p.values[k] ?? '');
  const changedKeys = Object.keys(form).filter((k) => (form[k] ?? '') !== baseline(k) && (k in p.values));
  const canSend = changedKeys.length > 0 && !busy;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!changedKeys.length) return;
    setBusy(true);
    try {
      const body: Form = {}; changedKeys.forEach((k) => { body[k] = form[k] ?? ''; });
      const r = await api('POST', `prep/${encodeURIComponent(rowKey)}/submit`, body);
      fill(r); onSaved();
      const w = r.row.write;
      toast(w.status === 'WRITTEN' ? `Updated in the sheet (row ${r.row.row})` : w.status === 'PENDING' ? 'Saved — it will be written to the sheet as soon as access allows' : `Saved, but not written: ${w.error}`, w.status === 'FAILED');
      if (w.status !== 'FAILED') { onClose(); return; }
    } catch (err: any) { toast(err.message, true); }
    setBusy(false);
  }
  async function retry() {
    setBusy(true);
    try { const r = await api('POST', `prep/${encodeURIComponent(rowKey)}/retry`); fill(r); onSaved(); toast(r.row.write.status === 'WRITTEN' ? 'Written to the sheet' : r.row.write.error, r.row.write.status !== 'WRITTEN'); }
    catch (err: any) { toast(err.message, true); }
    setBusy(false);
  }
  function fillNow() {
    const n = nowIso();
    setForm((f) => ({ ...f, prepGiven: f.prepGiven || 'Yes', prepDate: n.date, prepTime: n.time, prepBy: f.prepBy || p.prepBy }));
  }
  const w = p.write;
  const group = (g: (typeof MORE)[number]) => (
    <div className="prep-more" key={g.id}>
      {g.fields.map(([k, label, kind, list]) => {
        const val = form[k] ?? '';
        return (
          <label key={k} className="field" style={kind === 'area' ? { gridColumn: '1 / -1' } : undefined}>{label}
            {kind === 'area' ? <textarea rows={2} value={val} onChange={set(k)} />
              : kind === 'select' ? (
                <select value={val} onChange={set(k)}>
                  <option value="">—</option>
                  {val && !list!.includes(val) && <option value={val}>{val}</option>}
                  {list!.map((o) => <option key={o} value={o}>{o}</option>)}
                </select>)
              : kind === 'dt' ? (
                <span className="row-inline">
                  <input type="datetime-local" value={dtInput(val)} onChange={(e) => setForm((f) => ({ ...f, [k]: dtSheet(e.target.value) }))} />
                  <button type="button" className="chip" onClick={() => setForm((f) => ({ ...f, [k]: dtSheet(nowInput()) }))}>Now</button>
                  {val && !dtInput(val) && <span className="small muted" title="Written in the sheet as typed; pick a date and time to replace it">sheet: {val}</span>}
                </span>)
              : kind === 'url' ? (
                <span className="row-inline">
                  <input type="text" value={val} onChange={set(k)} placeholder="https://…" />
                  {isUrl(val.trim()) && <a className="btn ghost" href={val.trim()} target="_blank" rel="noreferrer"><Icon name="arrow" size={14} /> Open</a>}
                </span>)
              : <input type="text" value={val} onChange={set(k)} />}</label>);
      })}
    </div>
  );
  return (
    <Modal wide onClose={onClose}>
      <div className="task-head">
        <div>
          <h2 style={{ margin: 0 }}>{p.candidate || 'Candidate'}</h2>
          <div className="muted small">{[p.mobile, p.company, p.round].filter(Boolean).join(' · ')}</div>
        </div>
        {p.prepGiven ? <Pill label={'Prep: ' + p.prepGiven} kind={tone(p.prepGiven)} /> : <Pill label="To prep" kind="OnHold" />}
      </div>

      <div className="task-facts" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))' }}>
        <div><span>Interview date</span><b>{p.interviewDate || '—'}</b></div>
        <div><span>Timings</span><b>{p.interviewTime || '—'}</b></div>
        <div><span>Round category</span><b>{p.round || '—'}</b></div>
        <div><span>Candidate’s status</span><b>{p.status || '—'}</b></div>
        <div style={{ gridColumn: 'span 2' }}><span>Rounds (za)</span><b>{p.za || '—'}</b></div>
        <div><span>Interview mode</span><b>{p.mode || '—'}</b></div>
        <div><span>PC</span><b>{p.pc || '—'}</b></div>
      </div>
      <div className="task-links" style={{ margin: '10px 0 4px' }}>
        <Link href={p.resume} label="Resume" /><Link href={p.hubspot} label="HubSpot" /><Link href={p.meeting} label="Meeting link" />
        <Link href={p.recording} label="Recording" /><Link href={p.transcript} label="Transcript" />
      </div>

      <div className="prep-cols">
      <PrepDocBuilder rowKey={rowKey} round={p.round} onLink={(url) => setForm((f) => ({ ...f, prepDoc: url }))} />

      <form className="task-form" onSubmit={submit}>
        <div className="prep-head"><b>Prep</b>
          <button type="button" className="btn ghost sm" onClick={fillNow} title="Prep given: Yes, today, now">Fill “Yes · today · now”</button></div>
        <div className="prep-grid">
          <label className="field">Prep given
            <select value={form.prepGiven ?? ''} onChange={set('prepGiven')}><option value="">—</option>{opts.prepGiven.map((o) => <option key={o}>{o}</option>)}</select></label>
          <label className="field">Prep given by
            <input type="text" list="prep-names" value={form.prepBy ?? ''} onChange={set('prepBy')} placeholder="RAKESH" />
            <datalist id="prep-names">{opts.psmNames.map((n) => <option key={n} value={n} />)}</datalist></label>
          <label className="field">Prep date<input type="date" value={form.prepDate ?? ''} onChange={set('prepDate')} /></label>
          <label className="field">Prep time<input type="time" value={form.prepTime ?? ''} onChange={set('prepTime')} /></label>
          <label className="field" style={{ gridColumn: '1 / -1' }}>Prep document
            <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input type="text" style={{ flex: 1 }} value={form.prepDoc ?? ''} onChange={set('prepDoc')} placeholder="https://docs.google.com/document/…" />
              {isUrl((form.prepDoc ?? '').trim()) && <a className="btn ghost" href={(form.prepDoc ?? '').trim()} target="_blank" rel="noreferrer"><Icon name="arrow" size={14} /> Open</a>}
            </span></label>
          <label className="field" style={{ gridColumn: '1 / -1' }}>Remarks
            <textarea rows={2} value={form.prepRemarks ?? ''} onChange={set('prepRemarks')} placeholder="What was covered, how the candidate responded…" /></label>
        </div>

        <div className="prep-more-bar" role="group" aria-label="More details">
          <span className="small muted">More:</span>
          {MORE.map((g) => (
            <button key={g.id} type="button" className={'chip' + (open[g.id] ? ' on' : '')} aria-expanded={!!open[g.id]} onClick={() => setOpen({ ...open, [g.id]: !open[g.id] })}>
              <Icon name={g.icon} size={13} /> {g.label}</button>))}
        </div>
        {MORE.filter((g) => open[g.id]).map((g) => <div key={g.id}><h4 className="prep-sub">{g.label}</h4>{group(g)}</div>)}

        <div className="prep-actions">
          <div className="task-actions">
            <button className="btn" disabled={!canSend}><Icon name="sheet" size={15} /> {busy ? 'Updating…' : 'Update the sheet'}</button>
            {w.status === 'FAILED' || w.status === 'PENDING' ? <button type="button" className="btn ghost" disabled={busy} onClick={retry}>Try the pending update again</button> : null}
            <button type="button" className="btn ghost" onClick={onClose}>Close</button>
          </div>
          <div className="small muted">
            {changedKeys.length ? `${changedKeys.length} field(s) will be written to row ${p.row}. Nothing else in the sheet changes.` : 'Change a field to enable the update.'}
          </div>
        </div>
        {w.status && (
          <div className={'write-status ' + w.status}>
            <Icon name={w.status === 'WRITTEN' ? 'check' : 'clock'} size={15} />
            <span>{w.status === 'WRITTEN' ? <>In the sheet since {fmtDateTime(w.at)}{p.submission ? ` · updated by ${p.submission.by}` : ''}</>
              : w.status === 'PENDING' ? <>Saved. Waiting to be written: {w.error || 'it will be written on the next check.'}</> : <>Not written: {w.error}</>}</span>
          </div>)}
      </form>
      </div>
    </Modal>
  );
}
