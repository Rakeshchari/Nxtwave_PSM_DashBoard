'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ago, api, fmtDateTime, noMobile, showMobile } from '@/lib/client';
import { CandidateDetailsModal } from './CandidateDetails';
import { Icon } from './icons';
import { Empty, Modal, Person, Pill, useToast } from './ui';

interface Cand {
  id: number; code: string; name: string; mobile: string; email: string; externalId: string; psmEmail: string; psmName: string;
  active: boolean; notes: string; updatedAt: string; updatedBy: string; applications: number; mobileLocked: boolean; tags: string[]; hasDetails: boolean; hiredAt: string[];
  facets: null | { old: string; resume: boolean; dsaClearance: string; dsaVerdict: string; dsaLevel: string;
    A: { tr1: string; tr2: string }; B: { tr1: string; tr2: string }; C: { tr1: string; tr2: string } };
}

const NO_FILTER = { psm: '', old: '', bucket: '', tr1: '', tr2: '', dsaClearance: '', dsaVerdict: '', dsaLevel: '', tag: '', resume: false };
type PoolFilter = typeof NO_FILTER;

/** Does this candidate pass the assessment filters? (TR1/TR2 look at one bucket, or at any bucket when none is chosen.) */
function passes(c: Cand, f: PoolFilter) {
  if (f.psm === '__none' ? !!c.psmEmail : f.psm && c.psmEmail !== f.psm) return false;
  const x = c.facets;
  const needsDetails = f.old || f.tr1 || f.tr2 || f.dsaClearance || f.dsaVerdict || f.dsaLevel || f.resume;
  if (needsDetails && !x) return false;
  if (f.tag && !c.tags.some((t) => t.toLowerCase() === f.tag.toLowerCase())) return false;
  if (!x) return true;
  if (f.old && x.old !== f.old) return false;
  if (f.dsaClearance && x.dsaClearance !== f.dsaClearance) return false;
  if (f.dsaVerdict && x.dsaVerdict !== f.dsaVerdict) return false;
  if (f.dsaLevel && x.dsaLevel !== f.dsaLevel) return false;
  if (f.resume && !x.resume) return false;
  const buckets = f.bucket ? [f.bucket as 'A' | 'B' | 'C'] : (['A', 'B', 'C'] as const);
  if (f.tr1 && !buckets.some((b) => x[b].tr1 === f.tr1)) return false;
  if (f.tr2 && !buckets.some((b) => x[b].tr2 === f.tr2)) return false;
  return true;
}
const countBy = (rows: Cand[], pick: (c: Cand) => string | undefined) => {
  const m = new Map<string, number>();
  rows.forEach((c) => { const v = pick(c); if (v) m.set(v, (m.get(v) ?? 0) + 1); });
  return Array.from(m).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], undefined, { numeric: true }));
};

/** Makes an element end exactly at the bottom of the window (re-measured on resize and when the layout above it changes). */
function useFillScreen<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useEffect(() => {
    const fit = () => {
      const el = ref.current;
      if (!el) return;
      const h = Math.max(320, Math.round(window.innerHeight - el.getBoundingClientRect().top - 16)) + 'px';
      if (el.style.maxHeight !== h) el.style.maxHeight = h; // never reset it first: that would throw the scroll position to the top
    };
    fit();
    const id = window.setInterval(fit, 500); // the header above can wrap / filters can open
    window.addEventListener('resize', fit);
    return () => { window.clearInterval(id); window.removeEventListener('resize', fit); };
  });
  return ref;
}

export function Pool({ me, psms, openHistory, onChanged }: {
  me: { email: string; role: string }; psms: { email: string; name: string; role: string }[];
  openHistory: (m: string) => void; onChanged: () => void;
}) {
  const isAdmin = me.role === 'ADMIN';
  const wrapRef = useFillScreen<HTMLDivElement>();
  const toast = useToast();
  const scope = isAdmin ? 'all' : 'mine';
  const [rows, setRows] = useState<Cand[] | null>(null);
  const [search, setSearch] = useState('');
  const [showRemoved, setShowRemoved] = useState(false);
  const [editing, setEditing] = useState<Cand | 'new' | null>(null);
  const [auditFor, setAuditFor] = useState<Cand | null>(null);
  const [detailFor, setDetailFor] = useState<Cand | null>(null);
  const [flt, setFlt] = useState<PoolFilter>(NO_FILTER);
  const [showFilters, setShowFilters] = useState(false);
  const [hiredOnly, setHiredOnly] = useState(false);

  const load = useCallback(() => {
    api<{ candidates: Cand[] }>('GET', `pool?scope=${encodeURIComponent(scope)}`).then((r) => setRows(r.candidates)).catch((e) => toast(e.message, true));
  }, [scope, toast]);
  useEffect(() => { load(); }, [load]);

  async function act(c: Cand, body: any, msg: string) {
    try { await api('PATCH', `pool/${c.id}`, body); toast(msg); load(); onChanged(); }
    catch (e: any) { toast(e.message, true); }
  }

  const q = search.trim().toLowerCase();
  const base = (rows ?? []).filter((c) => showRemoved || c.active);
  const hiredCount = base.filter((c) => c.hiredAt?.length).length;
  const shown = base.filter((c) => (!hiredOnly || c.hiredAt?.length) && (!q || [c.name, c.mobile, c.email, c.code, c.psmName, c.notes, ...c.tags].join(' ').toLowerCase().includes(q)) && passes(c, flt));
  const activeFilters = Object.entries(flt).filter(([, v]) => !!v).length;
  const set = (k: keyof PoolFilter) => (e: any) => setFlt({ ...flt, [k]: k === 'resume' ? e.target.checked : e.target.value });
  const opts = {
    old: countBy(base, (c) => c.facets?.old), dsaClearance: countBy(base, (c) => c.facets?.dsaClearance),
    dsaVerdict: countBy(base, (c) => c.facets?.dsaVerdict), dsaLevel: countBy(base, (c) => c.facets?.dsaLevel),
    tag: countBy(base.flatMap((c) => c.tags.map((t) => ({ ...c, tags: [t] }))), (c) => c.tags[0]),
  };
  const sel = (k: keyof PoolFilter, label: string, list: [string, number][]) => list.length > 0 && (
    <label className="field fsel">{label}
      <select value={flt[k] as string} onChange={set(k)}><option value="">All</option>{list.map(([v, n]) => <option key={v} value={v}>{v} ({n})</option>)}</select></label>
  );
  const round = (k: 'tr1' | 'tr2', label: string) => (
    <label className="field fsel">{label}
      <select value={flt[k]} onChange={set(k)}><option value="">All</option><option value="cleared">Cleared</option><option value="not">Not cleared</option></select></label>
  );
  const psmList = psms; // PSMs and admins who also own a pool

  return (
    <>
      <div className="toolbar">
        <input type="search" placeholder="Search name, mobile, email, code…" value={search} onChange={(e) => setSearch(e.target.value)} />
        {isAdmin && (
          <select value={flt.psm} onChange={(e) => setFlt({ ...flt, psm: e.target.value })} title="Filter by PSM">
            <option value="">All PSMs</option>
            {psmList.map((p) => <option key={p.email} value={p.email}>{p.name} ({base.filter((c) => c.psmEmail === p.email).length})</option>)}
            <option value="__none">Not assigned ({base.filter((c) => !c.psmEmail).length})</option>
          </select>
        )}
        <button className={'btn ghost' + (activeFilters ? ' on' : '')} onClick={() => setShowFilters(!showFilters)}>
          <Icon name="filter" size={16} /> Filters{activeFilters ? ` (${activeFilters})` : ''}</button>
        {activeFilters > 0 && <button className="btn ghost sm" onClick={() => setFlt(NO_FILTER)}>Clear filters</button>}
        <button className={'chip' + (hiredOnly ? ' on' : '')} disabled={!hiredCount && !hiredOnly} title="Candidates marked Hired in a company's sheet" onClick={() => setHiredOnly(!hiredOnly)}>Hired <b className="tnum">{hiredCount}</b></button>
        <label className="small muted"><input type="checkbox" checked={showRemoved} onChange={(e) => setShowRemoved(e.target.checked)} /> show removed</label>
        <span className="spacer small muted">{shown.length === base.length ? `${shown.length} candidate(s)` : `${shown.length} of ${base.length} candidate(s)`}</span>
        <button className="btn" onClick={() => setEditing('new')}><Icon name="plus" size={16} /> Add candidate</button>
      </div>
      {showFilters && (
        <section className="panel pad filters-panel">
          <div className="filters-grid">
            {sel('old', 'Old assessment', opts.old)}
            {round('tr1', 'TR 1 result')}
            {round('tr2', 'TR 2 result')}
            <label className="field fsel">…in bucket
              <select value={flt.bucket} onChange={set('bucket')}><option value="">Any bucket</option><option value="A">Bucket A</option><option value="B">Bucket B</option><option value="C">Bucket C</option></select></label>
            {sel('dsaClearance', 'DSA clearance', opts.dsaClearance)}
            {sel('dsaVerdict', 'DSA verdict band', opts.dsaVerdict)}
            {sel('dsaLevel', 'DSA level', opts.dsaLevel)}
            {sel('tag', 'Tag', opts.tag)}
            <label className="small fsel check"><input type="checkbox" checked={flt.resume} onChange={set('resume')} /> Has a resume link</label>
          </div>
          <div className="small muted">“Cleared” covers Cleared, Shortlisted and any Hire (Strong / Medium / Low). “Not cleared” covers Not Cleared and Rejected. TR 1 / TR 2 look at every bucket unless you pick one. Candidates without assessment details are left out when an assessment filter is on.</div>
        </section>
      )}
      {!rows ? <Empty>Loading…</Empty> : (
        <div className="panel table-wrap pool-wrap" ref={wrapRef}>
          <table className="pool-table">
            <thead><tr><th>Candidate</th><th>Contact</th>{scope !== 'mine' && <th>PSM</th>}<th>Tags</th><th>Companies</th><th>Notes</th><th>Updated</th><th style={{ textAlign: 'right' }}></th></tr></thead>
            <tbody>
              {shown.map((c) => (
                <tr key={c.id} className={c.active ? '' : 'off'}>
                  <td><button className="link plain" title="Open details, assessment and tags" onClick={() => setDetailFor(c)}><Person name={c.name} sub={c.active ? c.code : <Pill label="Removed" />} /></button>{c.hiredAt?.length > 0 && <div style={{ marginTop: 4 }}><Pill label={`Hired · ${c.hiredAt.join(', ')}`} kind="Selected" /></div>}</td>
                  <td><div className="num">{showMobile(c.mobile)}</div><div className="small muted cell-clip" title={c.email || ''}>{c.email || '—'}</div></td>
                  {scope !== 'mine' && <td>{c.psmName || <Pill label="Unassigned" kind="OnHold" />}</td>}
                  <td><div className="tags">{c.tags.length ? c.tags.slice(0, 3).map((t) => <span key={t} className="tag">{t}</span>) : <span className="muted">—</span>}{c.tags.length > 3 ? <span className="small muted">+{c.tags.length - 3}</span> : null}</div></td>
                  <td className="num">{c.applications ? <button className="link" onClick={() => openHistory(c.mobile)}>{c.applications}</button> : '0'}</td>
                  <td className="small cell-clip" title={c.notes || ''}>{c.notes || <span className="muted">—</span>}</td>
                  <td className="small muted" style={{ whiteSpace: 'nowrap' }} title={[c.updatedAt ? fmtDateTime(c.updatedAt) : '', c.updatedBy || ''].filter(Boolean).join(' · ')}>{c.updatedAt ? ago(c.updatedAt) : '—'}</td>
                  <td><div className="row-actions">
                    {c.active ? (
                      <>
                        <button className="btn ghost icon sm" title="Edit" aria-label={`Edit ${c.name}`} onClick={() => setEditing(c)}><Icon name="pencil" size={15} /></button>
                        <button className="btn danger icon sm" onClick={() => { if (confirm(`Remove ${c.name} from the pool? Tracking stops; history is kept.`)) act(c, { action: 'remove' }, `${c.name} removed from the pool`); }} title="Remove from pool" aria-label={`Remove ${c.name}`}><Icon name="trash" size={15} /></button>
                      </>
                    ) : (
                      <button className="btn ghost sm" onClick={async () => {
                        try { await api('POST', 'pool', { name: c.name, mobile: c.mobile, ...(isAdmin ? { psmEmail: c.psmEmail } : {}) }); toast(`${c.name} restored`); load(); onChanged(); }
                        catch (e: any) { toast(e.message, true); }
                      }}>Restore</button>
                    )}
                    {isAdmin && c.active && (
                      <select className="small row-select" value="" onChange={(e) => {
                        const to = e.target.value; if (!to) return;
                        const name = to === '-' ? 'no one (unassigned)' : psmList.find((p) => p.email === to)?.name;
                        if (confirm(`Transfer ${c.name} to ${name}? Their history moves with them.`)) act(c, { action: 'transfer', psmEmail: to === '-' ? '' : to }, `${c.name} transferred to ${name}`);
                      }}>
                        <option value="">Transfer…</option>
                        {psmList.filter((p) => p.email !== c.psmEmail).map((p) => <option key={p.email} value={p.email}>{p.name}</option>)}
                        {c.psmEmail && <option value="-">Unassign</option>}
                      </select>
                    )}{' '}
                    <button className="btn ghost icon sm" title="Change log" aria-label={`Change log for ${c.name}`} onClick={() => setAuditFor(c)}><Icon name="log" size={15} /></button>
                  </div></td>
                </tr>
              ))}
              {!shown.length && <tr><td colSpan={8}><Empty>{rows.length ? 'No candidates match the search and filters.' : 'No candidates in this pool yet. Use “Add candidate”.'}</Empty></td></tr>}
            </tbody>
          </table>
        </div>
      )}
      {editing && <CandidateForm cand={editing === 'new' ? null : editing} isAdmin={isAdmin} psms={psmList} defaultPsm={flt.psm.includes('@') ? flt.psm : ''}
        onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load(); onChanged(); }} />}
      {auditFor && <AuditModal cand={auditFor} onClose={() => setAuditFor(null)} />}
      {detailFor && <CandidateDetailsModal id={detailFor.id} name={detailFor.name} onClose={() => setDetailFor(null)}
        knownTags={Array.from(new Set((rows ?? []).flatMap((r) => r.tags)))}
        onTags={(id, tags) => setRows((rs) => (rs ?? []).map((r) => (r.id === id ? { ...r, tags } : r)))} />}
    </>
  );
}

function CandidateForm({ cand, isAdmin, psms, defaultPsm, onClose, onSaved }: {
  cand: Cand | null; isAdmin: boolean; psms: { email: string; name: string }[]; defaultPsm: string; onClose: () => void; onSaved: () => void;
}) {
  const toast = useToast();
  const [form, setForm] = useState({ name: cand?.name ?? '', mobile: cand && !noMobile(cand.mobile) ? cand.mobile : '', email: cand?.email ?? '', notes: cand?.notes ?? '', psmEmail: defaultPsm });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (k: keyof typeof form) => (e: any) => setForm({ ...form, [k]: e.target.value });

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      if (cand) {
        const patch: any = { name: form.name, email: form.email, notes: form.notes };
        if (!cand.mobileLocked) patch.mobile = form.mobile;
        await api('PATCH', `pool/${cand.id}`, patch);
        toast(`${form.name} updated`);
      } else {
        await api('POST', 'pool', { name: form.name, mobile: form.mobile, email: form.email, notes: form.notes, ...(isAdmin ? { psmEmail: form.psmEmail } : {}) });
        toast(`${form.name} added — their company updates appear within a minute or two`);
      }
      onSaved();
    } catch (err: any) { setError(err.message); setBusy(false); }
  }

  return (
    <Modal onClose={onClose} narrow>
      <h2>{cand ? `Edit ${cand.name}` : 'Add a candidate to ' + (isAdmin ? 'a pool' : 'your pool')}</h2>
      <form onSubmit={save} className="form-grid" style={{ gridTemplateColumns: '1fr' }}>
        <label className="field">Full name<input type="text" value={form.name} onChange={set('name')} required maxLength={200} autoFocus /></label>
        <label className="field">Mobile number
          <input type="tel" value={form.mobile} onChange={set('mobile')} required={!cand || !noMobile(cand.mobile)} disabled={!!cand?.mobileLocked} placeholder="10-digit mobile, +91 optional" />
          {cand?.mobileLocked && <span className="small">Locked: company activity is already tracked under this number.</span>}
        </label>
        <label className="field">Email (optional)<input type="email" value={form.email} onChange={set('email')} maxLength={200} /></label>
        {isAdmin && !cand && (
          <label className="field">PSM
            <select value={form.psmEmail} onChange={set('psmEmail')}><option value="">— unassigned —</option>{psms.map((p) => <option key={p.email} value={p.email}>{p.name}</option>)}</select>
          </label>
        )}
        <label className="field">Notes (optional)<textarea value={form.notes} onChange={set('notes')} maxLength={1000} /></label>
        {error && <div className="issues">{error}</div>}
        <div><button className="btn" disabled={busy}>{busy ? 'Saving…' : cand ? 'Save changes' : 'Add candidate'}</button> <button type="button" className="btn ghost" onClick={onClose}>Cancel</button></div>
      </form>
    </Modal>
  );
}

function AuditModal({ cand, onClose }: { cand: Cand; onClose: () => void }) {
  const [rows, setRows] = useState<any[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { api('GET', `pool/${cand.id}/audit`).then((r) => setRows(r.audit)).catch((e) => setError(e.message)); }, [cand.id]);
  const diff = (b: any, a: any) => {
    if (!b) return 'created';
    return Object.keys(a ?? {}).filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k])).map((k) => `${k}: ${b[k] ?? '—'} → ${a[k] ?? '—'}`).join('; ') || 'no field changes';
  };
  return (
    <Modal onClose={onClose}>
      <h2>Change log — {cand.name}</h2>
      {error && <div className="issues">{error}</div>}
      {rows && (rows.length ? (
        <table><thead><tr><th>When</th><th>Who</th><th>Action</th><th>Change</th></tr></thead>
          <tbody>{rows.map((r, i) => <tr key={i}><td className="small">{fmtDateTime(r.at)}</td><td className="small">{r.by}</td><td>{r.action}</td><td className="small">{diff(r.before, r.after)}</td></tr>)}</tbody></table>
      ) : <Empty>No changes recorded.</Empty>)}
    </Modal>
  );
}
