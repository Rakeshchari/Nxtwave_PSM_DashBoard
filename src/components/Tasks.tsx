'use client';
/**
 * Phase 2 — shortlisting tasks from the "Edge Team PC || PSM Task Coordination" sheet.
 * List (cards) + one task window where the PSM fills Input / Output / Logic / Delivered and clicks
 * "Update the sheet". All access checks happen on the server.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, fmtDateTime } from '@/lib/client';
import { Icon } from './icons';
import { Avatar, Empty, Modal, Pill, useToast } from './ui';

type Task = any;
const STATUS: Record<string, [string, string]> = {
  OVERDUE: ['Overdue', 'Rejected'], DUE_SOON: ['Due soon', 'OnHold'], OPEN: ['Open', 'InProgress'], DELIVERED: ['Delivered', 'Selected'],
};
const isUrl = (s: string) => /^https?:\/\//i.test(s || '');

function dueText(ms: number | null, status: string) {
  if (!ms) return '';
  const diff = ms - Date.now();
  const abs = Math.abs(diff), h = Math.round(abs / 3600_000), d = Math.round(abs / 86_400_000);
  const span = abs < 3600_000 ? `${Math.max(1, Math.round(abs / 60_000))} min` : abs < 48 * 3600_000 ? `${h} h` : `${d} days`;
  if (status === 'DELIVERED') return '';
  return diff >= 0 ? `in ${span}` : `${span} overdue`;
}
const nowLocal = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 16); // IST, for <input type=datetime-local>
const toLocal = (s: string) => { const m = (s || '').match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/); return m ? `${m[1]}T${m[2]}` : ''; };

export function Tasks({ scopeAs, adminView, stamp, onChanged, openKey, setOpenKey }: {
  scopeAs: string; adminView: boolean; stamp: string; onChanged: () => void; openKey: string | null; setOpenKey: (k: string | null) => void;
}) {
  const toast = useToast();
  const [res, setRes] = useState<any>(null);
  const [filter, setFilter] = useState<'active' | 'OVERDUE' | 'DELIVERED' | 'all'>('active');
  const [q, setQ] = useState('');
  const [doneBusy, setDoneBusy] = useState('');
  const load = useCallback(() => {
    api('GET', `tasks${scopeAs ? `?viewAs=${encodeURIComponent(scopeAs)}` : ''}`).then(setRes).catch((e) => toast(e.message, true));
  }, [scopeAs, toast]);
  useEffect(() => { load(); }, [load, stamp]);

  /** For a task someone else finished shortlisting: mark Delivered right now, no form required. */
  async function markDone(t: Task) {
    if (!window.confirm(`Mark "${t.company || t.jobId}" as delivered now?\n\nUse this when someone else finished the shortlisting for you. Input, Output and Logic are left as they are — fill them in later if you want.`)) return;
    setDoneBusy(t.key);
    try { await api('POST', `tasks/${encodeURIComponent(t.key)}/done`); toast('Marked delivered.'); load(); onChanged(); }
    catch (e: any) { toast(e.message, true); }
    setDoneBusy('');
  }

  const tasks: Task[] = res?.tasks ?? [];
  const counts = useMemo(() => {
    const c = { open: 0, dueSoon: 0, overdue: 0, delivered: 0 };
    tasks.forEach((t) => { if (t.status === 'DELIVERED') c.delivered++; else { c.open++; if (t.status === 'OVERDUE') c.overdue++; if (t.status === 'DUE_SOON') c.dueSoon++; } });
    return c;
  }, [tasks]);
  const term = q.trim().toLowerCase();
  const order: Record<string, number> = { OVERDUE: 0, DUE_SOON: 1, OPEN: 2, DELIVERED: 3 };
  const shown = tasks
    .filter((t) => filter === 'all' || (filter === 'active' ? t.status !== 'DELIVERED' : t.status === filter))
    .filter((t) => !term || [t.company, t.tech, t.product, t.jobId, t.psmName, t.remarks, t.pc, t.crm].join(' ').toLowerCase().includes(term))
    // work still to do first (most urgent deadline first); delivered ones after it, the most recently delivered at the top
    .sort((a, b) => order[a.status] - order[b.status]
      || (a.status === 'DELIVERED' ? (b.deliveredMs ?? b.deadlineMs ?? 0) - (a.deliveredMs ?? a.deadlineMs ?? 0) : (a.deadlineMs ?? 9e15) - (b.deadlineMs ?? 9e15)));

  if (!res) return <Empty>Loading…</Empty>;
  const sheet = res.sheet;
  return (
    <>
      {!sheet.configured && (
        <div className="alert warn"><Icon name="sheet" size={18} /><div>
          <b>The PSM task sheet is not connected yet.</b>{' '}
          {adminView ? <>Paste the “Edge Team PC || PSM Task Coordination” link in <b>Settings &amp; imports</b>.</> : 'Ask an admin to connect it.'}
        </div></div>
      )}
      {sheet.configured && !sheet.canWrite && (
        <div className="alert info"><Icon name="clock" size={18} /><div>
          <b>Updates are saved here and wait for sheet access.</b>{' '}
          {adminView ? <>Connect a Google account that can edit the task sheet in <b>Settings &amp; imports</b>.</> : 'An admin needs to connect a Google account that can edit the task sheet.'}
          {' '}Every waiting update is then written to the sheet automatically.
        </div></div>
      )}
      {sheet.lastError && adminView && <div className="alert bad"><Icon name="x" size={18} /><div><b>Task sheet problem:</b> {sheet.lastError}</div></div>}

      <div className="grid kpis four">
        {([['Open', counts.open, 'target', 'tone-info', 'active'], ['Due within 12 h', counts.dueSoon, 'clock', 'tone-warn', 'active'],
          ['Overdue', counts.overdue, 'x', 'tone-bad', 'OVERDUE'], ['Delivered', counts.delivered, 'check', 'tone-good', 'DELIVERED']] as const).map(([l, n, ic, tone, f]) => (
          <button key={l} className={'panel kpi ' + tone} onClick={() => setFilter(f as any)}>
            <div className="ico"><Icon name={ic} size={17} /></div><div className="num">{n}</div><div className="lbl">{l}</div>
          </button>
        ))}
      </div>

      <div className="toolbar mt">
        <div className="seg">
          {([['active', 'To do'], ['OVERDUE', 'Overdue'], ['DELIVERED', 'Delivered'], ['all', 'All']] as const).map(([k, l]) => (
            <button key={k} className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>{l}</button>
          ))}
        </div>
        <input type="search" placeholder="Search company, tech stack, PSM…" value={q} onChange={(e) => setQ(e.target.value)} />
        {sheet.link && <a className="btn ghost" href={sheet.link} target="_blank" rel="noreferrer"><Icon name="sheet" size={16} /> Open task sheet</a>}
      </div>

      {shown.length ? (
        <div className="task-grid">
          {shown.map((t) => <TaskCard key={t.key} t={t} adminView={adminView} onOpen={() => setOpenKey(t.key)} onDone={() => markDone(t)} doneBusy={doneBusy === t.key} />)}
        </div>
      ) : (
        <section className="panel"><Empty icon="target">{tasks.length ? 'No tasks match.' : adminView ? 'No tasks in the sheet yet.' : 'No shortlisting tasks assigned to you yet. When an ISE picks your name in the task sheet, it shows up here.'}</Empty></section>
      )}
      {openKey && <TaskModal taskKey={openKey} onClose={() => setOpenKey(null)} onSaved={() => { load(); onChanged(); }} />}
    </>
  );
}

function LinkButtons({ t }: { t: Task }) {
  return (
    <div className="task-links">
      {isUrl(t.hubspot) && <a className="btn ghost sm" href={t.hubspot} target="_blank" rel="noreferrer">HubSpot</a>}
      {isUrl(t.internalSheet) && <a className="btn ghost sm" href={t.internalSheet} target="_blank" rel="noreferrer">Internal sheet</a>}
      {isUrl(t.jd) && <a className="btn ghost sm" href={t.jd} target="_blank" rel="noreferrer">JD</a>}
    </div>
  );
}

function WritePill({ w }: { w: any }) {
  if (w.status === 'WRITTEN') return <span className="small muted" title={w.at}><Icon name="check" size={13} /> In the sheet</span>;
  if (w.status === 'PENDING') return <Pill label="Waiting to write to sheet" kind="OnHold" />;
  if (w.status === 'FAILED') return <Pill label="Not written — open to see why" kind="FAILED" />;
  return null;
}

function TaskCard({ t, adminView, onOpen, onDone, doneBusy }: { t: Task; adminView: boolean; onOpen: () => void; onDone: () => void; doneBusy: boolean }) {
  const [label, kind] = STATUS[t.status] ?? STATUS.OPEN;
  const due = dueText(t.deadlineMs, t.status);
  const filled = t.submission && (t.write.status === 'PENDING' || t.write.status === 'FAILED') ? t.submission : t.sheet;
  return (
    <article className={'panel task-card s-' + t.status}>
      <div className="task-top">
        <div style={{ minWidth: 0 }}>
          <button className="link task-title" onClick={onOpen}>{t.company || t.jobId}</button>
          <div className="small muted">{[t.product, t.pc && `PC ${t.pc}`, t.crm && `CRM ${t.crm}`].filter(Boolean).join(' · ')}</div>
        </div>
        <Pill label={label} kind={kind} />
      </div>
      {t.tech && <div className="tags">{t.tech.split(/[,/|]+/).map((x: string) => x.trim()).filter(Boolean).slice(0, 8).map((x: string) => <span key={x} className="tag">{x}</span>)}</div>}
      <div className="task-facts">
        <div><span>Deadline</span><b>{t.deadline || '—'}</b>{due && <em className={t.status === 'OVERDUE' ? 'bad' : t.status === 'DUE_SOON' ? 'warn' : ''}>{due}</em>}</div>
        <div><span>Openings</span><b>{t.openings || '—'}</b></div>
        <div><span>Profiles needed</span><b>{t.profilesRequired || '—'}</b></div>
      </div>
      {t.remarks && <p className="task-remarks" title={t.remarks}>{t.remarks}</p>}
      <LinkButtons t={t} />
      <div className="task-foot">
        {adminView && <span className="who-mini"><Avatar name={t.psmUserName || t.psmName || '?'} />{t.psmUserName || t.psmName || <i className="muted">no PSM</i>}{t.psmName && !t.psmEmail && <Pill label="no matching user" kind="OnHold" />}</span>}
        {filled?.output || filled?.input ? <span className="small">Input <b>{filled.input || '—'}</b> → Output <b>{filled.output || '—'}</b></span> : null}
        <WritePill w={t.write} />
        <span className="spacer" />
        {t.status !== 'DELIVERED' && (
          <button className="btn ghost sm" disabled={doneBusy} onClick={onDone} title="Someone else finished this shortlisting for you">
            {doneBusy ? 'Marking…' : 'Done'}
          </button>
        )}
        <button className="btn sm" onClick={onOpen}>{t.status === 'DELIVERED' ? 'View / edit' : 'Open & update'}</button>
      </div>
    </article>
  );
}

function TaskModal({ taskKey, onClose, onSaved }: { taskKey: string; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [res, setRes] = useState<any>(null);
  const [form, setForm] = useState({ input: '', output: '', logic: '', delivered: nowLocal() });
  const [busy, setBusy] = useState(false);
  const fill = (r: any) => {
    setRes(r);
    const t = r.task;
    const src = t.submission && (t.write.status === 'PENDING' || t.write.status === 'FAILED') ? t.submission : t.sheet;
    setForm({ input: src.input || '', output: src.output || '', logic: src.logic || '', delivered: toLocal(src.delivered) || nowLocal() });
  };
  useEffect(() => {
    api('GET', 'tasks/' + encodeURIComponent(taskKey)).then(fill).catch((e) => { toast(e.message, true); onClose(); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskKey]);
  if (!res) return <Modal onClose={onClose}><Empty>Loading…</Empty></Modal>;
  const t = res.task;
  const [label, kind] = STATUS[t.status] ?? STATUS.OPEN;
  const nIn = Number(form.input), nOut = Number(form.output);
  const odd = form.input && form.output && Number.isFinite(nIn) && Number.isFinite(nOut) && nOut > nIn;
  const set = (k: keyof typeof form) => (e: any) => setForm({ ...form, [k]: e.target.value });

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await api('POST', `tasks/${encodeURIComponent(taskKey)}/submit`, form);
      fill(r); onSaved();
      const w = r.task.write;
      toast(w.status === 'WRITTEN' ? `Updated in the sheet (row ${r.task.row})` : w.status === 'PENDING' ? 'Saved — it will be written to the sheet as soon as access allows' : `Saved, but not written: ${w.error}`, w.status === 'FAILED');
      if (w.status !== 'FAILED') { onClose(); return; } // done: close the window; a failed write stays open so the reason and Retry are visible
    } catch (err: any) { toast(err.message, true); }
    setBusy(false);
  }
  async function createSub() {
    setBusy(true);
    try { const r = await api('POST', `tasks/${encodeURIComponent(taskKey)}/subsheet`); fill(r); onSaved(); toast(`Created the sub-sheet ${r.task.subsheet.tab}`); }
    catch (err: any) { toast(err.message, true); }
    setBusy(false);
  }
  async function retry() {
    setBusy(true);
    try { const r = await api('POST', `tasks/${encodeURIComponent(taskKey)}/retry`); fill(r); onSaved(); toast(r.task.write.status === 'WRITTEN' ? 'Written to the sheet' : r.task.write.error, r.task.write.status !== 'WRITTEN'); }
    catch (err: any) { toast(err.message, true); }
    setBusy(false);
  }

  const facts: [string, string][] = [
    ['Job ID', t.jobId], ['Product', t.product], ['PC', t.pc], ['CRM', t.crm], ['Listed', t.listedDate], ['Assigned', t.assignedAt],
    ['Deadline', t.deadline], ['Openings', t.openings], ['Profiles required', t.profilesRequired], ['PSM (sheet)', t.psmName],
  ];
  const otherEntries = Object.entries(t.other || {}).filter(([, v]) => v && !String(v).startsWith('='));
  return (
    <Modal onClose={onClose}>
      <div className="task-head">
        <div>
          <h2 style={{ margin: 0 }}>{t.company || t.jobId}</h2>
          <div className="muted small">{t.tech || 'Tech stack not given'}</div>
        </div>
        <Pill label={label} kind={kind} />
      </div>
      <LinkButtons t={t} />
      <div className="subsheet">
        {t.subsheet ? (
          <>
            <a className="btn ghost sm" href={t.subsheet.url} target="_blank" rel="noreferrer"><Icon name="sheet" size={14} /> Open sub-sheet</a>
            <span className="small muted">Tab <b className="code">{t.subsheet.tab}</b> in the internal sheet · created {fmtDateTime(t.subsheet.at)} by {t.subsheet.by}</span>
          </>
        ) : t.internalSheetId ? (
          <>
            <button type="button" className="btn ghost sm" disabled={busy} onClick={createSub}><Icon name="plus" size={14} /> {busy ? 'Creating…' : 'Create new sheet'}</button>
            <span className="small muted">Adds one new, empty, uniquely named tab to this task’s internal sheet for the shortlisting data. The name never repeats, even if this company comes again.</span>
          </>
        ) : <span className="small muted">No internal sheet link on this task, so a sub-sheet cannot be created.</span>}
      </div>
      <div className="task-detail">
        <div>
          {t.remarks && <><h4>Company / shortlisting remarks</h4><p className="pre">{t.remarks}</p></>}
          {t.mechanism && <><h4>Proposed shortlisting mechanism</h4><p className="pre">{t.mechanism}</p></>}
          <dl className="facts">{facts.filter(([, v]) => v).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
          {otherEntries.length > 0 && (
            <details className="small"><summary>More from the sheet ({otherEntries.length})</summary>
              <dl className="facts">{otherEntries.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{String(v)}</dd></div>)}</dl>
            </details>
          )}
        </div>
        <form className="task-form" onSubmit={submit}>
          <h4>Your shortlisting update</h4>
          <div className="two-col">
            <label className="field">Input (unique applications)<input type="text" inputMode="numeric" value={form.input} onChange={set('input')} maxLength={200} placeholder="e.g. 180" /></label>
            <label className="field">Output (shortlisted)<input type="text" inputMode="numeric" value={form.output} onChange={set('output')} maxLength={200} placeholder="e.g. 6" /></label>
          </div>
          {odd && <div className="small warn-text">Output is more than input — check the numbers (you can still update).</div>}
          <label className="field">Shortlisting logic / waterfall<textarea rows={4} value={form.logic} onChange={set('logic')} maxLength={5000} placeholder="e.g. Python, FastAPI, MySQL → 2+ projects → IIT/NIT first" /></label>
          <label className="field">Task delivered date &amp; time<input type="datetime-local" value={form.delivered} onChange={set('delivered')} /></label>
          <div className="task-actions">
            <button className="btn" disabled={busy}><Icon name="sheet" size={16} /> {busy ? 'Updating…' : 'Update the sheet'}</button>
            {(t.write.status === 'PENDING' || t.write.status === 'FAILED') && <button type="button" className="btn ghost" disabled={busy} onClick={retry}>Try writing again</button>}
          </div>
          <div className="small muted">Writes only Input, Output, Shortlisting Logic and Delivered date &amp; time in this company’s row. You can edit and update again any time.</div>
          {t.write.status && (
            <div className={'write-status ' + t.write.status}>
              {t.write.status === 'WRITTEN' && <><Icon name="check" size={15} /> In the sheet since {fmtDateTime(t.write.at)}{t.submission ? ` · updated by ${t.submission.by}` : ''}</>}
              {t.write.status === 'PENDING' && <><Icon name="clock" size={15} /> Saved {fmtDateTime(t.submission?.at)} — waiting to write. {t.write.error}</>}
              {t.write.status === 'FAILED' && <><Icon name="x" size={15} /> Not written: {t.write.error}</>}
            </div>
          )}
        </form>
      </div>
      <Applicants taskKey={t.key} />
      {res.audit.length > 0 && (
        <details className="small mt"><summary>History ({res.audit.length})</summary>
          <ul className="task-audit">{res.audit.map((a: any, i: number) => (
            <li key={i}><b>{a.action === 'SUBMIT' ? 'Updated' : a.action === 'DONE' ? 'Marked done' : a.action === 'WRITTEN' ? 'Written to sheet' : a.action === 'WRITE_FAILED' ? 'Write failed' : a.action}</b> · {fmtDateTime(a.at)}{a.by !== 'system' ? ` · ${a.by}` : ''}
              {a.action === 'SUBMIT' && <span className="muted"> — input {a.detail.input || '—'}, output {a.detail.output || '—'}</span>}
              {a.action === 'DONE' && <span className="muted"> — delivered marked by {a.by}, without filling input/output/logic</span>}
              {a.action === 'WRITE_FAILED' && <span className="muted"> — {a.detail.error}</span>}
              {a.action === 'WRITTEN' && <span className="muted"> — row {a.detail.row}</span>}</li>))}</ul>
        </details>
      )}
    </Modal>
  );
}

/** Who applied, from the internal sheet's Applied Users / Launchpad tabs. */
function Applicants({ taskKey }: { taskKey: string }) {
  const [res, setRes] = useState<any>(null);
  useEffect(() => {
    setRes(null);
    api('GET', `tasks/${encodeURIComponent(taskKey)}/applicants`).then(setRes).catch((e) => setRes({ mix: null, error: e.message }));
  }, [taskKey]);
  const m = res?.mix;
  return (
    <div className="mix mt">
      <h4>Applicants in the internal sheet</h4>
      {!res ? <div className="small muted">Counting…</div> : !m ? <div className="small muted">{res.error}</div> : (
        <>
          <div className="mix-row">
            {([['Edge', m.edge], ['Academy', m.academy], ['External', m.external], ['Total', m.total]] as const).map(([k, n]) => (
              <div key={k} className="mix-box"><span className="small muted">{k}</span><b className="tnum">{n}</b></div>))}
          </div>
          <div className="small muted">
            From {m.tabs.join(' and ')}, each person once · counted {fmtDateTime(res.checkedAt)}
            {m.unknown > 0 && <> · {m.unknown} with no product filled in</>}
          </div>
          {m.externalProducts.length > 0 && (
            <details className="small"><summary>What is counted as external</summary>
              {m.externalProducts.map(([p, n]: [string, number]) => <div key={p}>{p}: {n}</div>)}</details>
          )}
        </>
      )}
    </div>
  );
}
