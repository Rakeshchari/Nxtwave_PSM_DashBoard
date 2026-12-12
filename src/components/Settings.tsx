'use client';
/**
 * Settings & imports. An overview first (what is connected, when it was last read), then small cards.
 * Every change opens its own popup and closes it when saved, so the page itself never turns into a long form.
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { api, fmtDateTime } from '@/lib/client';
import { SheetTabPicker, loadGsi } from './Admin';
import { Icon } from './icons';
import { Empty, Modal, Pill, useToast } from './ui';

type Settings = Record<string, any>;
interface Form { mainSpreadsheet: string; mainSheetName: string; assignmentSheet: string; assignmentTab: string; taskSheet: string; taskTab: string; companyFromMonth: string; drillTab: string; dayplanSheet: string; dayplanTab: string }
interface PromptInfo { prompt: string; custom: boolean; updatedAt: string; aiReady: boolean }

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const toForm = (r: Settings): Form => ({
  mainSpreadsheet: r.main_spreadsheet_id ?? '', mainSheetName: r.main_sheet_name ?? '', assignmentSheet: r.assignment_sheet_id ?? '', assignmentTab: r.assignment_sheet_tab ?? '',
  taskSheet: r.task_sheet_id ?? '', taskTab: r.task_sheet_tab ?? '', companyFromMonth: r.company_from_month || 'Dec', drillTab: r.drill_tab || 'Edge Team drill down',
  dayplanSheet: r.dayplan_sheet_id || '', dayplanTab: r.dayplan_tab || '> 8',
});
/** "1AbC…xYz9" of a sheet link or id. */
const shortId = (v: string) => { const id = v.match(/\/d\/([\w-]+)/)?.[1] ?? v; return id.length > 14 ? `${id.slice(0, 6)}…${id.slice(-4)}` : id; };

/** A popup with a title, a scrolling body and a fixed button bar. */
function Dialog({ title, sub, onClose, children, foot }: { title: string; sub?: string; onClose: () => void; children: ReactNode; foot: ReactNode }) {
  return (
    <Modal sheet fit onClose={onClose}>
      <header className="pm-head"><div className="pm-title"><h2>{title}</h2></div>{sub && <div className="pm-sub">{sub}</div>}</header>
      <div className="pm-form">
        <div className="pm-body">{children}</div>
        <footer className="pm-foot">{foot}</footer>
      </div>
    </Modal>
  );
}

function Tile({ icon, label, value, sub, tone }: { icon: string; label: string; value: string; sub?: string; tone?: 'good' | 'bad' | 'warn' }) {
  return (
    <div className={'set-tile' + (tone ? ' ' + tone : '')}>
      <span className="set-ico"><Icon name={icon} size={16} /></span>
      <span className="set-tile-label">{label}</span>
      <b>{value}</b>
      {sub && <span className="small muted">{sub}</span>}
    </div>
  );
}

function Card({ icon, title, desc, action, children }: { icon: string; title: string; desc?: string; action?: ReactNode; children?: ReactNode }) {
  return (
    <section className="set-card">
      <header>
        <span className="set-ico"><Icon name={icon} size={18} /></span>
        <div><h3>{title}</h3>{desc && <p>{desc}</p>}</div>
        {action && <div className="set-card-action">{action}</div>}
      </header>
      {children}
    </section>
  );
}

function Row({ label, sub, value, pill, action }: { label: string; sub?: string; value?: ReactNode; pill?: ReactNode; action?: ReactNode }) {
  return (
    <div className="set-row">
      <div className="set-row-name"><b>{label}</b>{sub && <span className="small muted">{sub}</span>}</div>
      <div className="set-row-value">{value}{pill}</div>
      <div className="set-row-action">{action}</div>
    </div>
  );
}

export function SettingsAdmin({ onChanged }: { onChanged: () => void }) {
  const toast = useToast();
  const [s, setS] = useState<Settings | null>(null);
  const [prompt, setPrompt] = useState<PromptInfo | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [dialog, setDialog] = useState<string | null>(null);
  const [busy, setBusy] = useState('');
  const [hire, setHire] = useState<{ sheets: number; scanned: number; failed: number; hired: number; lastScanAt: string; firstPassDone: boolean } | null>(null);

  const load = useCallback(() => {
    api('GET', 'admin/hires').then(setHire).catch(() => undefined);
    return api('GET', 'admin/settings').then((r) => { setS(r); setForm(toForm(r)); }).catch((e) => toast(e.message, true));
  }, [toast]);
  useEffect(() => { load(); api('GET', 'admin/prep-prompt').then(setPrompt).catch((e) => toast(e.message, true)); }, [load, toast]);
  if (!s || !form) return <Empty>Loading…</Empty>;

  const ga = s.googleAccount ?? {};
  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f!, ...patch }));
  const open = (name: string) => { setForm(toForm(s)); setDialog(name); };

  async function save() {
    setBusy('save');
    try { setS(await api('PUT', 'admin/settings', form)); toast('Saved'); setDialog(null); } catch (e: any) { toast(e.message, true); }
    setBusy('');
  }
  async function connect() {
    setBusy('google');
    try {
      const cfg = await api('GET', 'auth/config');
      const google = await loadGsi();
      const code: string = await new Promise((resolve, reject) => {
        google.accounts.oauth2.initCodeClient({
          client_id: cfg.googleClientId, ux_mode: 'popup', select_account: true,
          scope: 'openid email https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/documents.readonly https://www.googleapis.com/auth/drive.file',
          callback: (r: any) => (r.code ? resolve(r.code) : reject(new Error(r.error_description || r.error || 'Cancelled'))),
          error_callback: (e: any) => reject(new Error(e?.message || e?.type || 'Cancelled')),
        }).requestCode();
      });
      const r = await api('POST', 'admin/google-account', { code });
      toast(`Connected ${r.email}`);
      await load();
    } catch (e: any) { toast(e.message, true); }
    setBusy('');
  }
  async function disconnect() {
    if (!confirm(`Disconnect ${ga.email}? PSM updates will be saved and wait until an account is connected again.`)) return;
    try { await api('DELETE', 'admin/google-account'); toast('Disconnected'); await load(); } catch (e: any) { toast(e.message, true); }
  }
  async function scanNow() {
    setBusy('scan');
    try {
      const r = await api('POST', 'admin/hires');
      setHire(r.status);
      toast(r.skipped ? 'A scan is already running' : `Checked ${r.scanned} company sheet(s)${r.found ? `, ${r.found} new hire(s)` : ''}`);
      onChanged();
    } catch (e: any) { toast(e.message, true); }
    setBusy('');
  }
  async function importMain() {
    setBusy('main');
    try { const r = await api('POST', 'admin/import/main'); toast(r.message); onChanged(); } catch (e: any) { toast(e.message, true); }
    setBusy('');
  }

  const accessOk = ga.connected && ga.docs && ga.drive;
  const problems = [s.drill_last_error && `Drill-down tab: ${s.drill_last_error}`, s.task_last_error && `Task sheet: ${s.task_last_error}`].filter(Boolean) as string[];
  const ago = (t: string, none = 'never') => (t ? fmtDateTime(t) : none);
  const sheets: { key: string; icon: string; label: string; sub: string; id: string; tab: string }[] = [
    { key: 'main', icon: 'building', label: 'Main Spreadsheet', sub: 'The company master list', id: s.main_spreadsheet_id, tab: s.main_sheet_name },
    { key: 'task', icon: 'target', label: 'PSM task sheet', sub: 'Shortlisting tasks', id: s.task_sheet_id, tab: s.task_sheet_tab },
    { key: 'drill', icon: 'clock', label: 'Interview drill-down', sub: 'A tab of the task sheet', id: s.task_sheet_id, tab: s.drill_tab || 'Edge Team drill down' },
    { key: 'assignment', icon: 'users', label: 'Assigned candidates', sub: 'Who owns which candidate', id: s.assignment_sheet_id, tab: s.assignment_sheet_tab },
    { key: 'dayplan', icon: 'pencil', label: 'Day plan', sub: 'The team’s daily work sheet', id: s.dayplan_sheet_id, tab: s.dayplan_tab },
  ];
  const month = s.company_from_month || 'Dec';
  const last = MONTHS[(MONTHS.indexOf(month) + 3) % 12];
  const current = sheets.find((x) => x.key === dialog);
  const bar = (extra?: ReactNode) => (<>
    <span className="pm-hint">Nothing changes until you save.</span>
    <button type="button" className="btn ghost" onClick={() => setDialog(null)}>Cancel</button>
    {extra}
    <button type="button" className="btn" disabled={busy === 'save'} onClick={save}>{busy === 'save' ? 'Saving…' : 'Save'}</button>
  </>);

  return (
    <div className="set-page">
      <div className="set-tiles">
        <Tile icon="shield" label="Google account" value={ga.connected ? ga.email : 'Not connected'} tone={accessOk ? 'good' : ga.connected ? 'warn' : 'bad'}
          sub={accessOk ? 'Sheets, Docs and Drive allowed' : ga.connected ? 'Docs or Drive not allowed yet' : 'Sheet updates wait for it'} />
        <Tile icon="refresh" label="Last check" value={ago(s.last_poll_at)} sub={`Full check: ${ago(s.last_full_at)}`} />
        <Tile icon="target" label="Task sheet read" value={s.task_last_read ? fmtDateTime(s.task_last_read) : s.task_sheet_id ? 'Not yet' : 'Not connected'} tone={s.task_last_error ? 'bad' : undefined} />
        {hire && <Tile icon="trophy" label="Hired scan" value={`${hire.scanned} of ${hire.sheets} sheets`} sub={`${hire.hired} hired found${hire.firstPassDone ? '' : ' · first pass running'}`} tone={hire.failed ? 'warn' : undefined} />}
        <Tile icon="clock" label="Drill-down read" value={s.drill_last_read ? fmtDateTime(s.drill_last_read) : s.task_sheet_id ? 'Not yet' : 'Not connected'} tone={s.drill_last_error ? 'bad' : undefined} />
      </div>
      {problems.map((p) => <div key={p} className="alert bad"><Icon name="sheet" size={18} /><div>{p}</div></div>)}

      <Card icon="shield" title="Google account" desc="Writes PSM updates to the task sheet, reads drill-down documents and creates prep documents."
        action={ga.connected ? (<>
          <button className="btn ghost sm" disabled={busy === 'google'} onClick={connect}>Switch account</button>
          <button className="btn danger sm" onClick={disconnect}>Disconnect</button></>)
          : ga.available ? <button className="btn" disabled={busy === 'google'} onClick={connect}>{busy === 'google' ? 'Waiting for Google…' : 'Connect Google account'}</button> : undefined}>
        {ga.connected ? (
          <div className="set-chips">
            <Pill label="Connected" kind="Active" /><span className="small muted">{ga.email} · since {fmtDateTime(ga.connectedAt)}</span>
            <span className={'set-flag' + (ga.docs ? ' on' : '')}>Docs</span><span className={'set-flag' + (ga.docsEdit ? ' on' : '')} title="Needed to add a drill-down tab from a call transcript">Edit Docs</span><span className={'set-flag' + (ga.drive ? ' on' : '')}>Drive</span>
          </div>) : ga.available
          ? <p className="small muted">Google may show “Google hasn’t verified this app”: choose <b>Advanced → Go to PSM-Dashboard</b>, then tick all the boxes.</p>
          : <p className="small" style={{ color: 'var(--warn-ink)' }}>Not available: the server needs GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.</p>}
        {ga.connected && accessOk && !ga.docsEdit && <p className="small" style={{ color: 'var(--warn-ink)' }}>To add drill-down tabs from call transcripts, click <b>Switch account</b>, choose the same account and tick <b>all</b> the boxes (editing Google Docs is new).</p>}
        {ga.connected && !accessOk && <p className="small" style={{ color: 'var(--warn-ink)' }}>Click <b>Switch account</b>, choose the same account and tick all the boxes, so prep documents can be created.</p>}
        {!s.canWrite && <p className="small" style={{ color: 'var(--warn-ink)' }}>The portal cannot write to sheets right now. Updates are saved and written automatically once an account is connected.</p>}
      </Card>

      <Card icon="sheet" title="Sheets" desc="Where the portal reads from. It only ever writes the cells a PSM submits.">
        <p className="set-note">Share every sheet with <span className="code">{s.serviceAccountEmail || '(service account not configured)'}</span> as <b>Viewer</b>. The task sheet and day-plan sheet need <b>Editor</b>.</p>
        <div className="set-rows">
          {sheets.map((x) => (
            <Row key={x.key} label={x.label} sub={x.sub}
              value={x.id ? <><b>{x.tab || 'No tab chosen'}</b> <span className="muted small">{shortId(x.id)}</span></> : <span className="muted">Not set</span>}
              pill={x.id ? (x.tab ? <Pill label="Connected" kind="Active" /> : <Pill label="Choose a tab" kind="OnHold" />) : undefined}
              action={<button className="btn ghost sm" onClick={() => open(x.key)}>Edit</button>} />))}
          <Row label="Company sheets to watch" sub="By CRP month in the Main sheet" value={<b>{month} → {last}</b>} action={<button className="btn ghost sm" onClick={() => open('month')}>Edit</button>} />
        </div>
      </Card>

      <Card icon="book" title="Prep documents" desc="The instructions the AI follows when it writes a prep document from past interviews."
        action={<button className="btn" onClick={() => setDialog('prompt')}>Change prompt</button>}>
        <div className="set-chips">
          <Pill label={prompt?.aiReady ? 'AI ready' : 'AI key missing'} kind={prompt?.aiReady ? 'Active' : 'OnHold'} />
          <span className="small muted">{prompt ? (prompt.custom ? `Your prompt, saved ${prompt.updatedAt}` : 'Using the default prompt') : ''}</span>
        </div>
        {prompt && <button type="button" className="set-preview" onClick={() => setDialog('prompt')} aria-label="Change prompt">{prompt.prompt}</button>}
        {prompt && !prompt.aiReady && <p className="small" style={{ color: 'var(--warn-ink)' }}>Add <span className="code">GEMINI_API_KEY</span> (and <span className="code">MISTRAL_API_KEY</span> as backup) to the server settings and restart.</p>}
      </Card>

      <Card icon="inbox" title="Imports" desc="Bring candidates and companies in from your sheets. Safe to run again; existing data is never overwritten.">
        <div className="set-rows">
          <Row label="Candidates" sub="From the assigned-candidates sheet" value={<span className="muted small">Adds new people, owned by their mentor. Rows without a mentor or mobile are kept too.</span>} action={<button className="btn" onClick={() => setDialog('import')}>Import…</button>} />
          {hire && <Row label="Hired people" sub="Every company sheet, every month"
            value={<span className="muted small">Checks each company sheet for your candidates marked Hired, a few per minute in the background. {hire.scanned} of {hire.sheets} checked{hire.failed ? `, ${hire.failed} could not be opened` : ''}{hire.lastScanAt ? ` · last ${fmtDateTime(hire.lastScanAt)}` : ''}.</span>}
            action={<button className="btn ghost" disabled={busy === 'scan'} onClick={scanNow}>{busy === 'scan' ? 'Scanning…' : 'Scan now'}</button>} />}
          <Row label="Companies" sub="From the Main Spreadsheet" value={<span className="muted small">Adds new companies and roles.</span>} action={<button className="btn ghost" disabled={busy === 'main'} onClick={importMain}>{busy === 'main' ? 'Importing…' : 'Import now'}</button>} />
        </div>
      </Card>

      {current && ['main', 'task', 'drill', 'assignment'].includes(current.key) && (
        <Dialog title={current.label} sub={current.sub} onClose={() => setDialog(null)} foot={bar()}>
          {current.key === 'main' && <SheetTabPicker kind="main" label="Sheet link" sheet={form.mainSpreadsheet} tab={form.mainSheetName} needs="“Company Name”, “CRP Month” and “Company Sheet Link” columns in the same header row"
            onSheet={(v) => set({ mainSpreadsheet: v })} onTab={(v) => set({ mainSheetName: v })} />}
          {current.key === 'task' && <SheetTabPicker kind="task" label="Sheet link" sheet={form.taskSheet} tab={form.taskTab} needs="“Company Name” and “Task Done by (PSM)” columns in the same header row"
            onSheet={(v) => set({ taskSheet: v })} onTab={(v) => set({ taskTab: v })} />}
          {current.key === 'drill' && <SheetTabPicker kind="drill" lockSheet label="Sheet link (the task sheet)" sheet={form.taskSheet} tab={form.drillTab} needs="“Company Name” and “Prep given by” columns in the same header row"
            onSheet={() => undefined} onTab={(v) => set({ drillTab: v })} />}
          {current.key === 'assignment' && <SheetTabPicker kind="assignment" label="Sheet link" sheet={form.assignmentSheet} tab={form.assignmentTab} needs="a mobile column (Mobile / Mobile Number / Phone…) and a PSM column (Mentor / PSM / Assigned Mentor…) in the same tab"
            onSheet={(v) => set({ assignmentSheet: v })} onTab={(v) => set({ assignmentTab: v })} />}
        </Dialog>)}

      {dialog === 'dayplan' && (
        <Dialog title="Day plan sheet" sub="The team’s daily work sheet" onClose={() => setDialog(null)} foot={bar()}>
          <label className="field">Sheet link<input type="text" value={form.dayplanSheet} onChange={(e) => set({ dayplanSheet: e.target.value })} placeholder="https://docs.google.com/spreadsheets/d/…" /></label>
          <label className="field">Tab name<input type="text" value={form.dayplanTab} onChange={(e) => set({ dayplanTab: e.target.value })} placeholder="> 8" /></label>
          <p className="small muted">The connected Google account needs <b>Editor</b> access. The tab needs the columns Date, Owner and Agenda in the first rows.</p>
        </Dialog>)}

      {dialog === 'month' && (
        <Dialog title="Company sheets to watch" sub="By CRP month in the Main sheet" onClose={() => setDialog(null)} foot={bar()}>
          <label className="field">Watch from CRP month
            <select value={form.companyFromMonth} onChange={(e) => set({ companyFromMonth: e.target.value })}>{MONTHS.map((m) => <option key={m}>{m}</option>)}</select></label>
          <p className="small muted">Rows of this month and the next three whose <b>Company Sheet Link</b> is filled are watched ({form.companyFromMonth} → {MONTHS[(MONTHS.indexOf(form.companyFromMonth) + 3) % 12]}). Every tab (batch) of that company sheet is checked. The internal sheet is never read.</p>
        </Dialog>)}

      {dialog === 'prompt' && prompt && <PromptDialog info={prompt} onClose={() => setDialog(null)} onSaved={setPrompt} />}
      {dialog === 'import' && <ImportDialog onClose={() => setDialog(null)} onDone={onChanged} />}
    </div>
  );
}

/** The prompt, in a popup: Save writes it and closes the popup. */
function PromptDialog({ info, onClose, onSaved }: { info: PromptInfo; onClose: () => void; onSaved: (p: PromptInfo) => void }) {
  const toast = useToast();
  const [text, setText] = useState(info.prompt);
  const [busy, setBusy] = useState(false);
  async function save(value: string) {
    setBusy(true);
    try { onSaved(await api('PUT', 'admin/prep-prompt', { prompt: value })); toast(value ? 'Prompt saved' : 'Back to the default prompt'); onClose(); } catch (e: any) { toast(e.message, true); setBusy(false); }
  }
  return (
    <Dialog title="Prep document prompt" sub="Every prep document is written by following this." onClose={onClose}
      foot={<>
        {info.custom ? <button type="button" className="btn ghost" disabled={busy} onClick={() => { if (confirm('Replace your prompt with the default one?')) save(''); }}>Use the default</button> : <span />}
        <span className="pm-hint" />
        <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
        <button type="button" className="btn" disabled={busy || !text.trim() || text.trim() === info.prompt.trim()} onClick={() => save(text)}>{busy ? 'Saving…' : 'Save prompt'}</button>
      </>}>
      <textarea className="set-prompt" value={text} onChange={(e) => setText(e.target.value)} aria-label="Prep document prompt" autoFocus />
      <p className="small muted">To give a reference document, paste its text below your prompt and say “Use this only as an example of the format”. The company, round and the picked drill-downs are added automatically.</p>
    </Dialog>
  );
}

function ImportDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [mentor, setMentor] = useState('');
  const [result, setResult] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  async function run() {
    setBusy(true);
    try { setResult(await api('POST', 'admin/import/assignments', { onlyMentor: mentor })); onDone(); } catch (e: any) { toast(e.message, true); }
    setBusy(false);
  }
  const list = (title: string, items?: string[], bad?: boolean) => (items?.length ? (
    <div className="set-list"><b style={bad ? { color: 'var(--bad-ink)' } : undefined}>{title}</b><ul>{items.map((c, i) => <li key={i}>{c}</li>)}</ul></div>) : null);
  const r = result;
  return (
    <Dialog title="Import candidates" sub="From the assigned-candidates sheet" onClose={onClose}
      foot={<>
        <span className="pm-hint">{r ? 'Done. You can run it again any time.' : 'Existing candidates and edits are never overwritten.'}</span>
        <button type="button" className="btn ghost" onClick={onClose}>{r ? 'Close' : 'Cancel'}</button>
        <button type="button" className="btn" disabled={busy} onClick={run}>{busy ? 'Importing…' : r ? 'Import again' : 'Import now'}</button>
      </>}>
      <label className="field">Only this mentor (optional)
        <input type="text" placeholder="e.g. Rakesh" value={mentor} onChange={(e) => setMentor(e.target.value)} /></label>
      <p className="small muted">Adds people whose mobile number is not in the portal yet, owned by their mentor. Mentor names must match the users’ names.</p>
      {r && (<>
        <div className="set-stats">
          {([['Added', r.added], ['Without a PSM', r.unassigned], ['Already there', r.alreadyPresent], ['PSM filled in', r.filled], ['Details refreshed', r.detailsUpdated ?? 0], ['Mobiles added', r.mobilesAdded ?? 0]] as [string, number][]).map(([k, v]) => (
            <div key={k}><b>{v}</b><span>{k}</span></div>))}
        </div>
        {Object.keys(r.perMentor ?? {}).length > 0 && <p className="small"><b>Per mentor:</b> {Object.entries(r.perMentor).map(([k, v]) => `${k} ${v}`).join(', ')}</p>}
        {list('Mentors who are not users yet. Add them in Users & access, then import again', r.unknownMentors, true)}
        {list('Added without a mobile number', r.noMobile)}
        {list('Conflicts (not changed)', r.conflicts)}
        {list('Skipped rows', r.invalid)}
      </>)}
    </Dialog>
  );
}
