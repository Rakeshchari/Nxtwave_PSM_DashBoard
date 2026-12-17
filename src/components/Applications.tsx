'use client';
/** Which assigned candidates applied to which companies: "5 of 14 December companies". */
import { useEffect, useMemo, useState } from 'react';
import { api, showMobile } from '@/lib/client';
import { Empty, Modal, Person, useToast } from './ui';

interface App { company: string; role: string; appliedAt: string; stage: string; notShortlisted: boolean }
interface Cand { mobile: string; name: string; psm: string; applications: App[] }
interface Page { month: string; months: string[]; total: number; unread: { company: string; role: string; why: string }[]; candidates: Cand[] }

const FULL: Record<string, string> = { Jan: 'January', Feb: 'February', Mar: 'March', Apr: 'April', May: 'May', Jun: 'June', Jul: 'July', Aug: 'August', Sep: 'September', Oct: 'October', Nov: 'November', Dec: 'December' };

export function ApplicationsPage({ scopeAs, openHistory, stamp }: { scopeAs: string; openHistory: (mobile: string) => void; stamp: string }) {
  const toast = useToast();
  const [res, setRes] = useState<Page | null>(null);
  const [month, setMonth] = useState('');
  const [q, setQ] = useState('');
  const [company, setCompany] = useState('');
  const [show, setShow] = useState<'all' | 'applied' | 'none'>('all');
  const [more, setMore] = useState<Cand | null>(null);

  useEffect(() => {
    const p = new URLSearchParams();
    if (scopeAs) p.set('viewAs', scopeAs);
    if (month) p.set('month', month);
    api('GET', `applications?${p}`).then(setRes).catch((e) => toast(e.message, true));
  }, [scopeAs, month, stamp, toast]);

  const all = res?.candidates ?? [];
  const companies = useMemo(() => [...new Set(all.flatMap((c) => c.applications.map((a) => a.company)))].sort(), [all]);
  const shown = all.filter((c) => (!q || `${c.name} ${c.mobile} ${c.psm}`.toLowerCase().includes(q.trim().toLowerCase()))
    && (!company || c.applications.some((a) => a.company === company))
    && (show === 'all' || (show === 'applied') === (c.applications.length > 0)));
  const applied = all.filter((c) => c.applications.length).length;

  if (!res) return <Empty>Loading…</Empty>;
  const name = FULL[res.month] ?? res.month;
  return (
    <>
      <div className="toolbar">
        {([['all', 'All', all.length], ['applied', 'Applied', applied], ['none', 'Not applied yet', all.length - applied]] as const).map(([k, l, n]) => (
          <button key={k} className={'chip' + (show === k ? ' on' : '')} onClick={() => setShow(k)}>{l} <b className="tnum">{n}</b></button>))}
        <input type="search" placeholder="Search candidate or mobile…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={company} onChange={(e) => setCompany(e.target.value)} aria-label="Company">
          <option value="">All companies</option>
          {companies.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        {res.months.length > 1 && (
          <select value={res.month} onChange={(e) => setMonth(e.target.value)} aria-label="Month">
            {res.months.map((m) => <option key={m} value={m}>{FULL[m] ?? m}</option>)}
          </select>
        )}
      </div>
      <div className="small muted" style={{ marginBottom: 10 }}>
        {res.total} {name} compan{res.total === 1 ? 'y role' : 'y roles'} so far.
        {res.unread.length > 0 && <> Not counted yet: {res.unread.map((u) => `${u.company} (${u.why})`).join(', ')}.</>}
      </div>
      {!shown.length ? <div className="panel"><Empty icon="inbox">No candidates match.</Empty></div> : (
        <div className="panel table-wrap"><table>
          <thead><tr><th>Candidate</th><th>Applied</th><th>{name} companies</th></tr></thead>
          <tbody>{shown.map((c) => (
            <tr key={c.mobile} className="click" onClick={() => openHistory(c.mobile)}>
              <td><Person name={c.name} sub={[showMobile(c.mobile), c.psm || 'Unassigned'].filter(Boolean).join(' · ')} /></td>
              <td className="tnum"><b>{c.applications.length}</b> <span className="muted">of {res.total}</span></td>
              <td>{c.applications.length ? (
                <div className="tags">
                  {c.applications.slice(0, 3).map((a, i) => <ApplicationTag key={i} a={a} />)}
                  {c.applications.length > 3 && (
                    <button type="button" className="tag link" onClick={(e) => { e.stopPropagation(); setMore(c); }}>
                      +{c.applications.length - 3} more
                    </button>
                  )}
                </div>
              ) : <span className="muted">—</span>}</td>
            </tr>))}</tbody>
        </table></div>
      )}
      {more && (
        <Modal onClose={() => setMore(null)} narrow>
          <h3 style={{ marginTop: 0 }}>{more.name}</h3>
          <div className="small muted" style={{ marginBottom: 10 }}>{more.applications.length} compan{more.applications.length === 1 ? 'y' : 'ies'} applied to, latest first</div>
          <div className="tags">{more.applications.map((a, i) => <ApplicationTag key={i} a={a} />)}</div>
        </Modal>
      )}
    </>
  );
}

function ApplicationTag({ a }: { a: App }) {
  return (
    <span className="tag" title={[a.role, a.appliedAt && `applied ${a.appliedAt}`].filter(Boolean).join(' · ')}>
      {a.company}{a.stage ? ` · ${a.stage}` : a.notShortlisted ? ' · not shortlisted' : ''}
    </span>
  );
}
