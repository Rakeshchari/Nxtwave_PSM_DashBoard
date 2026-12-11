'use client';
/** A pool candidate's assessment details (from the assignment sheet) + free-text tags the owning mentor edits. */
import { useEffect, useState } from 'react';
import { api, fmtDateTime, showMobile } from '@/lib/client';
import { Empty, Modal, Pill, useToast } from './ui';

const isUrl = (s?: string) => /^https?:\/\//i.test(s || '');
const SKILL_LABEL: Record<string, string> = { dsa: 'DSA', frontend: 'Frontend', software: 'Software', backend: 'Backend' };
const SKILL_ORDER = ['dsa', 'frontend', 'software', 'backend'];

function Link({ href, label }: { href?: string; label: string }) {
  return isUrl(href) ? <a className="btn ghost sm" href={href} target="_blank" rel="noreferrer">{label}</a> : null;
}
const val = (v?: string) => (v ? v : <span className="muted">—</span>);
const tone = (s?: string) => (/^(clear|pass|selected|yes|cleared)/i.test(s || '') ? 'Selected' : /(not|fail|reject|no)/i.test(s || '') ? 'Rejected' : undefined);

/**
 * The details + tags of one candidate. `source` is the API path: `pool/<id>` or `pool/mobile/<mobile>`.
 * compact = no name header (used inside the company-history window, which has its own).
 * If the candidate is not in the caller's pool the server refuses; then nothing is shown (onMissing is called).
 */
export function CandidateInfo({ source, knownTags = [], onTags, compact, onMissing }: {
  source: string; knownTags?: string[]; onTags?: (id: number, tags: string[]) => void; compact?: boolean; onMissing?: (msg: string) => void;
}) {
  const toast = useToast();
  const [c, setC] = useState<any>(null);
  const [tags, setTags] = useState<string[]>([]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [missing, setMissing] = useState('');
  useEffect(() => {
    setC(null); setMissing('');
    api('GET', source).then((r) => { setC(r.candidate); setTags(r.candidate.tags); }).catch((e) => { setMissing(e.message); onMissing?.(e.message); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source]);

  async function save(next: string[]) {
    setBusy(true);
    try { const r = await api('PATCH', `pool/${c.id}`, { action: 'tags', tags: next }); setTags(r.tags); onTags?.(c.id, r.tags); }
    catch (e: any) { toast(e.message, true); }
    setBusy(false);
  }
  function add(raw: string) {
    const parts = raw.split(',').map((t) => t.trim()).filter(Boolean);
    if (!parts.length) return;
    setDraft('');
    save([...tags, ...parts.filter((p) => !tags.some((t) => t.toLowerCase() === p.toLowerCase()))]);
  }

  if (missing) return compact ? <div className="small muted">No assessment details or tags: {missing}</div> : null;
  if (!c) return <Empty>Loading…</Empty>;
  const d = c.details ?? {};
  const buckets = ['A', 'B', 'C'].filter((b) => d.buckets?.[b]);
  const skills = SKILL_ORDER.filter((s) => d.skills?.[s]);
  const dsa = d.skills?.dsa;
  const suggestions = knownTags.filter((t) => !tags.some((x) => x.toLowerCase() === t.toLowerCase())).slice(0, 12);
  const hasAny = !!c.detailsAt;
  const listId = 'known-tags-' + c.id;

  return (
    <>
      {!compact && (
        <div className="task-head">
          <div>
            <h2 style={{ margin: 0 }}>{c.name}</h2>
            <div className="muted small">{[showMobile(c.mobile), c.email, c.psmName && `PSM ${c.psmName}`, d.yog && `YOG ${d.yog}`, d.uid && `UID ${d.uid}`].filter(Boolean).join(' · ')}</div>
          </div>
          {d.oldAssessment ? <Pill label={d.oldAssessment} kind="InProgress" /> : null}
        </div>
      )}
      <section className="cd-section">
        <h4>Tags <span className="muted" style={{ textTransform: 'none', letterSpacing: 0 }}>— your own, type anything</span></h4>
        <div className="tags">
          {tags.map((t) => (
            <span key={t} className="tag editable">{t}
              <button aria-label={`Remove tag ${t}`} disabled={busy} onClick={() => save(tags.filter((x) => x !== t))}>×</button></span>
          ))}
          <input className="tag-input" list={listId} value={draft} placeholder={tags.length ? 'Add a tag…' : 'Add a tag, e.g. p0, hold, strong DSA…'} maxLength={40}
            onChange={(e) => setDraft(e.target.value)} onBlur={() => add(draft)}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add(draft); } }} />
          <datalist id={listId}>{suggestions.map((t) => <option key={t} value={t} />)}</datalist>
        </div>
        <div className="small muted">Press Enter to add. Saved immediately; only you (and admins) can change them.</div>
      </section>

      <Resume id={c.id} initial={c.resume ?? { url: d.resume ?? '' }} />

      {!hasAny ? (
        <section className="cd-section"><Empty icon="inbox">No assessment details for this candidate yet. An admin loads them with <b>Import now</b> in Settings &amp; imports (the assigned-candidates sheet must have this mobile number).</Empty></section>
      ) : (
        <>
          <section className="cd-section">
            <h4>Profile</h4>
            <div className="cd-grid">
              <div><span>Old assessment check</span><b>{val(d.oldAssessment)}</b></div>
              <div><span>DSA offline</span><b>{val(d.dsaOffline)}</b></div>
              <div><span>Active pool</span><b>{val(d.activePool)}</b></div>
              <div><span>Tech stack</span><b>{val(d.techStack)}</b></div>
            </div>
          </section>

          {dsa && (
            <section className="cd-section">
              <h4>DSA</h4>
              <div className="cd-grid cd-featured">
                <div><span>Verdict band</span><b>{val(dsa.verdict)}</b></div>
                <div><span>Clearance status</span>{dsa.clearance ? <Pill label={dsa.clearance} kind={tone(dsa.clearance)} /> : <b>—</b>}</div>
                <div><span>DSA level</span><b>{val(dsa.level)}</b></div>
                <div><span>Overall score</span><b>{val(dsa.overall)}</b></div>
                <div><span>Recording</span>{isUrl(dsa.recording) ? <Link href={dsa.recording} label="Watch" /> : <b>—</b>}</div>
              </div>
            </section>
          )}

          {buckets.length > 0 && (
            <section className="cd-section">
              <h4>Buckets</h4>
              <div className="table-wrap"><table>
                <thead><tr><th>Bucket</th><th>TR 1 score</th><th>TR 1 status</th><th>TR 2 score</th><th>TR 2 status</th></tr></thead>
                <tbody>{buckets.map((b) => {
                  const t1 = d.buckets[b].tr1 ?? {}, t2 = d.buckets[b].tr2 ?? {};
                  const cell = (r: any) => (r.status ? <Pill label={r.status} kind={tone(r.status)} /> : <span className="muted">—</span>);
                  const rec = (r: any) => (isUrl(r.recording) ? <> <a className="small" href={r.recording} target="_blank" rel="noreferrer">recording</a></> : null);
                  return (
                    <tr key={b}><td><b>Bucket {b}</b></td><td className="num">{val(t1.score)}</td><td>{cell(t1)}{rec(t1)}</td>
                      <td className="num">{val(t2.score)}</td><td>{cell(t2)}{rec(t2)}</td></tr>);
                })}</tbody>
              </table></div>
            </section>
          )}

          {skills.filter((s) => s !== 'dsa').length > 0 && (
            <section className="cd-section">
              <h4>Other skill assessments</h4>
              <div className="table-wrap"><table>
                <thead><tr><th>Skill</th><th>Verdict band</th><th>Clearance</th><th>Level</th><th>Score</th><th></th></tr></thead>
                <tbody>{skills.filter((s) => s !== 'dsa').map((s) => {
                  const k = d.skills[s];
                  return (
                    <tr key={s}><td><b>{SKILL_LABEL[s]}</b></td><td>{val(k.verdict)}</td>
                      <td>{k.clearance ? <Pill label={k.clearance} kind={tone(k.clearance)} /> : <span className="muted">—</span>}</td>
                      <td>{val(k.level)}</td><td className="num">{val(k.overall)}</td><td>{isUrl(k.recording) ? <a className="small" href={k.recording} target="_blank" rel="noreferrer">recording</a> : null}</td></tr>);
                })}</tbody>
              </table></div>
            </section>
          )}
          <div className="small muted">From the assigned-candidates sheet · refreshed {fmtDateTime(c.detailsAt)}. Tags and notes are never overwritten by a refresh.</div>
        </>
      )}
    </>
  );
}

/** Open the resume, or replace it with a new link (portal only — the sheet is not changed). */
function Resume({ id, initial }: { id: number; initial: { url: string; previousUrl?: string; by?: string; at?: string } }) {
  const toast = useToast();
  const [r, setR] = useState(initial);
  const [editing, setEditing] = useState(false);
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try { const res = await api('PATCH', `pool/${id}`, { action: 'resume', url: url.trim() }); setR(res.resume); setEditing(false); setUrl(''); toast('Resume updated.'); }
    catch (err: any) { toast(err.message, true); }
    setBusy(false);
  }
  return (
    <section className="cd-section">
      <h4>Resume</h4>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        {isUrl(r.url) ? <Link href={r.url} label="Open resume" /> : <span className="muted small">{r.url || 'No resume yet.'}</span>}
        {!editing && <button type="button" className="btn ghost sm" onClick={() => setEditing(true)}>{r.url ? 'Replace resume' : 'Add resume'}</button>}
        {isUrl(r.previousUrl) && <Link href={r.previousUrl} label="Previous resume" />}
      </div>
      {editing && (
        <form onSubmit={save} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
          <input type="url" required autoFocus style={{ flex: '1 1 260px' }} placeholder="Paste the new resume link (Google Drive…)" value={url} onChange={(e) => setUrl(e.target.value)} />
          <button className="btn sm" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
          <button type="button" className="btn ghost sm" onClick={() => setEditing(false)}>Cancel</button>
        </form>
      )}
      {r.at && <div className="small muted" style={{ marginTop: 6 }}>Replaced {fmtDateTime(r.at)} by {r.by}. Make sure the link is shared so others can open it.</div>}
    </section>
  );
}

export function CandidateDetailsModal({ id, knownTags, onClose, onTags }: {
  id: number; name?: string; knownTags: string[]; onClose: () => void; onTags: (id: number, tags: string[]) => void;
}) {
  const toast = useToast();
  return (
    <Modal onClose={onClose}>
      <CandidateInfo source={`pool/${id}`} knownTags={knownTags} onTags={onTags} onMissing={(m) => { toast(m, true); onClose(); }} />
    </Modal>
  );
}
