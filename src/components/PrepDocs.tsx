'use client';
/** Prep documents: tick past drill-downs of a company → the portal writes a preparation document as a Google Doc. */
import { useEffect, useState } from 'react';
import { api, fmtDateTime } from '@/lib/client';
import { Icon } from './icons';
import { useToast } from './ui';

interface Saved { canDelete?: boolean; id: string; company: string; candidate: string; round: string; sources: string[]; model: string; createdBy: string; createdAt: string; docUrl: string; shared: string }
interface Doc extends Saved { docError?: string }
interface Options {
  company: string; linked: number; problems: string[]; aiReady: boolean; saved: Saved[];
  docs: { docId: string; title: string; link: string; tabs: { key: string; title: string; empty: boolean }[] }[];
}

const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** The state of the "Prep document" tab; it lives in the window so switching tabs loses nothing. */
export function usePrepDoc(rowKey: string, active: boolean, onMade: (url: string) => void, onDeleted: (url: string) => void) {
  const toast = useToast();
  const [res, setRes] = useState<Options | null>(null);
  const [error, setError] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<Doc | null>(null);
  const base = `prep/${encodeURIComponent(rowKey)}`;

  useEffect(() => {
    if (!active || res || error) return;
    api('GET', `${base}/drilldowns`).then(setRes).catch((e) => setError(e.message));
  }, [active, res, error, base]);

  function done(d: Doc) {
    setMade(d);
    setRes((r) => (r ? { ...r, saved: [d, ...r.saved.filter((x) => x.id !== d.id)] } : r));
    if (d.docUrl) { toast('Prep document created'); onMade(d.docUrl); }
    else toast(d.docError ?? 'The document was written, but the Google Doc could not be created.', true);
  }
  async function generate() {
    setBusy(true);
    try { done(await api('POST', `${base}/generate`, { tabs: picked })); } catch (e: any) { toast(e.message, true); }
    setBusy(false);
  }
  /** For a document whose Google Doc could not be created the first time. */
  async function publish(id: string) {
    setBusy(true);
    try { done(await api('POST', `prepdocs/${id}/googledoc`)); } catch (e: any) { toast(e.message, true); }
    setBusy(false);
  }
  /** Asks first: the Google Doc goes to the Drive bin, and a link already saved in the sheet stops working. */
  async function remove(x: Saved) {
    if (!confirm(`Delete this prep document?\n\nIts Google Doc moves to your Drive bin. If its link is already saved in the sheet, that link will stop working.`)) return;
    try {
      await api('DELETE', `prepdocs/${x.id}`);
      setRes((r) => (r ? { ...r, saved: r.saved.filter((s) => s.id !== x.id) } : r));
      setMade((m) => (m?.id === x.id ? null : m));
      if (x.docUrl) onDeleted(x.docUrl);
      toast('Prep document deleted');
    } catch (e: any) { toast(e.message, true); }
  }
  return {
    res, error, picked, busy, made, generate, publish, remove, setPicked,
    retry: () => setError(''),
    toggle: (key: string) => setPicked((p) => (p.includes(key) ? p.filter((k) => k !== key) : [...p, key])),
  };
}

const WHO: Record<string, string> = {
  domain: 'Only your organisation can open it',
  private: 'Not shared: open it and use Share',
};

export function PrepDocPicker({ doc, round, onUse }: { doc: ReturnType<typeof usePrepDoc>; round: string; onUse: (url: string) => void }) {
  const [find, setFind] = useState('');
  const { res, error, picked, busy } = doc;
  if (busy) return <div className="pm-wait"><span className="pm-spinner" aria-hidden /><b>Writing the prep document…</b><span className="muted small">Reading the interviews you picked.</span></div>;
  if (error) return <div className="pm-wait"><span>{error}</span><button type="button" className="btn ghost" onClick={doc.retry}>Try again</button></div>;
  if (!res) return <div className="pm-wait"><span className="pm-spinner" aria-hidden /><span className="muted">Finding past interviews…</span></div>;

  // interviews of the upcoming round first
  const sameRound = (title: string) => !!plain(round) && plain(title).includes(plain(round));
  const all = res.docs.flatMap((d) => d.tabs)
    .filter((t) => !t.empty && (!find || plain(t.title).includes(plain(find))))
    .sort((a, b) => Number(sameRound(b.title)) - Number(sameRound(a.title)));
  const allPicked = all.length > 0 && all.every((t) => picked.includes(t.key));
  const selectAll = () => doc.setPicked(allPicked ? picked.filter((k) => !all.some((t) => t.key === k)) : Array.from(new Set([...picked, ...all.map((t) => t.key)])).slice(0, 15));

  return (
    <>
      {res.saved.length > 0 && (
        <section className="pm-saved">
          <h4>Already made for {res.company}</h4>
          {res.saved.slice(0, 3).map((x) => (
            <div key={x.id} className="pm-saved-item">
              <span><b>{x.round || 'Prep document'}</b> <span className="muted small">{fmtDateTime(x.createdAt)}{WHO[x.shared] ? ` · ${WHO[x.shared]}` : ''}</span></span>
              {x.docUrl ? (<>
                <a className="btn ghost sm" href={x.docUrl} target="_blank" rel="noreferrer">Open ↗</a>
                <button type="button" className="btn sm" onClick={() => onUse(x.docUrl)}>Use this</button>
              </>) : <button type="button" className="btn sm" onClick={() => doc.publish(x.id)}>Create Google Doc</button>}
              {x.canDelete && <button type="button" className="btn ghost sm pm-del" title="Delete this prep document" aria-label="Delete this prep document" onClick={() => doc.remove(x)}><Icon name="trash" size={14} /></button>}
            </div>))}
        </section>
      )}
      {res.problems.map((p) => <div key={p} className="alert warn"><div>{p}</div></div>)}
      {!res.aiReady && <div className="alert warn"><div>The AI key is not set on the server yet (GEMINI_API_KEY).</div></div>}
      {!res.linked ? <div className="pm-wait"><span className="muted">No drill-down document is linked for {res.company} in the sheet yet.</span></div> : res.docs.length > 0 && (
        <section>
          <h4>Past interviews at {res.company}</h4>
          <div className="pm-row">
            <input type="search" placeholder="Search a name or round…" value={find} onChange={(e) => setFind(e.target.value)} aria-label="Search past interviews" />
            <button type="button" className="btn ghost" disabled={!all.length} onClick={selectAll}>{allPicked ? 'Clear' : 'Select all'}</button>
          </div>
          <div className="pm-picks">
            {all.map((t) => (
              <label key={t.key} className={'pm-pick' + (picked.includes(t.key) ? ' on' : '')}>
                <input type="checkbox" checked={picked.includes(t.key)} onChange={() => doc.toggle(t.key)} />
                <span>{t.title}</span>
                {sameRound(t.title) && <em>same round</em>}
              </label>))}
            {!all.length && <div className="pm-pick muted">Nothing matches.</div>}
          </div>
          <div className="small muted">Source: {res.docs.map((d, i) => <span key={d.docId}>{i > 0 && ', '}<a href={d.link} target="_blank" rel="noreferrer">{d.title} ↗</a></span>)}</div>
        </section>
      )}
    </>
  );
}
