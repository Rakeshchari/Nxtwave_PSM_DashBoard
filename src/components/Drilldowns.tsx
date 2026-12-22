'use client';
/** "Drill-downs": every company's drill-down notes. Search a company, read one candidate's note, or merge a whole round into one overview. */
import { useEffect, useMemo, useState } from 'react';
import { ago, api } from '@/lib/client';
import { Icon } from './icons';
import { Empty, Modal, colorFor, initials, useToast } from './ui';

// The same lists as the drop-downs of the sheet's drill-down tab (kept in sync with Prep.tsx).
const DRILL_BY = ['Parinitha', 'Tirupathi', 'Sujatha', 'chandana', 'Pramod', 'Arun', 'Lakshmi', 'Hemanth', 'Ahmed', 'Rakesh'];
const RSA_BY = ['Ahmed', 'Rakesh', 'Hemanth'];
const CALL_REMARKS = ['Call Done', "Didn't respond", 'Her voice is not audible', 'Need to call back at 1 PM', 'Not Answering', 'Not reachable', "User didn't remember the interview process", 'Call back', 'Busy', 'Switched off'];

interface Co { key: string; name: string; docs: number; interviews: number; jds: number }
interface Jd { key: string; label: string; interviews: number; docs: number }
interface Tab { key: string; title: string; candidate: string; round: string; link: string; empty: boolean; text: string; remarks: string; docTitle: string }
interface View { key: string; name: string; linked: number; problems: string[]; docs: { docId: string; title: string; link: string }[]; rounds: string[]; tabs: Tab[] }
interface Analysis {
  company: string; round: string; candidates: { key: string; candidate: string; round: string; link: string; questions: number; remarks: string }[];
  total: number; repeatedCount: number; dropped: number; grouping: 'ai' | 'words'; model: string; generatedAt: string;
  pattern: { category: string; candidates: number; questions: number }[];
  repeated: { label: string; count: number; of: number; category: string; text: string; asked: { candidate: string; text: string }[] }[];
  byCategory: { category: string; items: { text: string; count: number; candidates: string[] }[] }[];
}

export function DrilldownsPage({ stamp }: { stamp: string }) {
  const [mode, setMode] = useState<'companies' | 'collect' | 'rsa'>('companies');
  return (
    <div>
      <div className="toolbar" style={{ marginBottom: 6 }}>
        <button className={'chip' + (mode === 'companies' ? ' on' : '')} onClick={() => setMode('companies')}>Company drill-downs</button>
        <button className={'chip' + (mode === 'collect' ? ' on' : '')} onClick={() => setMode('collect')}>Drilldown</button>
        <button className={'chip' + (mode === 'rsa' ? ' on' : '')} onClick={() => setMode('rsa')}>RSA</button>
      </div>
      {mode === 'companies' ? <Companies stamp={stamp} /> : mode === 'collect' ? <Collect stamp={stamp} /> : <RsaCalls stamp={stamp} />}
    </div>
  );
}

function Companies({ stamp }: { stamp: string }) {
  const toast = useToast();
  const [list, setList] = useState<Co[] | null>(null);
  const [q, setQ] = useState('');
  const [key, setKey] = useState('');

  useEffect(() => { api('GET', 'drilldowns').then((d) => setList(d.companies)).catch((e) => toast(e.message, true)); }, [stamp, toast]);
  const shown = useMemo(() => (list ?? []).filter((c) => !q.trim() || c.name.toLowerCase().includes(q.trim().toLowerCase())), [list, q]);
  if (!list) return <Empty>Loading…</Empty>;
  if (key) return <CompanyJds companyKey={key} onBack={() => setKey('')} />;
  return (
    <div>
      <div className="toolbar">
        <input type="search" placeholder="Search a company, e.g. Simplismart…" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
        <span className="spacer" /><span className="small muted">{shown.length} of {list.length} companies with drill-downs</span>
      </div>
      {!shown.length ? <section className="panel"><Empty icon="book">{list.length ? 'No company with this name.' : 'No drill-down document is linked yet. They appear once the “Drilldown link” column of the interview sheet is filled.'}</Empty></section> : (
        <div className="dd-companies">
          {shown.map((c) => (
            <button key={c.key} className="dd-co" onClick={() => setKey(c.key)}>
              <span className="co-logo" style={{ background: colorFor(c.name), width: 38, height: 38, fontSize: 13 }}>{initials(c.name)}</span>
              <span style={{ minWidth: 0, textAlign: 'left' }}><b>{c.name}</b><small>{c.interviews} interview{c.interviews === 1 ? '' : 's'} · {c.docs} document{c.docs === 1 ? '' : 's'}{c.jds > 1 ? ` · ${c.jds} JDs` : ''}</small></span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** A company with one JD goes straight to its drill-downs. One with several shows a JD picker first — each JD keeps its own documents. */
function CompanyJds({ companyKey, onBack }: { companyKey: string; onBack: () => void }) {
  const toast = useToast();
  const [data, setData] = useState<{ key: string; name: string; jds: Jd[] } | null>(null);
  const [jdKey, setJdKey] = useState('');

  useEffect(() => {
    api('GET', `drilldowns/${encodeURIComponent(companyKey)}/jds`).then((d) => { setData(d); if (d.jds.length === 1) setJdKey(d.jds[0].key); }).catch((e) => { toast(e.message, true); onBack(); });
  }, [companyKey]); // eslint-disable-line react-hooks/exhaustive-deps

  if (jdKey && data) return <CompanyDrills k={jdKey} company={data.name} backLabel={data.jds.length > 1 ? data.name : 'All companies'} onBack={() => (data.jds.length > 1 ? setJdKey('') : onBack())} />;
  if (!data) return <Empty>Loading…</Empty>;
  return (
    <div>
      <div className="toolbar">
        <button className="btn ghost" onClick={onBack}>← All companies</button>
        <span className="co-logo" style={{ background: colorFor(data.name), width: 32, height: 32, fontSize: 12 }}>{initials(data.name)}</span>
        <b style={{ fontSize: 17 }}>{data.name}</b>
      </div>
      <div className="small muted" style={{ margin: '4px 0 10px' }}>{data.name} has {data.jds.length} different JDs here. Pick one to see its drill-downs.</div>
      <div className="dd-companies">
        {data.jds.map((j) => (
          <button key={j.key} className="dd-co" onClick={() => setJdKey(j.key)}>
            <span className="co-logo" style={{ background: colorFor(j.label), width: 38, height: 38, fontSize: 13 }}>{initials(j.label)}</span>
            <span style={{ minWidth: 0, textAlign: 'left' }}><b>{j.label}</b><small>{j.interviews} interview{j.interviews === 1 ? '' : 's'} · {j.docs} document{j.docs === 1 ? '' : 's'}</small></span>
          </button>
        ))}
      </div>
    </div>
  );
}

function CompanyDrills({ k, company, backLabel, onBack }: { k: string; company: string; backLabel: string; onBack: () => void }) {
  const toast = useToast();
  const [v, setV] = useState<View | null>(null);
  const [round, setRound] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [read, setRead] = useState<Tab | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Analysis | null>(null);

  useEffect(() => { api('GET', `drilldowns/${encodeURIComponent(k)}`).then((d: View) => { setV(d); const r = d.rounds.includes('TR2') ? 'TR2' : d.rounds[0] ?? ''; setRound(r); setPicked(new Set(d.tabs.filter((t) => !t.empty && (!r || t.round === r)).map((t) => t.key))); }).catch((e) => { toast(e.message, true); onBack(); }); }, [k]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!v) return <Empty>Reading the drill-down documents…</Empty>;

  const pickRound = (r: string) => { setRound(r); setPicked(new Set(v.tabs.filter((t) => !t.empty && (!r || t.round === r)).map((t) => t.key))); };
  const toggle = (key: string) => setPicked((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  const shownTabs = v.tabs.filter((t) => !round || t.round === round);
  const analyse = async () => {
    setBusy(true);
    try { setResult(await api('POST', `drilldowns/${encodeURIComponent(k)}/analyse`, { tabs: [...picked] })); } catch (e: any) { toast(e.message, true); } finally { setBusy(false); }
  };
  if (result) return <Overview a={result} onBack={() => setResult(null)} />;
  return (
    <div>
      <div className="toolbar">
        <button className="btn ghost" onClick={onBack}>← {backLabel}</button>
        <span className="co-logo" style={{ background: colorFor(company), width: 32, height: 32, fontSize: 12 }}>{initials(company)}</span>
        <b style={{ fontSize: 17 }}>{company}{v.name && v.name !== company ? ` · ${v.name}` : ''}</b>
        <span className="spacer" />
        {v.docs.map((d, i) => <a key={d.docId} className="btn" href={d.link} target="_blank" rel="noreferrer"><Icon name="book" size={15} /> {v.docs.length > 1 ? `Document ${i + 1}` : 'Open document'}</a>)}
      </div>
      {v.problems.length > 0 && <div className="alert info" style={{ marginBottom: 12 }}><Icon name="clock" size={16} /><div>{v.problems[0]}</div></div>}
      {!v.tabs.length ? <section className="panel"><Empty icon="book">No readable drill-down tabs in this company’s document yet.</Empty></section> : (<>
        <div className="toolbar">
          <button className={'chip' + (!round ? ' on' : '')} onClick={() => pickRound('')}>All rounds <b>{v.tabs.length}</b></button>
          {v.rounds.map((r) => <button key={r} className={'chip' + (round === r ? ' on' : '')} onClick={() => pickRound(r)}>{r} <b>{v.tabs.filter((t) => t.round === r).length}</b></button>)}
          <span className="spacer" />
          <button className="btn primary" disabled={!picked.size || busy} onClick={analyse}><Icon name="spark" size={15} /> {busy ? 'Merging…' : `Merge ${picked.size} drill-down${picked.size === 1 ? '' : 's'}`}</button>
        </div>
        <section className="panel">
          <div className="table-wrap">
            <table>
              <thead><tr><th style={{ width: 36 }} /><th>Candidate</th><th>Round</th><th /></tr></thead>
              <tbody>
                {shownTabs.map((t) => (
                  <tr key={t.key} className="click" onClick={() => setRead(t)}>
                    <td onClick={(e) => e.stopPropagation()}><input type="checkbox" checked={picked.has(t.key)} disabled={t.empty} onChange={() => toggle(t.key)} aria-label={`Select ${t.candidate}`} /></td>
                    <td><b style={{ fontWeight: 600 }}>{t.candidate}</b>{t.empty && <span className="muted small"> · empty</span>}</td>
                    <td>{t.round || '—'}</td>
                    <td style={{ textAlign: 'right' }}><span className="small muted">Read</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
        <div className="small muted" style={{ marginTop: 8 }}>Read-only: the documents are never changed. “Merge” builds one overview from the ticked drill-downs, using only what is written in them.</div>
      </>)}
      {read && (
        <Modal onClose={() => setRead(null)}>
          <div className="crp-detail">
            <div className="crp-head"><div style={{ minWidth: 0 }}><h3 style={{ margin: 0 }}>{read.candidate}</h3><div className="muted">{v.name}{read.round ? ` · ${read.round}` : ''}</div></div></div>
            <div className="crp-links"><a className="btn" href={read.link} target="_blank" rel="noreferrer"><Icon name="book" size={15} /> Open this tab in Google Docs</a></div>
            <pre className="dd-text">{read.text || 'This tab is empty.'}</pre>
          </div>
        </Modal>
      )}
    </div>
  );
}

function asText(a: Analysis): string {
  const L: string[] = [`${a.company} — ${a.round} drill-downs`, `Based on ${a.candidates.length} drill-downs, ${a.total} questions.`, ''];
  L.push('QUESTIONS ASKED MORE THAN ONCE');
  a.repeated.forEach((r) => L.push(`- (${r.count} of ${r.of}) ${r.text}`));
  L.push('', 'FINAL QUESTION LIST');
  a.byCategory.forEach((c) => { L.push('', c.category.toUpperCase()); c.items.forEach((i) => L.push(`- ${i.text}${i.count > 1 ? ` (asked ${i.count} times)` : ''}`)); });
  return L.join('\n');
}

export function Overview({ a, onBack }: { a: Analysis; onBack: () => void }) {
  const toast = useToast();
  const max = Math.max(1, ...a.pattern.map((p) => p.candidates));
  const copy = () => navigator.clipboard.writeText(asText(a)).then(() => toast('Copied.'), () => toast('Could not copy.', true));
  return (
    <div className="dd-doc">
      <div className="toolbar dd-noprint">
        <button className="btn ghost" onClick={onBack}>← Back to the list</button><span className="spacer" />
        <button className="btn" onClick={copy}>Copy as text</button>
        <button className="btn" onClick={() => window.print()}>Print / save as PDF</button>
      </div>
      <article className="dd-page">
        <header>
          <h2>{a.company} · {a.round}</h2>
          <p className="muted">Merged from {a.candidates.length} drill-down{a.candidates.length === 1 ? '' : 's'} · {a.total} questions · {a.repeatedCount} asked more than once</p>
          <div className="dd-note"><Icon name="shield" size={15} /><span>Every question below is copied word for word from the drill-down notes. The counts are counted by the portal. The AI only helped to find which questions ask the same thing{a.grouping === 'words' ? ' (it was not reachable, so a simple word match was used)' : ''}.{a.dropped ? ` ${a.dropped} AI suggestion${a.dropped === 1 ? '' : 's'} that were not in the notes were thrown away.` : ''}</span></div>
        </header>

        <h3>1. What this round checks</h3>
        <div className="dd-bars">
          {a.pattern.map((p) => (
            <div key={p.category} className="dd-bar"><span>{p.category}</span><i><b style={{ width: `${(p.candidates / max) * 100}%` }} /></i><em>{p.candidates} of {a.candidates.length} candidates · {p.questions} question{p.questions === 1 ? '' : 's'}</em></div>
          ))}
        </div>

        <h3>2. Questions asked more than once</h3>
        {!a.repeated.length ? <p className="muted">No question was repeated across these drill-downs.</p> : a.repeated.map((r, i) => (
          <div key={i} className="dd-q rep">
            <span className="dd-count">{r.count}× <small>of {r.of}</small></span>
            <div><b>{r.text}</b><div className="small muted">{r.category}</div>
              {r.asked.length > 1 && <details><summary className="small">How it was asked</summary>{r.asked.map((x, n) => <div key={n} className="small dd-var"><b>{x.candidate}:</b> {x.text}</div>)}</details>}</div>
          </div>
        ))}

        <h3>3. Final question list</h3>
        {a.byCategory.map((c) => (
          <section key={c.category} className="dd-cat">
            <h4>{c.category}</h4>
            <ol>{c.items.map((x, i) => <li key={i}>{x.text}{x.count > 1 && <span className="dd-tag">asked {x.count} times</span>}</li>)}</ol>
          </section>
        ))}

        <h3>4. Interview flow &amp; performance, as noted</h3>
        {a.candidates.some((c) => c.remarks) ? a.candidates.filter((c) => c.remarks).map((c) => (
          <div key={c.key} className="dd-rem"><b>{c.candidate}{c.round ? ` · ${c.round}` : ''}</b><pre>{c.remarks}</pre></div>
        )) : <p className="muted">No remarks were written in these drill-downs.</p>}
        <footer className="small muted">Built {ago(a.generatedAt)} from: {a.candidates.map((c) => `${c.candidate}${c.round ? ' ' + c.round : ''}`).join(', ')}.</footer>
      </article>
    </div>
  );
}


// ------------------------------------------------------------------ add a drill-down from a call transcript
interface CRow { key: string; candidate: string; mobile: string; company: string; round: string; interviewDate: string; status: string; rejected: boolean; ddLink: string; ise: string; product: string }

function Collect({ stamp }: { stamp: string }) {
  const toast = useToast();
  const [rows, setRows] = useState<CRow[] | null>(null);
  const [ises, setIses] = useState<string[]>([]);
  const [f, setF] = useState<'todo' | 'done' | 'all'>('todo');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<CRow | null>(null);
  const load = () => api('GET', 'drilldowns/collect').then((d) => { setRows(d.rows); setIses(d.ises); }).catch((e) => toast(e.message, true));
  useEffect(() => { load(); }, [stamp]); // eslint-disable-line react-hooks/exhaustive-deps
  const view = useMemo(() => {
    const t = q.trim().toLowerCase();
    return (rows ?? []).filter((r) => (f === 'all' || (f === 'done' ? !!r.ddLink : r.rejected && !r.ddLink)) && (!t || `${r.candidate} ${r.mobile} ${r.company} ${r.round}`.toLowerCase().includes(t)));
  }, [rows, f, q]);
  if (!rows) return <Empty>Loading…</Empty>;
  const count = (fn: (r: CRow) => boolean) => rows.filter(fn).length;
  return (
    <div>
      <div className="toolbar">
        <input type="search" placeholder="Search candidate, mobile or company…" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className={'chip' + (f === 'todo' ? ' on' : '')} onClick={() => setF('todo')}>To collect <b className="tnum">{count((r) => r.rejected && !r.ddLink)}</b></button>
        <button className={'chip' + (f === 'done' ? ' on' : '')} onClick={() => setF('done')}>Has a drill-down <b className="tnum">{count((r) => !!r.ddLink)}</b></button>
        <button className={'chip' + (f === 'all' ? ' on' : '')} onClick={() => setF('all')}>All <b className="tnum">{rows.length}</b></button>
        <span className="spacer" /><span className="small muted">{ises.length ? `Companies of ${ises.join(', ')}` : 'All companies with an ISE'}</span>
      </div>
      {!view.length ? <section className="panel"><Empty icon="book">{ises.length || rows.length ? 'Nobody here right now.' : 'No ISE is linked to this account yet, so there are no companies to follow. An admin can link one under Users & access.'}</Empty></section> : (
        <section className="panel">
          <div className="table-wrap">
            <table>
              <thead><tr><th>Candidate</th><th>Company</th><th>Round</th><th>Interview</th><th>Status</th><th /></tr></thead>
              <tbody>
                {view.slice(0, 200).map((r) => (
                  <tr key={r.key}>
                    <td><b style={{ fontWeight: 600 }}>{r.candidate || '—'}</b>{r.mobile && <div className="small muted tnum" style={{ fontSize: 12, marginTop: 2 }}>{r.mobile}</div>}</td>
                    <td>{r.company}</td><td>{r.round || '—'}</td><td className="small">{r.interviewDate || '—'}</td>
                    <td className="small">{r.status || <span className="muted">—</span>}</td>
                    <td style={{ textAlign: 'right' }}>
                      <span style={{ display: 'inline-flex', gap: 6 }}>
                        {r.ddLink && <a className="btn ghost sm" href={r.ddLink} target="_blank" rel="noreferrer"><Icon name="book" size={14} /> Open</a>}
                        <button className="btn sm" onClick={() => setOpen(r)}><Icon name="plus" size={14} /> {r.ddLink ? 'Add a call with drilldown' : 'Add from call'}</button>
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {open && <TranscriptModal row={open} onClose={() => setOpen(null)} onDone={() => { setOpen(null); load(); }} />}
    </div>
  );
}

export function TranscriptModal({ row, onClose, onDone }: { row: CRow; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [transcript, setTranscript] = useState('');
  const [draft, setDraft] = useState<any>(null);
  const [text, setText] = useState('');
  const [ddBy, setDdBy] = useState('');
  const [busy, setBusy] = useState('');
  const [problem, setProblem] = useState('');
  const [made, setMade] = useState<any>(null);
  const read = async () => {
    setBusy('read'); setProblem('');
    try { const d = await api('POST', `drilldowns/collect/${encodeURIComponent(row.key)}/draft`, { transcript }); setDraft(d); setText(d.text); } catch (e: any) { setProblem(e.message); } finally { setBusy(''); }
  };
  const create = async (newDoc: boolean) => {
    setBusy('create'); setProblem('');
    try { setMade(await api('POST', `drilldowns/collect/${encodeURIComponent(row.key)}/create`, { text, newDoc, ddBy })); } catch (e: any) { setProblem(e.message); } finally { setBusy(''); }
  };
  const noEdit = /^NO_EDIT/.test(problem);
  return (
    <Modal onClose={made ? onDone : onClose}>
      <div className="crp-detail">
        <div className="crp-head"><div style={{ minWidth: 0 }}><h3 style={{ margin: 0 }}>Add a drill-down from the call</h3><div className="muted">{row.candidate} · {row.company}{row.round ? ` · ${row.round}` : ''}</div></div></div>
        {made ? (<>
          <div className="alert info" style={{ margin: '14px 0' }}><Icon name="check" size={16} /><div><b>{made.newDocument ? 'A new document was created' : 'A new tab was added'}: {made.title}</b><br />
            {made.sheet.status === 'WRITTEN' ? 'The Drilldown link in the sheet is filled in.' : `The link could not be written to the sheet yet (${made.sheet.error || made.sheet.status}). It will be retried.`}</div></div>
          <div className="crp-links"><a className="btn" href={made.url} target="_blank" rel="noreferrer"><Icon name="book" size={15} /> Open the tab</a><button className="btn ghost" onClick={onDone}>Done</button></div>
        </>) : !draft ? (<>
          <p className="small muted" style={{ marginTop: 12 }}>Paste the transcript of your call with the candidate. The questions are taken only from what is said in it. Phone numbers and emails are removed before it is read.</p>
          <textarea className="dd-area" rows={12} value={transcript} onChange={(e) => setTranscript(e.target.value)} placeholder="Paste the call transcript here…" autoFocus />
          {problem && <div className="alert bad" style={{ margin: '10px 0' }}><Icon name="x" size={16} /><div>{problem}</div></div>}
          <div className="crp-links"><button className="btn primary" disabled={transcript.trim().length < 200 || busy === 'read'} onClick={read}><Icon name="spark" size={15} /> {busy === 'read' ? 'Reading the transcript…' : 'Read the transcript'}</button></div>
        </>) : (<>
          <p className="small muted" style={{ marginTop: 12 }}>Check it and change anything that is wrong. This is what will be added as the tab <b>{draft.title}</b>.</p>
          <textarea className="dd-area" rows={16} value={text} onChange={(e) => setText(e.target.value)} />
          <div className="small muted" style={{ margin: '6px 0' }}>Lines starting with “# ” become headings and “- ” become bullets.{draft.dropped ? ` ${draft.dropped} item${draft.dropped === 1 ? '' : 's'} the AI could not back with the transcript ${draft.dropped === 1 ? 'was' : 'were'} left out.` : ''}</div>
          <details><summary className="small">Where each line came from</summary>
            {draft.evidence.map((x: any, i: number) => <div key={i} className="small dd-var"><b>{x.text}</b><br /><span className="muted">“{x.quote}”</span></div>)}</details>
          <label className="field" style={{ marginTop: 10, maxWidth: 220 }}>Drilldown by
            <select value={ddBy} onChange={(e) => setDdBy(e.target.value)}>
              <option value="">—</option>
              {DRILL_BY.map((o) => <option key={o} value={o}>{o}</option>)}
            </select>
          </label>
          {problem && <div className="alert bad" style={{ margin: '10px 0' }}><Icon name="x" size={16} /><div>{problem.replace(/^NO_EDIT:\s*/, '')}</div></div>}
          <div className="crp-links" style={{ marginTop: 12 }}>
            <button className="btn primary" disabled={busy === 'create' || text.trim().length < 20} onClick={() => create(false)}>{busy === 'create' ? 'Adding…' : 'Add as a new tab & fill the link'}</button>
            {noEdit && <button className="btn" disabled={busy === 'create'} onClick={() => create(true)}>Create a new document instead</button>}
            <button className="btn ghost" onClick={() => setDraft(null)}>Back</button>
          </div>
          <div className="small muted">
            {row.ddLink ? 'This interview already has a drill-down link. This adds another tab alongside it (the old tab is kept, untouched) and points the Drilldown link cell to this new one.'
              : 'Only a new tab is added; existing tabs are never changed. The Drilldown link cell of this interview is the only cell written (plus Completion Date & Time, if it isn’t set yet).'}
          </div>
        </>)}
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ RSA calls
const isUrl = (s?: string) => /^https?:\/\//i.test(s || '');
interface RsaRow {
  key: string; row: number; candidate: string; mobile: string; company: string; round: string;
  interviewDate: string; interviewTime: string; rsaBy: string; rsaCallRemarks: string; rsaRemarks: string; links: string;
  write: { status: string; error: string; at: string; attempts: number; possible: boolean };
}

function RsaCalls({ stamp }: { stamp: string }) {
  const toast = useToast();
  const [rows, setRows] = useState<RsaRow[] | null>(null);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<RsaRow | null>(null);
  const load = () => api('GET', 'rsa').then((d) => setRows(d.rows)).catch((e) => toast(e.message, true));
  useEffect(() => { load(); }, [stamp]); // eslint-disable-line react-hooks/exhaustive-deps
  const view = useMemo(() => {
    const t = q.trim().toLowerCase();
    return (rows ?? []).filter((r) => !t || `${r.candidate} ${r.company} ${r.mobile}`.toLowerCase().includes(t));
  }, [rows, q]);
  if (!rows) return <Empty>Loading…</Empty>;
  const done = rows.filter((r) => r.rsaBy || r.rsaCallRemarks || r.rsaRemarks || r.links).length;
  return (
    <div>
      <div className="toolbar">
        <input type="search" placeholder="Search candidate, company or mobile number…" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
        <span className="spacer" /><span className="small muted">{done} of {rows.length} with an RSA call recorded</span>
      </div>
      {!view.length ? <section className="panel"><Empty icon="book">{rows.length ? 'No match.' : 'No interview rows yet.'}</Empty></section> : (
        <section className="panel">
          <div className="table-wrap">
            <table>
              <thead><tr><th>Candidate</th><th>Company</th><th>Round</th><th>Interview</th><th>RSA call by</th><th>Call remarks</th><th /></tr></thead>
              <tbody>
                {view.slice(0, 300).map((r) => (
                  <tr key={r.key} className="click" onClick={() => setOpen(r)}>
                    <td><b style={{ fontWeight: 600 }}>{r.candidate || '—'}</b><div className="small muted">{r.mobile}</div></td>
                    <td>{r.company}</td><td>{r.round || '—'}</td>
                    <td className="small">{[r.interviewDate, r.interviewTime].filter(Boolean).join(', ') || '—'}</td>
                    <td className="small">{r.rsaBy || <span className="muted">—</span>}</td>
                    <td className="small">{r.rsaCallRemarks || <span className="muted">—</span>}</td>
                    <td style={{ textAlign: 'right' }}><span className="small muted">Edit</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {view.length > 300 && <div className="small muted" style={{ marginTop: 8 }}>Showing the latest 300 of {view.length}. Search to narrow it down.</div>}
        </section>
      )}
      {open && <RsaModal row={open} onClose={() => setOpen(null)} onSaved={load} />}
    </div>
  );
}

function RsaModal({ row, onClose, onSaved }: { row: RsaRow; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [form, setForm] = useState({ rsaBy: row.rsaBy, rsaCallRemarks: row.rsaCallRemarks, rsaRemarks: row.rsaRemarks, links: row.links });
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: any) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const changed = (Object.keys(form) as (keyof typeof form)[]).filter((k) => (form[k] ?? '') !== (row[k] ?? ''));
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!changed.length) return;
    setBusy(true);
    try {
      const body: Record<string, string> = {}; changed.forEach((k) => { body[k] = form[k] ?? ''; });
      const r = await api('POST', `rsa/${encodeURIComponent(row.key)}/submit`, body);
      const w = r.write;
      toast(w?.write_status === 'WRITTEN' ? `Updated in the sheet (row ${row.row})` : w?.write_status === 'PENDING' ? 'Saved — it will be written to the sheet as soon as access allows' : `Saved, but not written: ${w?.write_error}`, w?.write_status === 'FAILED');
      onSaved(); onClose();
    } catch (err: any) { toast(err.message, true); } finally { setBusy(false); }
  };
  return (
    <Modal onClose={onClose}>
      <div className="crp-detail">
        <div className="crp-head"><div style={{ minWidth: 0 }}><h3 style={{ margin: 0 }}>{row.candidate || 'Candidate'}</h3><div className="muted">{[row.company, row.round, row.mobile].filter(Boolean).join(' · ')}</div></div></div>
        <form onSubmit={submit}>
          <div className="pm-grid">
            <label className="field">RSA call by
              <select value={form.rsaBy} onChange={set('rsaBy')}>
                <option value="">—</option>
                {form.rsaBy && !RSA_BY.includes(form.rsaBy) && <option value={form.rsaBy}>{form.rsaBy}</option>}
                {RSA_BY.map((o) => <option key={o} value={o}>{o}</option>)}
              </select>
            </label>
            <label className="field">Call remarks on RSA
              <select value={form.rsaCallRemarks} onChange={set('rsaCallRemarks')}>
                <option value="">—</option>
                {form.rsaCallRemarks && !CALL_REMARKS.includes(form.rsaCallRemarks) && <option value={form.rsaCallRemarks}>{form.rsaCallRemarks}</option>}
                {CALL_REMARKS.map((o) => <option key={o} value={o}>{o}</option>)}
              </select>
            </label>
            <label className="field full">RSA remarks
              <textarea rows={3} value={form.rsaRemarks} onChange={set('rsaRemarks')} /></label>
            <label className="field full">Links
              <span className="pm-row">
                <input type="text" value={form.links} onChange={set('links')} placeholder="https://…" />
                {isUrl(form.links.trim()) && <a className="btn ghost" href={form.links.trim()} target="_blank" rel="noreferrer">Open ↗</a>}
              </span>
            </label>
          </div>
          <div className="crp-links" style={{ marginTop: 12 }}>
            <button className="btn primary" disabled={!changed.length || busy}>{busy ? 'Updating…' : 'Update the sheet'}</button>
            <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          </div>
        </form>
      </div>
    </Modal>
  );
}
