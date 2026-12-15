'use client';
/** "My companies": the companies of my ISE that are still in the pipeline; click one for the full picture (rounds, batches, Edge / Academy, hires). */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ago, api } from '@/lib/client';
import { Icon } from './icons';
import { Empty, Modal, Pill, colorFor, initials, useToast } from './ui';

interface Row { key: string; company: string; role: string; jobId: string; ctc: string; openings: string; month: string; week: string; stage: string; finalStatus: string; ise: string; crm: string; links: Record<string, string> }

const ctcText = (s: string) => (!s || s === '-' ? '—' : /^[\d.\s\-–to]+$/i.test(s) ? `${s.trim()} LPA` : s);
const LINKS: [string, string, string][] = [['hubspot', 'HubSpot', 'building'], ['jd', 'Job description', 'book'], ['internal', 'Internal sheet', 'sheet'], ['company', 'Company sheet', 'sheet']];
const FILTERS: [string, string, (r: Row) => boolean][] = [
  ['pipe', 'In pipeline', (r) => /^(yet to start|interview in progress)$/i.test(r.stage.trim())],
  ['done', 'Interview done', (r) => /interview done/i.test(r.stage)],
  ['hold', 'On hold', (r) => /hold/i.test(r.stage)],
  ['closed', 'Closed', (r) => /closed/i.test(r.stage)],
  ['all', 'All', () => true],
];
const ROUND_RE: Record<string, RegExp> = { tr1: /^tr ?(round)? ?1\b/, tr2: /^tr ?(round)? ?2\b/, hr: /^hr\b/ };
/** One round of the saved numbers: "4 sel · 1 rej · 3 waiting" (— when the company sheet has no such round). */
function RoundCell({ st, round }: { st: any; round: string }) {
  const r = st?.rounds?.find((x: any) => ROUND_RE[round].test(String(x.name).trim().toLowerCase()));
  if (!r || r.selected + r.rejected + r.noShow + r.pending === 0) return <>—</>;
  return <span className="small">{[`${r.selected} sel`, `${r.rejected} rej`, r.pending ? `${r.pending} wait` : ''].filter(Boolean).join(' · ')}</span>;
}
const stageKind = (s: string) => (/progress/i.test(s) ? 'InProgress' : /yet/i.test(s) ? 'NotStarted' : /hold/i.test(s) ? 'OnHold' : 'x');

export function MyCompaniesPage({ scopeAs, stamp }: { scopeAs: string; stamp: string }) {
  const toast = useToast();
  const [mine, setMine] = useState<{ pcNames: string[]; mine: string[]; ises: { name: string; companies: number }[] } | null>(null);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [ise, setIse] = useState('');
  const [filter, setFilter] = useState('pipe');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [stats, setStats] = useState<Record<string, any>>({});

  useEffect(() => { api('GET', `mycompanies${scopeAs ? `?viewAs=${encodeURIComponent(scopeAs)}` : ''}`).then((m) => { setMine(m); setIse((x) => x || m.mine[0] || m.ises[0]?.name || ''); }).catch((e) => toast(e.message, true)); }, [scopeAs, toast]);
  // the saved numbers (kept up to date by the server whenever a sheet changes): no sheet is read here
  useEffect(() => { api('GET', 'mycompanies/stats').then((d) => setStats(d.stats ?? {})).catch(() => null); }, [stamp]);
  useEffect(() => { api('GET', 'crp').then((d) => setRows(d.companies)).catch((e) => toast(e.message, true)); }, [stamp, toast]);

  const ofIse = useMemo(() => (rows ?? []).filter((r) => !ise || r.ise.toLowerCase().includes(ise.split(',')[0].trim().toLowerCase())), [rows, ise]);
  const view = useMemo(() => {
    const f = FILTERS.find((x) => x[0] === filter)![2], t = q.trim().toLowerCase();
    return ofIse.filter((r) => f(r) && (!t || `${r.company} ${r.role} ${r.jobId}`.toLowerCase().includes(t)));
  }, [ofIse, filter, q]);
  if (!mine || !rows) return <Empty>Loading…</Empty>;
  const isMine = mine.mine.includes(ise);

  return (
    <div>
      <div className="toolbar">
        <select value={ise} onChange={(e) => setIse(e.target.value)} aria-label="ISE">
          {mine.mine.length > 0 && <optgroup label="My ISE">{mine.mine.map((n) => <option key={n} value={n}>{n}</option>)}</optgroup>}
          <optgroup label="Other ISEs">{mine.ises.filter((i) => !mine.mine.includes(i.name)).map((i) => <option key={i.name} value={i.name}>{i.name} ({i.companies})</option>)}</optgroup>
        </select>
        <input type="search" placeholder="Search company or role…" value={q} onChange={(e) => setQ(e.target.value)} />
        <span className="spacer" />
        <span className="small muted">{view.length} of {ofIse.length} companies</span>
      </div>
      <div className="toolbar">
        {FILTERS.map(([k, label, fn]) => <button key={k} className={'chip' + (filter === k ? ' on' : '')} onClick={() => setFilter(k)}>{label} <b className="tnum">{ofIse.filter(fn).length}</b></button>)}
      </div>
      {!mine.mine.length && <div className="alert info" style={{ marginBottom: 12 }}><Icon name="clock" size={16} /><div>No ISE is linked to this account yet, so the first ISE is shown. An admin can link one under Users &amp; access.</div></div>}
      {!isMine && mine.mine.length > 0 && <div className="small muted" style={{ marginBottom: 8 }}>You are looking at another ISE’s companies.</div>}
      {!view.length ? <section className="panel"><Empty icon="building">No companies here.</Empty></section> : (
        <section className="panel">
          <div className="table-wrap">
            <table>
              <thead><tr><th>Company</th><th>Role</th><th>Stage</th><th>Applied</th><th>On company sheet</th><th>TR1</th><th>TR2</th><th>HR</th><th>CTC</th><th>Openings</th><th>Month</th></tr></thead>
              <tbody>
                {view.map((r) => (
                  <tr key={r.key} className="click" onClick={() => setOpen(r.key)}>
                    <td><span style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
                      <span className="co-logo" style={{ background: colorFor(r.company), width: 30, height: 30, fontSize: 12 }}>{initials(r.company)}</span>
                      <b style={{ fontWeight: 600 }}>{r.company || '—'}</b></span></td>
                    <td>{r.role || '—'}</td>
                    <td><Pill label={r.stage} kind={stageKind(r.stage)} /></td>
                    <td>{stats[r.key]?.applicants ? <><b className="tnum">{stats[r.key].applicants.total}</b><div className="small muted">{[`Edge ${stats[r.key].applicants.edge}`, `Academy ${stats[r.key].applicants.academy}`, stats[r.key].applicants.launchpad ? `Launchpad ${stats[r.key].applicants.launchpad}` : '', stats[r.key].applicants.external ? `External ${stats[r.key].applicants.external}` : ''].filter(Boolean).join(' · ')}</div></> : '—'}</td>
                    <td>{stats[r.key] ? <><b className="tnum">{stats[r.key].candidates}</b><div className="small muted">{[`Edge ${stats[r.key].inProcess.edge}`, `Academy ${stats[r.key].inProcess.academy}`, stats[r.key].inProcess.launchpad ? `Launchpad ${stats[r.key].inProcess.launchpad}` : '', stats[r.key].inProcess.external ? `External ${stats[r.key].inProcess.external}` : ''].filter(Boolean).join(' · ')}</div></> : '—'}</td>
                    <td><RoundCell st={stats[r.key]} round="tr1" /></td>
                    <td><RoundCell st={stats[r.key]} round="tr2" /></td>
                    <td><RoundCell st={stats[r.key]} round="hr" /></td>
                    <td className="tnum">{ctcText(r.ctc)}</td>
                    <td className="tnum">{r.openings || '—'}</td>
                    <td className="small">{[r.month, r.week].filter(Boolean).join(' · ') || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {open && <CompanyPopup k={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const GROUP = (g: string) => (g === 'edge' ? 'Edge' : g === 'academy' ? 'Academy' : g === 'launchpad' ? 'Launchpad' : g === 'external' ? 'External' : 'Not in internal sheet');

export function CompanyPopup({ k, onClose }: { k: string; onClose: () => void }) {
  const toast = useToast();
  const [d, setD] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [list, setList] = useState<'' | 'rejected' | 'hired'>('');
  const [batch, setBatch] = useState('');
  // the page refreshes every few seconds and hands us new function objects: keep them in refs so the load runs once per company
  const closeRef = useRef(onClose), toastRef = useRef(toast);
  closeRef.current = onClose; toastRef.current = toast;
  const load = useCallback((fresh: boolean) => {
    setBusy(true);
    api('GET', `crp/${encodeURIComponent(k)}/pipeline${fresh ? '?fresh=1' : ''}`).then(setD).catch((e) => { toastRef.current(e.message, true); if (!d0.current) closeRef.current(); }).finally(() => setBusy(false));
  }, [k]);
  const d0 = useRef<any>(null);
  d0.current = d;
  useEffect(() => {
    // 1. show what was saved last at once  2. update quietly if it is old; the screen never goes blank or jumps while it is read
    let alive = true;
    setD(null); setBatch('');
    api('GET', `crp/${encodeURIComponent(k)}/pipeline?saved=1`).then((r) => {
      if (!alive) return;
      setD(r);
      if (r.stale || !r.sheet) { setBusy(true); api('GET', `crp/${encodeURIComponent(k)}/pipeline`).then((n) => { if (alive && n.sheet) setD(n); else if (alive && !r.sheet) setD(n); }).catch(() => null).finally(() => alive && setBusy(false)); }
    }).catch((e) => { toastRef.current(e.message, true); closeRef.current(); });
    return () => { alive = false; };
  }, [k]);

  const i = d?.info, all = d?.sheet;
  const b = all?.batches?.find((x: any) => x.name === batch && x.rounds);
  const s = all && b ? { ...all, ...b, applicants: null } : all; // one batch: its own numbers
  const tr = (n: number) => s?.rounds.find((r: any) => new RegExp(`^tr ?(round)? ?${n}\\b`, 'i').test(r.name.trim()));
  const rejectedTotal = s ? s.rejected.length : 0;
  return (
    <Modal onClose={onClose}>
      {!d ? <div style={{ padding: 24 }}><Empty>Reading the company sheet…</Empty></div> : (
        <div className="crp-detail">
          <div className="crp-head">
            <span className="co-logo" style={{ background: colorFor(i.company), width: 44, height: 44 }}>{initials(i.company)}</span>
            <div style={{ minWidth: 0 }}><h3 style={{ margin: 0 }}>{i.company}</h3><div className="muted">{i.role}{i.jobId ? ` · ${i.jobId}` : ''}</div></div>
            <span className="spacer" />
            <Pill label={i.stage} kind={stageKind(i.stage)} />
          </div>
          <div className="crp-links">
            {LINKS.map(([key, label, icon]) => i.links[key]
              ? <a key={key} className="btn" href={i.links[key]} target="_blank" rel="noreferrer"><Icon name={icon} size={15} /> {label}</a>
              : <span key={key} className="btn disabled" aria-disabled="true"><Icon name={icon} size={15} /> {label}</span>)}
          </div>

          <section className="crp-sec"><h4>The job</h4>
            <div className="crp-grid">
              {([['CTC', ctcText(i.ctc)], ['Openings', i.openings], ['CRP month', [i.month, i.week].filter(Boolean).join(' · ')], ['Batch', i.batch], ['Pass-out year', i.passOut], ['Job type', i.jobType],
                ['ISE / CRM', [i.ise, i.crm].filter(Boolean).join(' / ')], ['Final status', i.finalStatus], ['Tech stack', i.tech]] as [string, string][]).filter(([, v]) => v).map(([h, v]) =>
                <div key={h} className={'crp-item' + (v.length > 70 ? ' wide' : '')}><span>{h}</span><b>{v}</b></div>)}
            </div>
          </section>

          {d.error && <div className="alert info" style={{ margin: '14px 0 0' }}><Icon name="clock" size={16} /><div>{d.error}</div></div>}
          {s && (<>
            <section className="crp-sec"><h4>Batches</h4>
              <div className="crp-roles">
                <button className={'chip' + (!batch ? ' on' : '')} onClick={() => setBatch('')}>All batches · {all.candidates}</button>
                {all.batches.map((x: any) => <button key={x.name} className={'chip' + (batch === x.name ? ' on' : '')} onClick={() => setBatch(x.name)}>{x.name} · {x.candidates}</button>)}
              </div>
            </section>

            <section className="crp-sec"><h4>Where everyone stands <span className="muted" style={{ textTransform: 'none', letterSpacing: 0 }}>· {s.candidates} candidates {b ? `in ${b.name}` : 'on the company sheet'}</span></h4>
              <div className="crp-grid">
                <div className="crp-item"><span>TR1 selects</span><b>{tr(1)?.selected ?? '—'}</b></div>
                <div className="crp-item"><span>TR2 selects</span><b>{tr(2)?.selected ?? '—'}</b></div>
                <div className="crp-item"><span>Rejected (any round)</span><b>{rejectedTotal}</b></div>
                <div className="crp-item"><span>Hired</span><b>{s.hired.length}</b></div>
                <div className="crp-item"><span>Openings</span><b>{i.openings || '—'}</b></div>
              </div>
              <div className="table-wrap" style={{ marginTop: 10 }}>
                <table><thead><tr><th>Round</th><th>Selected</th><th>Rejected</th><th>No show</th><th>Waiting / other</th></tr></thead>
                  <tbody>{s.rounds.filter((r: any) => r.selected + r.rejected + r.noShow + r.pending > 0).map((r: any) => (
                    <tr key={r.name}><td><b style={{ fontWeight: 600 }}>{r.name}</b></td><td className="tnum">{r.selected}</td><td className="tnum">{r.rejected}</td><td className="tnum">{r.noShow || '—'}</td><td className="tnum">{r.pending || '—'}</td></tr>
                  ))}</tbody></table>
              </div>
            </section>

            <section className="crp-sec"><h4>Edge &amp; Academy</h4>
              <div className="crp-grid">
                <div className="crp-item"><span>Total Edge candidates</span><b>{s.inProcess.edge}</b></div>
                <div className="crp-item"><span>Total Academy candidates</span><b>{s.inProcess.academy}</b></div>
                {(s.inProcess.launchpad > 0 || s.applicants?.launchpad > 0) && <div className="crp-item"><span>Total Launchpad candidates</span><b>{s.inProcess.launchpad ?? 0}</b></div>}
                {s.inProcess.external > 0 && <div className="crp-item"><span>Other products</span><b>{s.inProcess.external}</b></div>}
                {s.inProcess.unknown > 0 && <div className="crp-item"><span>Not in the internal sheet</span><b>{s.inProcess.unknown}</b></div>}
              </div>
              <div className="small muted" style={{ marginTop: 6 }}>Candidates of the company sheet{b ? ' (this batch)' : ''}, matched by mobile number or e-mail with the internal sheet&apos;s Applied Users, Edge Applied, Launchpad Applied and Eligible Students tabs. A Launchpad applicant is counted as Launchpad only.</div>
              {s.applicants && <>
                <div className="small muted" style={{ marginTop: 10 }}>Everyone who applied to this company (internal sheet)</div>
                <div className="crp-grid" style={{ marginTop: 6 }}>
                  <div className="crp-item"><span>Total applications</span><b>{s.applicants.total}</b></div>
                  <div className="crp-item"><span>Edge applied</span><b>{s.applicants.edge}</b></div>
                  <div className="crp-item"><span>Academy applied</span><b>{s.applicants.academy}</b></div>
                  {s.applicants.launchpad > 0 && <div className="crp-item"><span>Launchpad applied</span><b>{s.applicants.launchpad}</b></div>}
                </div>
              </>}
              {s.matchError && <div className="small" style={{ marginTop: 6, color: 'var(--warn, #e0a030)' }}>The internal sheet could not be read, so these are not matched: {s.matchError}</div>}
            </section>

            <section className="crp-sec"><h4>People</h4>
              <div className="crp-roles">
                <button className={'chip' + (list === 'rejected' ? ' on' : '')} onClick={() => setList(list === 'rejected' ? '' : 'rejected')}>Rejected <b>{s.rejected.length}</b></button>
                <button className={'chip' + (list === 'hired' ? ' on' : '')} onClick={() => setList(list === 'hired' ? '' : 'hired')}>Hired <b>{s.hired.length}</b></button>
              </div>
              {list && (
                <div className="table-wrap" style={{ marginTop: 10, maxHeight: 260, overflow: 'auto' }}>
                  <table><thead><tr><th>Name</th><th>Batch</th>{list === 'rejected' && <th>Rejected at</th>}<th>Type</th></tr></thead>
                    <tbody>{(list === 'rejected' ? s.rejected : s.hired).map((p: any, n: number) => (
                      <tr key={n}><td>{p.name || p.mobile}</td><td className="small">{p.batch}</td>{list === 'rejected' && <td className="small">{p.round}</td>}<td className="small">{GROUP(p.group)}</td></tr>
                    ))}</tbody></table>
                </div>
              )}
            </section>
          </>)}
          {i.remarks && <section className="crp-sec"><h4>Company feedback</h4><div className="crp-item wide"><b>{i.remarks}</b></div></section>}
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 14 }}>
            <button className="btn" onClick={() => load(true)} disabled={busy}><Icon name="refresh" size={14} /> {busy ? 'Updating…' : 'Refresh numbers'}</button>
            <span className="small muted">{d.checkedAt ? `Numbers read ${ago(d.checkedAt)} from the company sheet (read-only).` : ''}</span>
          </div>
        </div>
      )}
    </Modal>
  );
}
