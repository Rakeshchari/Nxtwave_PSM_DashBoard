'use client';
import { useCallback, useEffect, useState } from 'react';
import { ago, api, fmtDateTime } from '@/lib/client';
import { CandidateDetailsModal } from './CandidateDetails';
import { Icon } from './icons';
import { Empty, Modal, Person, Pill, useToast } from './ui';

interface Cand {
  id: number; code: string; name: string; mobile: string; email: string; externalId: string; psmEmail: string; psmName: string;
  active: boolean; notes: string; updatedAt: string; updatedBy: string; applications: number; mobileLocked: boolean; tags: string[]; hasDetails: boolean;
}

export function Pool({ me, psms, openHistory, onChanged }: {
  me: { email: string; role: string }; psms: { email: string; name: string; role: string }[];
  openHistory: (m: string) => void; onChanged: () => void;
}) {
  const isAdmin = me.role === 'ADMIN';
  const toast = useToast();
  const [scope, setScope] = useState(isAdmin ? 'all' : 'mine');
  const [rows, setRows] = useState<Cand[] | null>(null);
  const [search, setSearch] = useState('');
  const [showRemoved, setShowRemoved] = useState(false);
  const [editing, setEditing] = useState<Cand | 'new' | null>(null);
  const [auditFor, setAuditFor] = useState<Cand | null>(null);
  const [detailFor, setDetailFor] = useState<Cand | null>(null);

  const load = useCallback(() => {
    api<{ candidates: Cand[] }>('GET', `pool?scope=${encodeURIComponent(scope)}`).then((r) => setRows(r.candidates)).catch((e) => toast(e.message, true));
  }, [scope, toast]);
  useEffect(() => { load(); }, [load]);

  async function act(c: Cand, body: any, msg: string) {
    try { await api('PATCH', `pool/${c.id}`, body); toast(msg); load(); onChanged(); }
    catch (e: any) { toast(e.message, true); }
  }

  const q = search.trim().toLowerCase();
  const shown = (rows ?? []).filter((c) => (showRemoved || c.active) && (!q || [c.name, c.mobile, c.email, c.code, c.psmName, c.notes, ...c.tags].join(' ').toLowerCase().includes(q)));
  const psmList = psms; // PSMs and admins who also own a pool

  return (
    <>
      <div className="toolbar">
        <input type="search" placeholder="Search name, mobile, email, code…" value={search} onChange={(e) => setSearch(e.target.value)} />
        {isAdmin && (
          <select value={scope} onChange={(e) => setScope(e.target.value)}>
            <option value="all">All pools</option><option value="unassigned">Unassigned (no PSM)</option>
            {psmList.map((p) => <option key={p.email} value={p.email}>{p.name}&apos;s pool</option>)}
          </select>
        )}
        <label className="small muted"><input type="checkbox" checked={showRemoved} onChange={(e) => setShowRemoved(e.target.checked)} /> show removed</label>
        <span className="spacer small muted">{shown.length} candidate(s)</span>
        <button className="btn" onClick={() => setEditing('new')}><Icon name="plus" size={16} /> Add candidate</button>
      </div>
      {!rows ? <Empty>Loading…</Empty> : (
        <div className="panel table-wrap">
          <table>
            <thead><tr><th>Candidate</th><th>Contact</th>{scope !== 'mine' && <th>PSM</th>}<th>Tags</th><th>Companies</th><th>Notes</th><th>Updated</th><th style={{ textAlign: 'right' }}>Actions</th></tr></thead>
            <tbody>
              {shown.map((c) => (
                <tr key={c.id} className={c.active ? '' : 'off'}>
                  <td><button className="link plain" title="Open details, assessment and tags" onClick={() => setDetailFor(c)}><Person name={c.name} sub={c.active ? c.code : <Pill label="Removed" />} /></button></td>
                  <td><div className="num">{c.mobile}</div><div className="small muted cell-clip" title={c.email || ''}>{c.email || '—'}</div></td>
                  {scope !== 'mine' && <td>{c.psmName || <Pill label="Unassigned" kind="OnHold" />}</td>}
                  <td><div className="tags">{c.tags.length ? c.tags.slice(0, 3).map((t) => <span key={t} className="tag">{t}</span>) : <span className="muted">—</span>}{c.tags.length > 3 ? <span className="small muted">+{c.tags.length - 3}</span> : null}</div></td>
                  <td className="num">{c.applications ? <button className="link" onClick={() => openHistory(c.mobile)}>{c.applications}</button> : '0'}</td>
                  <td className="small cell-clip" title={c.notes || ''}>{c.notes || <span className="muted">—</span>}</td>
                  <td className="small muted" style={{ whiteSpace: 'nowrap' }} title={[c.updatedAt ? fmtDateTime(c.updatedAt) : '', c.updatedBy || ''].filter(Boolean).join(' · ')}>{c.updatedAt ? ago(c.updatedAt) : '—'}{c.updatedBy ? <div className="cell-clip">{String(c.updatedBy).split('@')[0]}</div> : null}</td>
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
              {!shown.length && <tr><td colSpan={8}><Empty>{rows.length ? 'No candidates match.' : 'No candidates in this pool yet. Use “Add candidate”.'}</Empty></td></tr>}
            </tbody>
          </table>
        </div>
      )}
      {editing && <CandidateForm cand={editing === 'new' ? null : editing} isAdmin={isAdmin} psms={psmList} defaultPsm={scope.includes('@') ? scope : ''}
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
  const [form, setForm] = useState({ name: cand?.name ?? '', mobile: cand?.mobile ?? '', email: cand?.email ?? '', notes: cand?.notes ?? '', psmEmail: defaultPsm });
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
          <input type="tel" value={form.mobile} onChange={set('mobile')} required disabled={!!cand?.mobileLocked} placeholder="10-digit mobile, +91 optional" />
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
