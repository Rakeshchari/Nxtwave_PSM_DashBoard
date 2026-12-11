'use client';
/** Prep documents: tick past drill-downs of a company → the portal writes a preparation document everyone can read. */
import { useEffect, useState } from 'react';
import { api, fmtDateTime } from '@/lib/client';
import { Icon } from './icons';
import { useToast } from './ui';

interface Saved { id: string; company: string; candidate: string; round: string; sources: string[]; model: string; createdBy: string; createdAt: string; docUrl: string; shared: string }
interface Doc extends Saved { docError?: string }
interface Options {
  company: string; linked: number; problems: string[]; aiReady: boolean; saved: Saved[];
  docs: { docId: string; title: string; link: string; tabs: { key: string; title: string; empty: boolean }[] }[];
}

const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

export function PrepDocBuilder({ rowKey, round, onLink }: { rowKey: string; round: string; onLink: (url: string) => void }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [res, setRes] = useState<Options | null>(null);
  const [error, setError] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [find, setFind] = useState('');
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<Doc | null>(null);
  const base = `prep/${encodeURIComponent(rowKey)}`;

  useEffect(() => {
    if (!open || res) return;
    setError('');
    api('GET', `${base}/drilldowns`).then(setRes).catch((e) => setError(e.message));
  }, [open, res, base]);

  async function generate() {
    setBusy(true);
    try {
      const d: Doc = await api('POST', `${base}/generate`, { tabs: picked });
      setMade(d);
      if (d.docUrl) { onLink(d.docUrl); toast('Prep document created and its link added — now click “Update the sheet”'); }
      else toast(d.docError ?? 'The document was written, but the Google Doc could not be created.', true);
    } catch (e: any) { toast(e.message, true); }
    setBusy(false);
  }
  const toggle = (key: string) => setPicked((p) => (p.includes(key) ? p.filter((k) => k !== key) : [...p, key]));
  // tabs of the upcoming round first
  const sameRound = (title: string) => !!plain(round) && plain(title).includes(plain(round));

  return (
    <div className="pdoc">
      <button type="button" className="btn ghost" aria-expanded={open} onClick={() => setOpen(!open)}><Icon name="book" size={15} /> Create prep document</button>
      {open && (
        <div className="pdoc-body">
          {made && <DocLink key={made.id} doc={made} onLink={onLink} />}
          {!res && !error && <div className="small muted">Reading the drill-down documents…</div>}
          {error && <div className="alert bad"><div>{error}</div></div>}
          {res && (<>
            {res.saved.some((x) => x.id !== made?.id) && (<>
              <div className="small muted">Already made for {res.company}:</div>
              {res.saved.filter((x) => x.id !== made?.id).slice(0, 3).map((x) => <DocLink key={x.id} doc={x} onLink={onLink} />)}
            </>)}
            {res.problems.map((p) => <div key={p} className="alert warn"><div>{p}</div></div>)}
            {!res.linked && <div className="small muted">No drill-down document is linked for {res.company} in the sheet yet.</div>}
            {res.docs.length > 0 && (<>
              <div className="small"><b>Tick the past drill-downs of {res.company} to use</b></div>
              <input type="search" placeholder="Filter, e.g. TR1 or a name…" value={find} onChange={(e) => setFind(e.target.value)} aria-label="Filter drill-downs" />
              <div className="pdoc-list">
                {res.docs.map((d) => (
                  <div key={d.docId}>
                    <div className="small muted pdoc-doc">{d.title} · <a href={d.link} target="_blank" rel="noreferrer">open ↗</a></div>
                    {d.tabs.filter((t) => !find || plain(t.title).includes(plain(find)))
                      .sort((a, b) => Number(sameRound(b.title)) - Number(sameRound(a.title)))
                      .map((t) => (
                        <label key={t.key} className={'pdoc-tab' + (t.empty ? ' muted' : '')}>
                          <input type="checkbox" checked={picked.includes(t.key)} disabled={t.empty} onChange={() => toggle(t.key)} />
                          <span>{t.title}{t.empty ? ' (empty)' : ''}</span>
                        </label>))}
                  </div>))}
              </div>
              {!res.aiReady && <div className="alert warn"><div>The AI key is not set on the server yet (GEMINI_API_KEY).</div></div>}
              <div><button type="button" className="btn" disabled={busy || !picked.length || !res.aiReady} onClick={generate}>
                {busy ? 'Writing… this can take a minute' : `Generate prep document${picked.length ? ` (${picked.length} selected)` : ''}`}</button></div>
            </>)}
          </>)}
        </div>
      )}
    </div>
  );
}

const WHO: Record<string, string> = {
  domain: 'Only people in your organisation can open it (Google did not allow a public link).',
  private: 'Google did not allow sharing it. Open it and use Share.',
};

/** One prep document: open it, or put its link into the "Prep document" field. */
function DocLink({ doc: given, onLink }: { doc: Doc; onLink: (url: string) => void }) {
  const toast = useToast();
  const [doc, setDoc] = useState(given);
  const [busy, setBusy] = useState(false);
  async function create() {
    setBusy(true);
    try { const d: Doc = await api('POST', `prepdocs/${doc.id}/googledoc`); setDoc(d); onLink(d.docUrl); }
    catch (e: any) { setDoc({ ...doc, docError: e.message }); toast(e.message, true); }
    setBusy(false);
  }
  return (
    <div className="pdoc-item">
      <div className="pdoc-item-text">
        <b>{[doc.company, doc.round].filter(Boolean).join(' · ')}</b>
        <span className="small muted">{fmtDateTime(doc.createdAt)}</span>
        {WHO[doc.shared] && <span className="small muted">{WHO[doc.shared]}</span>}
        {!doc.docUrl && doc.docError && <span className="small warn-text">{doc.docError}</span>}
      </div>
      {doc.docUrl ? (
        <div className="pdoc-item-btns">
          <button type="button" className="btn ghost sm" onClick={() => { onLink(doc.docUrl); toast('Link added — click “Update the sheet”'); }}>Use link</button>
          <a className="btn sm" href={doc.docUrl} target="_blank" rel="noreferrer">Open ↗</a>
        </div>
      ) : <button type="button" className="btn sm" disabled={busy} onClick={create}>{busy ? 'Creating…' : 'Create Google Doc'}</button>}
    </div>
  );
}

interface PromptInfo { prompt: string; custom: boolean; updatedAt: string; aiReady: boolean }

/** Admin: the instructions the AI follows when writing a prep document. */
export function PrepPromptPanel() {
  const toast = useToast();
  const [res, setRes] = useState<PromptInfo | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const fill = (r: PromptInfo) => { setRes(r); setText(r.prompt); };
  useEffect(() => { api('GET', 'admin/prep-prompt').then(fill).catch((e) => toast(e.message, true)); }, [toast]);
  if (!res) return null;
  async function save(prompt: string) {
    setBusy(true);
    try { fill(await api('PUT', 'admin/prep-prompt', { prompt })); toast(prompt ? 'Prompt saved' : 'Back to the default prompt'); } catch (e: any) { toast(e.message, true); }
    setBusy(false);
  }
  return (
    <div className="panel pad" style={{ marginTop: 16 }}>
      <h2>Prep document prompt</h2>
      <p className="small">Paste your prompt here. Every prep document is written by following it. To give a reference document, paste its text below your prompt and say “Use this only as an example of the format”. The company, round and the ticked drill-downs are added automatically.
        {' '}<span className="muted">{res.custom ? `Your prompt, saved ${res.updatedAt}.` : 'Showing the default prompt.'}</span></p>
      {!res.aiReady && <div className="alert warn"><div>No AI key on the server yet. Add <span className="code">GEMINI_API_KEY</span> (and, as backup, <span className="code">MISTRAL_API_KEY</span>) to the server settings and restart.</div></div>}
      <textarea rows={14} style={{ width: '100%' }} value={text} onChange={(e) => setText(e.target.value)} aria-label="Prep document prompt" />
      <div className="toolbar" style={{ marginTop: 10 }}>
        <button className="btn" disabled={busy || !text.trim() || text === res.prompt} onClick={() => save(text)}>Save prompt</button>
        {res.custom && <button className="btn ghost" disabled={busy} onClick={() => { if (confirm('Replace your prompt with the default one?')) save(''); }}>Use the default</button>}
      </div>
    </div>
  );
}
