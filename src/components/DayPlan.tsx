'use client';
/** Phase 5 — Day plan: log today's work (type, company, count, note, start/end); the portal keeps your row of the day-plan sheet up to date. */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '@/lib/client';
import { Icon } from './icons';
import { Empty, Pill, useToast } from './ui';

interface Entry { id: string; kind: string; company: string; count: number | null; note: string; start: string; end: string; minutes: number; line: string }
const dur = (min: number) => { const h = Math.floor(min / 60), m = min % 60; return h && m ? `${h}h ${m}m` : h ? `${h}h` : `${m}m`; };
const toMin = (t: string) => { const m = /^(\d{1,2}):(\d{2})$/.exec(t); return m ? +m[1] * 60 + +m[2] : null; };
const nowHM = () => { const d = new Date(); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const longDay = (iso: string) => new Date(iso + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const COUNT_KINDS = ['Mock interview', 'Prep call', 'Screening calls', 'Drilldown call', 'RSA', 'Resume / profile review'];
const EMPTY = { kind: 'Mock interview', company: '', count: '', note: '', start: '', end: '' };

/** adminView = the admin workspace (team overview); otherwise (a PSM, or an admin in "My PSM work") it is always the person's own day. */
export function DayPlanPage({ scopeAs, adminView, myEmail, stamp }: { scopeAs: string; adminView: boolean; myEmail: string; stamp: string }) {
  const toast = useToast();
  const [res, setRes] = useState<any>(null);
  const [form, setForm] = useState({ ...EMPTY });
  const [editId, setEditId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState({ status: 'Done', remarks: '' });

  const apply = useCallback((r: any) => { setRes(r); if (r?.done) setDone({ status: r.done.status || 'Done', remarks: r.done.remarks || '' }); }, []);
  const load = useCallback(() => {
    const who = adminView ? scopeAs : myEmail;
    api('GET', `dayplan${who ? `?viewAs=${encodeURIComponent(who)}` : ''}`).then(apply).catch((e) => toast(e.message, true));
  }, [scopeAs, adminView, myEmail, toast, apply]);
  useEffect(() => { load(); }, [load, stamp]);

  const entries: Entry[] = res?.entries ?? [];
  const startMin = toMin(form.start), endMin = toMin(form.end);
  const minutes = startMin !== null && endMin !== null ? endMin - startMin : null;
  const lastEnd = useMemo(() => (entries.length ? entries.reduce((m, e) => (e.end > m ? e.end : m), '00:00') : ''), [entries]);
  const set = (k: keyof typeof EMPTY) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  async function send(path: string, body?: unknown, okText = 'Saved.') {
    setBusy(true);
    try {
      const r = await api('POST', path, body);
      apply(r);
      const w = r.writeResult;
      if (w?.status === 'WRITTEN') toast(okText + ' Sheet updated.');
      else if (w?.status === 'PENDING') toast(okText + ' It will be written to the sheet as soon as access is ready.');
      else if (w?.status === 'FAILED') toast('Saved, but the sheet could not be updated: ' + w.error, true);
      return true;
    } catch (e: any) { toast(e.message, true); return false; }
    finally { setBusy(false); }
  }
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (minutes === null || minutes <= 0) return toast('The end time must be after the start time.', true);
    const body = { ...form, count: form.count === '' ? null : Number(form.count) };
    const ok = editId ? await send(`dayplan/entries/${encodeURIComponent(editId)}/update`, body, 'Entry updated.') : await send('dayplan/entries', body, 'Entry added.');
    if (ok) { setEditId(null); setForm({ ...EMPTY, kind: form.kind, start: form.end }); }
  }
  const edit = (x: Entry) => { setEditId(x.id); setForm({ kind: x.kind, company: x.company, count: x.count ? String(x.count) : '', note: x.note, start: x.start, end: x.end }); window.scrollTo({ top: 0, behavior: 'smooth' }); };
  const remove = async (x: Entry) => { if (window.confirm(`Delete “${x.line}”?`)) await send(`dayplan/entries/${encodeURIComponent(x.id)}/delete`, undefined, 'Entry deleted.'); };

  if (!res || (res.team && !adminView)) return <Empty>Loading…</Empty>;
  const sheet = res.sheet;
  const banner = (
    <>
      {!sheet.configured && <div className="alert warn"><Icon name="sheet" size={18} /><div><b>The day-plan sheet is not connected yet.</b> An admin sets it in <b>Settings &amp; imports</b>. Your entries are saved and written once it is.</div></div>}
      {sheet.configured && !sheet.canWrite && <div className="alert warn"><Icon name="sheet" size={18} /><div><b>The sheet cannot be updated yet.</b> Entries are saved and written automatically once an admin connects a Google account that can edit the day-plan sheet.</div></div>}
    </>
  );

  // ---- admin overview: everyone's day
  if (res.team && adminView) {
    return (
      <>
        {banner}
        <div className="panel pad">
          <h2 style={{ marginTop: 0 }}>{longDay(res.day)}</h2>
          <p className="small muted" style={{ marginTop: 0 }}>Pick a PSM in the top bar to see their entries.</p>
          <div className="table-wrap"><table>
            <thead><tr><th>PSM</th><th>Entries</th><th>Time logged</th><th>Day status</th><th>Sheet</th></tr></thead>
            <tbody>{res.team.map((t: any) => (
              <tr key={t.email}><td><b>{t.name}</b></td><td className="num">{t.entries}</td><td className="num">{t.minutes ? dur(t.minutes) : '—'}</td>
                <td>{t.status ? <Pill label={t.status} kind={t.status === 'Done' ? 'Selected' : 'OnHold'} /> : <span className="muted">—</span>}</td>
                <td className="small">{t.write === 'WRITTEN' ? 'written' : t.write === 'PENDING' ? 'waiting' : t.write === 'FAILED' ? 'not written' : '—'}</td></tr>))}</tbody>
          </table></div>
        </div>
      </>
    );
  }

  const w = res.write;
  return (
    <>
      {banner}
      <div className="panel pad day-head">
        <div>
          <div className="small muted">Today</div>
          <h2 style={{ margin: '2px 0 0' }}>{longDay(res.day)}</h2>
        </div>
        <div className="day-total"><span className="small muted">Time logged</span><b className="tnum">{res.totalMinutes ? dur(res.totalMinutes) : '0m'}</b></div>
        {sheet.link && <a className="btn ghost sm" href={sheet.link} target="_blank" rel="noreferrer"><Icon name="sheet" size={14} /> Open the sheet</a>}
      </div>

      {sheet.configured && w.status === 'FAILED' && <div className="alert bad"><Icon name="sheet" size={18} /><div><b>The sheet could not be updated:</b> {w.error} <button className="btn ghost sm" disabled={busy} onClick={() => send('dayplan/retry', undefined, 'Retried.')}>Try again</button></div></div>}
      {sheet.configured && w.status === 'PENDING' && sheet.canWrite && <div className="alert warn"><Icon name="sheet" size={18} /><div>Waiting to write to the sheet. <button className="btn ghost sm" disabled={busy} onClick={() => send('dayplan/retry', undefined, 'Retried.')}>Try now</button></div></div>}

      {res.canEdit && (
        <form className="panel pad" onSubmit={submit} style={{ marginTop: 16 }}>
          <h3 style={{ marginTop: 0 }}>{editId ? 'Change this entry' : 'Add what you worked on'}</h3>
          <div className="form-grid">
            <label className="field">What
              <select value={form.kind} onChange={set('kind')}>{res.options.kinds.map((k: string) => <option key={k}>{k}</option>)}</select></label>
            <label className="field">Company (optional)
              <input type="text" list="day-companies" value={form.company} onChange={set('company')} placeholder="Type or choose" />
              <datalist id="day-companies">{res.options.companies.map((c: string) => <option key={c} value={c} />)}</datalist></label>
            <label className="field">{COUNT_KINDS.includes(form.kind) ? (form.kind === 'Screening calls' ? 'How many calls' : 'How many candidates') : 'Number (optional)'}
              <input type="number" min={0} max={999} value={form.count} onChange={set('count')} placeholder="optional" /></label>
            <label className="field">Started
              <span className="row-inline"><input type="time" value={form.start} onChange={set('start')} required />
                <button type="button" className="chip" onClick={() => setForm((f) => ({ ...f, start: lastEnd || nowHM() }))}>{lastEnd ? 'After last' : 'Now'}</button></span></label>
            <label className="field">Finished
              <span className="row-inline"><input type="time" value={form.end} onChange={set('end')} required />
                <button type="button" className="chip" onClick={() => setForm((f) => ({ ...f, end: nowHM() }))}>Now</button></span></label>
            <div className="field dur-box"><span>Time taken</span>
              <b className={'tnum' + (minutes !== null && minutes <= 0 ? ' bad' : '')}>{minutes === null ? '—' : minutes > 0 ? dur(minutes) : 'check the times'}</b>
              <span className="small muted">this is what goes into the sheet</span></div>
            <label className="field" style={{ gridColumn: '1 / -1' }}>Note (optional)
              <input type="text" maxLength={300} value={form.note} onChange={set('note')} placeholder="e.g. DevOps TR1, github + deploy links" /></label>
          </div>
          <div className="toolbar" style={{ marginTop: 12, marginBottom: 0 }}>
            <button className="btn" disabled={busy}>{busy ? 'Saving…' : editId ? 'Save changes' : 'Add to my day'}</button>
            {editId && <button type="button" className="btn ghost" onClick={() => { setEditId(null); setForm({ ...EMPTY }); }}>Cancel</button>}
            <span className="small muted">Your row for today is created in the sheet if it isn’t there; later entries go into the same row.</span>
          </div>
        </form>
      )}

      <div className="panel" style={{ marginTop: 16 }}>
        {!entries.length ? <Empty icon="inbox">No entries for today yet. Add the first one above — you can add more any time during the day.</Empty> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Time</th><th>Taken</th><th>Entry</th>{res.canEdit && <th></th>}</tr></thead>
            <tbody>{entries.map((x) => (
              <tr key={x.id}>
                <td className="small tnum">{x.start} – {x.end}</td>
                <td><b className="tnum">{dur(x.minutes)}</b></td>
                <td>{x.line}</td>
                {res.canEdit && <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                  <button className="btn ghost sm" onClick={() => edit(x)}>Edit</button>{' '}
                  <button className="btn ghost sm" onClick={() => remove(x)}>Delete</button></td>}
              </tr>))}</tbody>
          </table></div>
        )}
      </div>

      {res.canEdit && (
        <div className="panel pad" style={{ marginTop: 16 }}>
          <h3 style={{ marginTop: 0 }}>End of day</h3>
          <div className="form-grid">
            <label className="field">Completion status
              <select value={done.status} onChange={(e) => setDone({ ...done, status: e.target.value })}>{res.options.statuses.map((s: string) => <option key={s}>{s}</option>)}</select></label>
            <label className="field" style={{ gridColumn: 'span 2' }}>Completion remarks (optional)
              <input type="text" maxLength={500} value={done.remarks} onChange={(e) => setDone({ ...done, remarks: e.target.value })} placeholder="Anything left over, blockers…" /></label>
          </div>
          <div className="toolbar" style={{ marginTop: 12, marginBottom: 0 }}>
            <button className="btn" disabled={busy} onClick={() => send('dayplan/done', done, 'Day marked.')}><Icon name="check" size={14} /> {res.done.status ? 'Update status' : 'Mark day done'}</button>
            {res.done.status && <Pill label={res.done.status} kind={res.done.status === 'Done' ? 'Selected' : 'OnHold'} />}
          </div>
        </div>
      )}

      {res.recent?.length > 0 && (
        <div className="panel pad" style={{ marginTop: 16 }}>
          <h3 style={{ marginTop: 0 }}>Earlier days</h3>
          <div className="day-recent">{res.recent.map((r: any) => <div key={r.day} className="chip"><b>{longDay(r.day).replace(/^\w+, /, '')}</b> · {r.entries} entr{r.entries === 1 ? 'y' : 'ies'} · {dur(r.minutes)}</div>)}</div>
        </div>
      )}
    </>
  );
}
