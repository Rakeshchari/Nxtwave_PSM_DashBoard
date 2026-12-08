'use client';
/** "All companies": the Main sheet's job list (company, role, CTC, openings). Companies ISE just updated come first; click one for everything + links. */
import { useEffect, useMemo, useState } from 'react';
import { ago, api } from '@/lib/client';
import { Icon } from './icons';
import { Empty, Modal, Pill, colorFor, initials, useToast } from './ui';

interface Row {
  key: string; row: number; company: string; role: string; jobId: string; ctc: string; openings: string; month: string; week: string; jobType: string; passOut: string;
  tech: string; ise: string; crm: string; stage: string; finalStatus: string; idStatus: string; updatedAt: string; updatedWhat: string; links: Record<string, string>;
}

const ctcTop = (s: string) => { const n = (String(s).match(/\d+(\.\d+)?/g) ?? []).map(Number); return n.length ? Math.max(...n) : -1; };
const ctcText = (s: string) => (!s || s === '-' ? '—' : /^[\d.\s\-–to]+$/i.test(s) ? `${s.trim()} LPA` : s);
const num = (s: string) => { const n = parseInt(String(s), 10); return Number.isFinite(n) ? n : -1; };
const uniq = (xs: string[]) => [...new Set(xs.map((x) => x.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const SORTS: [string, string][] = [['updated', 'Recently updated by ISE'], ['sheet', 'Newest in the sheet'], ['name', 'Company A–Z'], ['ctc', 'CTC high → low'], ['openings', 'Openings high → low']];
const PAGE = 60;

const LINKS: [string, string, string][] = [['hubspot', 'HubSpot', 'building'], ['jd', 'Job description', 'book'], ['internal', 'Internal sheet', 'sheet'], ['company', 'Company sheet', 'sheet']];

/** detail sections, by sheet header (lower-case); anything else lands in "More details" */
const SECTIONS: [string, string[]][] = [
  ['Job', ['role', 'job id', 'job type', 'pass out year', 'no of openings', 'ctc', 'tech stack', 'tentative start date']],
  ['CRP', ['crp month', 'crp week', 'ise', 'crm', 'requested the academy profiles?', 'candidate pool']],
  ['Interview', ['interview process', 'interview mode', 'current stage of interview', 'final status', 'company id status', 'id month', 'batch']],
  ['Profiles shared', ['total no. of profiles shared', 'no. of assessed academy shared', 'no. of non assessed academy profiles shared', 'total academy pool shared', 'no. of edge 1.0 profiles shared', 'no. of edge 2.0 profiles shared', 'no. of external profiles shared', 'no of niat profiles shared']],
  ['Placements', ['total placements', 'non assessed academy placements', 'assessed academy placements', 'edge 1.0 placements', 'edge 2.0 placements', 'external placements', 'niat placements', 'did academy students get interveiwed?', 'overall placements expected', 'academy placement %', 'academy p expected', 'academy relevance']],
  ['Remarks', ['company feedback - rejection remarks', 'ise remarks', 'id expected month (shivani)', 'psm remarks', 'rp remarks', 'remarks psm - relevance', 'hubspot updations', 'academy process done?', 'company data updated', 'where are we tracking sheets/platform']],
];
const SKIP = new Set(['company name', 'hubspot link', 'jd', 'internal sheet link', 'company sheet link']);
const nk = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

export function AllCompaniesPage({ stamp }: { stamp: string }) {
  const toast = useToast();
  const [list, setList] = useState<{ companies: Row[]; checkedAt: string } | null>(null);
  const [q, setQ] = useState('');
  const [f, setF] = useState({ month: '', ise: '', jobType: '', passOut: '', status: '', stage: '' });
  const [onlyUpdated, setOnlyUpdated] = useState(false);
  const [sort, setSort] = useState('updated');
  const [shown, setShown] = useState(PAGE);
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => { api('GET', 'crp').then(setList).catch((e) => toast(e.message, true)); }, [stamp, toast]);

  const rows = list?.companies ?? [];
  const facets = useMemo(() => ({
    month: uniq(rows.map((r) => r.month)).sort((a, b) => MONTHS.indexOf(a) - MONTHS.indexOf(b)),
    ise: uniq(rows.map((r) => r.ise)), jobType: uniq(rows.map((r) => r.jobType)),
    passOut: uniq(rows.flatMap((r) => r.passOut.split(/[,/]/))), status: uniq(rows.map((r) => r.finalStatus)), stage: uniq(rows.map((r) => r.stage)),
  }), [rows]);

  const view = useMemo(() => {
    const t = q.trim().toLowerCase();
    let out = rows.filter((r) => {
      if (t && !`${r.company} ${r.role} ${r.jobId} ${r.tech} ${r.ise} ${r.crm}`.toLowerCase().includes(t)) return false;
      if (f.month && r.month !== f.month) return false;
      if (f.ise && r.ise.trim() !== f.ise) return false;
      if (f.jobType && r.jobType.trim() !== f.jobType) return false;
      if (f.passOut && !r.passOut.split(/[,/]/).map((x) => x.trim()).includes(f.passOut)) return false;
      if (f.status && r.finalStatus.trim() !== f.status) return false;
      if (f.stage && r.stage.trim() !== f.stage) return false;
      if (onlyUpdated && !r.updatedAt) return false;
      return true;
    });
    if (sort === 'name') out = [...out].sort((a, b) => a.company.localeCompare(b.company) || a.role.localeCompare(b.role));
    else if (sort === 'ctc') out = [...out].sort((a, b) => ctcTop(b.ctc) - ctcTop(a.ctc));
    else if (sort === 'openings') out = [...out].sort((a, b) => num(b.openings) - num(a.openings));
    else if (sort === 'sheet') out = [...out].sort((a, b) => b.row - a.row);
    return out;
  }, [rows, q, f, onlyUpdated, sort]);

  useEffect(() => setShown(PAGE), [q, f, onlyUpdated, sort]);
  const filtering = !!q || onlyUpdated || Object.values(f).some(Boolean);
  const clear = () => { setQ(''); setF({ month: '', ise: '', jobType: '', passOut: '', status: '', stage: '' }); setOnlyUpdated(false); };
  const sel = (k: keyof typeof f, label: string, opts: string[]) => (
    <select value={f[k]} onChange={(e) => setF((x) => ({ ...x, [k]: e.target.value }))} aria-label={label}>
      <option value="">{label}</option>{opts.map((o) => <option key={o} value={o}>{o}</option>)}
    </select>
  );
  const updatedCount = rows.filter((r) => r.updatedAt).length;

  if (!list) return <Empty>Loading…</Empty>;
  return (
    <div>
      <div className="toolbar">
        <input type="search" placeholder="Search company, role, job id, tech stack, ISE…" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className={'chip' + (onlyUpdated ? ' on' : '')} onClick={() => setOnlyUpdated(!onlyUpdated)} title="Companies ISE changed since the portal first read the sheet">Updated by ISE <b className="tnum">{updatedCount}</b></button>
        <select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort">{SORTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
      </div>
      <div className="toolbar">
        {sel('month', 'CRP month', facets.month)}{sel('ise', 'ISE', facets.ise)}{sel('jobType', 'Job type', facets.jobType)}
        {sel('passOut', 'Pass-out year', facets.passOut)}{sel('status', 'Final status', facets.status)}{sel('stage', 'Interview stage', facets.stage)}
        {filtering && <button className="btn ghost" onClick={clear}>Clear filters</button>}
        <span className="spacer" /><span className="small muted">{view.length} of {rows.length} companies{list.checkedAt ? ` · sheet read ${ago(list.checkedAt)}` : ''}</span>
      </div>
      {!view.length ? <section className="panel"><Empty icon="building">{rows.length ? 'No company matches these filters.' : 'No companies yet — they appear after the first sync of the Main sheet.'}</Empty></section> : (
        <section className="panel">
          <div className="table-wrap">
            <table>
              <thead><tr><th>Company</th><th>Role</th><th>CTC</th><th>Openings</th><th>Updated</th></tr></thead>
              <tbody>
                {view.slice(0, shown).map((r) => (
                  <tr key={r.key} className="click" onClick={() => setOpen(r.key)}>
                    <td><span style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
                      <span className="co-logo" style={{ background: colorFor(r.company), width: 30, height: 30, fontSize: 12 }}>{initials(r.company)}</span>
                      <b style={{ fontWeight: 600 }}>{r.company || '—'}</b></span></td>
                    <td>{r.role || '—'}</td>
                    <td className="tnum">{ctcText(r.ctc)}</td>
                    <td className="tnum">{r.openings || '—'}</td>
                    <td className="small">{r.updatedAt ? <span title={r.updatedWhat}><Pill label={r.updatedWhat === 'New company' ? 'New' : 'Updated'} kind="OnHold" /> <span className="muted">{ago(r.updatedAt)}</span></span> : <span className="muted">—</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {view.length > shown && <div style={{ textAlign: 'center', padding: 12 }}><button className="btn" onClick={() => setShown(shown + PAGE)}>Show {Math.min(PAGE, view.length - shown)} more</button></div>}
        </section>
      )}
      {open && <Detail k={open} onClose={() => setOpen(null)} onOpen={setOpen} />}
    </div>
  );
}

function Detail({ k, onClose, onOpen }: { k: string; onClose: () => void; onOpen: (k: string) => void }) {
  const toast = useToast();
  const [d, setD] = useState<any>(null);
  useEffect(() => { setD(null); api('GET', `crp/${encodeURIComponent(k)}`).then(setD).catch((e) => { toast(e.message, true); onClose(); }); }, [k]); // eslint-disable-line react-hooks/exhaustive-deps
  const data: Record<string, string> = d?.data ?? {};
  const byKey = new Map(Object.entries(data).map(([h, v]) => [nk(h), [h, v] as [string, string]]));
  const used = new Set<string>();
  const sections = SECTIONS.map(([title, keys]) => {
    const items = keys.map((x) => { used.add(x); return byKey.get(x); }).filter(Boolean) as [string, string][];
    return { title, items };
  });
  const more = [...byKey.entries()].filter(([x]) => !used.has(x) && !SKIP.has(x)).map(([, v]) => v);
  if (more.length) sections.push({ title: 'More details', items: more });
  return (
    <Modal onClose={onClose}>
      {!d ? <div style={{ padding: 24 }}><Empty>Loading…</Empty></div> : (
        <div className="crp-detail">
          <div className="crp-head">
            <span className="co-logo" style={{ background: colorFor(d.company), width: 44, height: 44 }}>{initials(d.company)}</span>
            <div style={{ minWidth: 0 }}><h3 style={{ margin: 0 }}>{d.company}</h3><div className="muted">{d.role}</div></div>
            <span className="spacer" />
            {data['Final Status'] && <Pill label={data['Final Status']} kind="x" />}
          </div>
          {d.updatedAt && <div className="alert info" style={{ margin: '12px 0' }}><Icon name="clock" size={16} /><div><b>{d.updatedWhat === 'New company' ? 'Added' : 'Updated'} {ago(d.updatedAt)}</b>{d.updatedWhat && d.updatedWhat !== 'New company' ? ` — changed: ${d.updatedWhat}` : ''}</div></div>}
          <div className="crp-links">
            {LINKS.map(([key, label, icon]) => d.links[key]
              ? <a key={key} className="btn" href={d.links[key]} target="_blank" rel="noreferrer"><Icon name={icon} size={15} /> {label}</a>
              : <span key={key} className="btn disabled" title="No link in the sheet" aria-disabled="true"><Icon name={icon} size={15} /> {label}</span>)}
          </div>
          {sections.filter((s) => s.items.length).map((s) => (
            <section key={s.title} className="crp-sec">
              <h4>{s.title}</h4>
              <div className="crp-grid">
                {s.items.map(([h, v]) => <div key={h} className={'crp-item' + (v.length > 70 ? ' wide' : '')}><span>{h}</span><b>{nk(h) === 'ctc' ? ctcText(v) : v}</b></div>)}
              </div>
            </section>
          ))}
          {d.otherRoles?.length > 0 && (
            <section className="crp-sec">
              <h4>Other roles at {d.company}</h4>
              <div className="crp-roles">{d.otherRoles.map((o: any) => <button key={o.key} className="chip" onClick={() => onOpen(o.key)}>{o.role || o.key}{o.openings ? ` · ${o.openings} opening${o.openings === '1' ? '' : 's'}` : ''}</button>)}</div>
            </section>
          )}
          <div className="small muted" style={{ marginTop: 10 }}>Read-only copy of row {d.row} of the Main sheet{d.firstSeenAt ? ` · first seen ${d.firstSeenAt.slice(0, 10)}` : ''}.</div>
        </div>
      )}
    </Modal>
  );
}
