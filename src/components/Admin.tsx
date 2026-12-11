'use client';
import { useCallback, useEffect, useState } from 'react';
import { api, fmtDateTime } from '@/lib/client';
import { Empty, Modal, Pill, useToast } from './ui';
import { PrepPromptPanel } from './PrepDocs';

// ====================================================================== Users
export function Users({ me }: { me: { email: string } }) {
  const toast = useToast();
  const [users, setUsers] = useState<any[] | null>(null);
  const [form, setForm] = useState({ email: '', name: '', aliases: '', role: 'PSM' });
  const load = useCallback(() => { api('GET', 'admin/users').then((r) => setUsers(r.users)).catch((e) => toast(e.message, true)); }, [toast]);
  useEffect(() => { load(); }, [load]);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    try { await api('POST', 'admin/users', form); toast(`${form.email} can now sign in`); setForm({ email: '', name: '', aliases: '', role: 'PSM' }); load(); }
    catch (err: any) { toast(err.message, true); }
  }
  async function patch(u: any, body: any, msg: string) {
    try { const r = await api('PATCH', `admin/users/${encodeURIComponent(u.email)}`, body); toast(r.user.warning || msg, !!r.user.warning); load(); }
    catch (err: any) { toast(err.message, true); }
  }

  return (
    <>
      <div className="panel pad">
        <h2>Give someone access</h2>
        <form className="form-grid" onSubmit={add}>
          <label className="field">Work email (their Google account)<input type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></label>
          <label className="field">Name (as in the mentor sheet)<input type="text" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
          <label className="field">Also known as (optional)<input type="text" value={form.aliases} placeholder="e.g. Faraz — other spellings in the sheets" onChange={(e) => setForm({ ...form, aliases: e.target.value })} /></label>
          <label className="field">Role<select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}><option value="PSM">PSM</option><option value="ADMIN">Admin</option></select></label>
          <div><button className="btn">Add user</button></div>
        </form>
        <p className="small muted" style={{ marginBottom: 0 }}>They sign in with “Sign in with Google” using this email. Nobody else can get in. Removing access takes effect immediately.</p>
      </div>
      <h2>Users</h2>
      {!users ? <Empty>Loading…</Empty> : (
        <div className="panel table-wrap"><table>
          <thead><tr><th>Name</th><th>Also known as</th><th>Follows PC / ISE</th><th>Email</th><th>Role</th><th>Pool</th><th>Last sign-in</th><th>Status</th><th></th></tr></thead>
          <tbody>{users.map((u) => (
            <tr key={u.email} className={u.active ? '' : 'off'}>
              <td><b>{u.name}</b></td>
              <td className="small">{u.aliases?.length ? u.aliases.join(', ') : <span className="muted">—</span>}{' '}
                <button className="link small" onClick={() => {
                  const v = window.prompt(`Other spellings of "${u.name}" used in the sheets (comma-separated, blank = none):`, (u.aliases ?? []).join(', '));
                  if (v !== null) patch(u, { aliases: v }, 'Names saved');
                }}>{u.aliases?.length ? 'edit' : 'add'}</button></td>
              <td className="small">{u.pcNames?.length ? u.pcNames.join(', ') : <span className="muted">—</span>}{' '}
                <button className="link small" onClick={() => {
                  const v = window.prompt(`PC / ISE whose companies "${u.name}" follows, as written in the Main sheet (comma-separated, blank = none):`, (u.pcNames ?? []).join(', '));
                  if (v !== null) patch(u, { pcNames: v }, 'Saved — their companies’ stage changes will notify this PSM');
                }}>{u.pcNames?.length ? 'edit' : 'add'}</button></td>
              <td>{u.email}</td><td><Pill label={u.role === 'ADMIN' ? 'Admin' : 'PSM'} kind={u.role} /></td>
              <td className="num">{u.poolSize}</td><td className="small">{u.lastLoginAt ? fmtDateTime(u.lastLoginAt) : 'never'}</td>
              <td>{u.active ? <Pill label="Active" kind="on" /> : <Pill label="No access" />}</td>
              <td style={{ whiteSpace: 'nowrap' }}>{u.email !== me.email && (<>
                <button className="btn ghost sm" onClick={() => patch(u, { role: u.role === 'ADMIN' ? 'PSM' : 'ADMIN' }, 'Role changed')}>Make {u.role === 'ADMIN' ? 'PSM' : 'admin'}</button>{' '}
                {u.active
                  ? <button className="btn danger sm" onClick={() => { if (confirm(`Remove ${u.name}'s access?`)) patch(u, { active: false }, 'Access removed'); }}>Remove access</button>
                  : <button className="btn ghost sm" onClick={() => patch(u, { active: true }, 'Access restored')}>Restore access</button>}
              </>)}</td>
            </tr>))}</tbody>
        </table></div>
      )}
    </>
  );
}

// ====================================================================== Companies
const FIELDS: [string, string, string?][] = [
  ['link', 'Google Sheet link — paste a different sheet or tab link to switch (it is set up again automatically)'],
  ['name', 'Company name'], ['role', 'Role'], ['jobId', 'Job ID'], ['handlingPsm', 'Handled by (PSM shortlisting)'],
  ['sheetName', 'Tab name'], ['sourceType', 'Format', 'select'], ['candidateNameColumn', 'Name column'], ['mobileNumberColumn', 'Mobile column'],
  ['emailColumn', 'Email column'], ['stageColumn', 'Stage column (one-column format)'], ['statusColumn', 'Status column (optional)'],
  ['stageColumns', 'Round columns (Header=Stage | …)'], ['finalStatusColumn', 'Final status column'], ['headerRow', 'Header row number'],
  ['notes', 'Notes'],
];

export function CompaniesAdmin({ onChanged }: { onChanged: () => void }) {
  const toast = useToast();
  const [rows, setRows] = useState<any[] | null>(null);
  const [add, setAdd] = useState({ name: '', role: '', jobId: '', link: '', handlingPsm: '' });
  const [edit, setEdit] = useState<any>(null);
  const [preview, setPreview] = useState<{ c: any; p?: any; error?: string } | null>(null);
  const [busy, setBusy] = useState('');
  const [watch, setWatch] = useState<any>(null);
  const [showOld, setShowOld] = useState(false);
  const load = useCallback(() => {
    api('GET', 'admin/companies').then((r) => setRows(r.companies)).catch((e) => toast(e.message, true));
    api('GET', 'admin/company-watch').then(setWatch).catch(() => null);
  }, [toast]);
  useEffect(() => { load(); }, [load]);

  async function addCompany(e: React.FormEvent) {
    e.preventDefault();
    try {
      const r = await api('POST', 'admin/companies', add);
      toast(`${add.name} added as ${r.id}. Checking it now…`);
      setAdd({ name: '', role: '', jobId: '', link: '', handlingPsm: '' });
      await runSync(undefined, 'quick');
    } catch (err: any) { toast(err.message, true); }
  }
  async function runSync(companyId: string | undefined, mode: 'quick' | 'full') {
    setBusy(companyId ?? mode);
    try {
      const r = await api('POST', 'admin/sync', { companyId, mode });
      const ch = r.companies.reduce((s: number, c: any) => s + c.changes, 0);
      const failed = r.companies.filter((c: any) => c.status === 'FAILED');
      toast(r.status === 'SKIPPED_LOCKED' ? 'A check is already running — try again in a moment.'
        : `Checked ${r.companies.length} compan${r.companies.length === 1 ? 'y' : 'ies'}: ${ch} change(s)` + (r.onboarded.length ? `, ${r.onboarded.length} set up automatically` : '') + (failed.length ? `, ${failed.length} failed` : ''), failed.length > 0);
      load(); onChanged();
    } catch (err: any) { toast(err.message, true); }
    setBusy('');
  }
  async function toggle(c: any) {
    try {
      if (!c.enabled && !c.sourceType) {
        // Format never detected: clear the old result so automatic setup runs again now.
        await api('PATCH', `admin/companies/${c.id}`, { autoSetup: '' });
        await runSync(undefined, 'quick');
        return;
      }
      await api('PATCH', `admin/companies/${c.id}`, { enabled: !c.enabled, ...(c.enabled ? { autoSetup: 'OFF' } : {}) });
      load();
    } catch (err: any) { toast(err.message, true); }
  }
  async function openPreview(c: any) {
    setPreview({ c });
    try { const r = await api('GET', `admin/companies/${c.id}/preview`); setPreview({ c, p: r.preview }); }
    catch (err: any) { setPreview({ c, error: err.message }); }
  }

  return (
    <>
      <div className="panel pad">
        <h2>Add a company sheet</h2>
        <form className="form-grid" onSubmit={addCompany}>
          <label className="field">Company name<input type="text" required value={add.name} onChange={(e) => setAdd({ ...add, name: e.target.value })} /></label>
          <label className="field">Role<input type="text" value={add.role} onChange={(e) => setAdd({ ...add, role: e.target.value })} /></label>
          <label className="field">Job ID<input type="text" value={add.jobId} onChange={(e) => setAdd({ ...add, jobId: e.target.value })} /></label>
          <label className="field">Handled by<input type="text" value={add.handlingPsm} onChange={(e) => setAdd({ ...add, handlingPsm: e.target.value })} /></label>
          <label className="field" style={{ gridColumn: '1 / -1' }}>Company sheet link<input type="text" required placeholder="https://docs.google.com/spreadsheets/d/…" value={add.link} onChange={(e) => setAdd({ ...add, link: e.target.value })} /></label>
          <div><button className="btn">Add &amp; check now</button></div>
        </form>
        <p className="small muted" style={{ marginBottom: 0 }}>The tab and format are detected automatically and monitoring is switched on. You normally do not need this: companies appear by themselves when the ISE fills the <b>Company Sheet Link</b> in the Main Spreadsheet.</p>
      </div>
      {watch && (
        <div className="panel pad" style={{ marginTop: 18 }}>
          <h2>Watching from the Main Spreadsheet</h2>
          <p className="small muted" style={{ marginTop: 0 }}>Rows with CRP Month <b>{watch.from}</b> and the next three months. Only the <b>Company Sheet Link</b> is read (never the internal sheet), and every tab of it — Batch 1, Batch 2… — is checked. Change the month in Settings.</p>
          {watch.error && <div className="issues">{watch.error}</div>}
          {!watch.error && !watch.rows.length && <div className="small muted">No rows in this window yet.</div>}
          {watch.rows.length > 0 && <div className="table-wrap"><table>
            <thead><tr><th>Company</th><th>Role</th><th>Month</th><th>Company Sheet Link</th><th>Tabs watched</th></tr></thead>
            <tbody>{watch.rows.map((r: any, i: number) => (
              <tr key={i}><td><b>{r.name}</b></td><td className="small">{r.role || '—'}</td><td>{r.month}</td>
                <td>{r.hasLink ? <Pill label="Filled" kind="on" /> : <Pill label="Waiting for the ISE" kind="OnHold" />}</td>
                <td className="num">{r.hasLink ? (r.tabs || <span className="muted">none readable yet</span>) : '—'}</td></tr>))}</tbody>
          </table></div>}
        </div>
      )}
      <div className="toolbar" style={{ marginTop: 18 }}>
        <h2 style={{ margin: 0 }}>Companies &amp; sync health</h2>
        {rows && rows.some((c) => c.legacy) && <label className="small muted"><input type="checkbox" checked={showOld} onChange={(e) => setShowOld(e.target.checked)} /> show {rows.filter((c) => c.legacy).length} older internal-sheet companies (paused)</label>}
        <span className="spacer" />
        <button className="btn ghost" disabled={!!busy} onClick={() => runSync(undefined, 'quick')}>{busy === 'quick' ? 'Checking…' : 'Check changed sheets now'}</button>
        <button className="btn ghost" disabled={!!busy} onClick={() => runSync(undefined, 'full')}>{busy === 'full' ? 'Reading all…' : 'Full check (read all)'}</button>
      </div>
      {!rows ? <Empty>Loading…</Empty> : !rows.filter((c) => showOld || !c.legacy).length ? <Empty>No company sheets are being watched yet. They appear here when an ISE fills the Company Sheet Link of a {watch?.from ?? 'Dec'}+ row in the Main Spreadsheet.</Empty> : (
        <div className="panel table-wrap"><table>
          <thead><tr><th>Company</th><th>Monitoring</th><th>Format</th><th>Last check</th><th>Last result</th><th>Pool / ignored</th><th>Problems</th><th className="act-col"></th></tr></thead>
          <tbody>{rows.filter((c) => showOld || !c.legacy).map((c) => {
            const status = (c.lastSyncStatus || '').split(' ')[0];
            return (
              <tr key={c.id} className={c.enabled ? '' : 'off'}>
                <td style={{ minWidth: 220 }}><b>{c.name || '(no name)'}</b><div className="small muted">{c.role || '—'}</div>
                  <div className="small muted" title={c.jobId}>{c.id}{c.jobId ? ` · Job ${c.jobId.length > 14 ? c.jobId.slice(0, 8) + '…' : c.jobId}` : ''}{c.link && <> · <a href={c.link} target="_blank" rel="noreferrer">open sheet</a></>}</div></td>
                <td><button className="link" onClick={() => toggle(c)}>{c.enabled ? <Pill label="On" kind="on" /> : <Pill label="Off" />}</button></td>
                <td className="small">{c.sourceType || '—'}{c.sheetName ? <div className="muted">tab: {c.sheetName}</div> : null}</td>
                <td className="small">{c.lastCheckedAt ? fmtDateTime(c.lastCheckedAt) : 'never'}</td>
                <td>{status ? <Pill label={status} /> : '—'}</td>
                <td className="num small">{c.lastRun ? `${c.lastRun.records} / ${c.lastRun.ignored}` : '—'}</td>
                <td className="small problems">
                  {c.lastRun?.errors && /FAILED/.test(status) && <div className="clamp" style={{ color: 'var(--bad)' }} title={c.lastRun.errors}>{c.lastRun.errors}</div>}
                  {c.lastRun?.warnings && <div className="clamp muted" title={c.lastRun.warnings}>{c.lastRun.warnings}</div>}
                </td>
                <td className="act-col"><div style={{ display: 'flex', gap: 6 }}>
                  <button className="btn ghost sm" disabled={!!busy} onClick={() => runSync(c.id, 'full')}>{busy === c.id ? '…' : 'Run'}</button>{' '}
                  <button className="btn ghost sm" onClick={() => openPreview(c)}>Preview</button>{' '}
                  <button className="btn ghost sm" onClick={() => setEdit({ ...c })}>Edit</button>
                </div></td>
              </tr>);
          })}</tbody>
        </table></div>
      )}
      {edit && (
        <Modal onClose={() => setEdit(null)}>
          <h2>{edit.name} — columns &amp; settings</h2>
          <p className="small muted">Leave a column blank to detect it automatically from the header names. Header text must match the sheet (case and spaces are ignored).</p>
          <form className="form-grid" onSubmit={async (e) => {
            e.preventDefault();
            try {
              const body: any = {}; FIELDS.forEach(([k]) => { body[k] = edit[k] ?? ''; });
              await api('PATCH', `admin/companies/${edit.id}`, body); toast('Saved — it will be re-read on the next check'); setEdit(null); load();
            } catch (err: any) { toast(err.message, true); }
          }}>
            {FIELDS.map(([k, label, kind]) => (
              <label key={k} className="field" style={k === 'stageColumns' || k === 'notes' || k === 'link' ? { gridColumn: '1 / -1' } : undefined}>{label}
                {kind === 'select'
                  ? <select value={edit[k] ?? ''} onChange={(e) => setEdit({ ...edit, [k]: e.target.value })}><option value="">Auto-detect</option><option value="MULTI_STAGE">One column per round (MULTI_STAGE)</option><option value="OVERALL_STAGE">One Stage column (OVERALL_STAGE)</option></select>
                  : <input type="text" value={edit[k] ?? ''} onChange={(e) => setEdit({ ...edit, [k]: e.target.value })} />}
              </label>
            ))}
            <div><button className="btn">Save</button> <button type="button" className="btn ghost" onClick={() => setEdit(null)}>Cancel</button></div>
          </form>
        </Modal>
      )}
      {preview && (
        <Modal onClose={() => setPreview(null)}>
          <h2>Mapping preview — {preview.c.name}</h2>
          <p className="small muted">Reads the sheet and shows how it is understood. Nothing is saved.</p>
          {!preview.p && !preview.error && <Empty>Reading the sheet…</Empty>}
          {preview.error && <div className="issues">{preview.error}</div>}
          {preview.p && (
            <>
              <div className="kv">
                <span className="muted">Header row</span><span>{preview.p.headerRow}</span>
                <span className="muted">Format</span><span>{preview.p.mode}</span>
                <span className="muted">Name</span><span>{preview.p.name}</span>
                <span className="muted">Mobile</span><span>{preview.p.mobile}</span>
                <span className="muted">Email</span><span>{preview.p.email}</span>
                {preview.p.stages.map((s: any) => [<span key={s.stage + 'k'} className="muted">Stage “{s.stage}”</span>, <span key={s.stage + 'v'}>{s.column}</span>])}
                <span className="muted">Candidates in sheet</span><span>{preview.p.candidates} ({preview.p.inPool} in the assigned pool — only these are tracked)</span>
              </div>
              {preview.p.sample.length > 0 && <><h2>Pool candidates found (first 5)</h2>
                <table><tbody>{preview.p.sample.map((s: any, i: number) => <tr key={i}><td><b>{s.name}</b></td><td className="small">{Object.entries(s.stages).map(([k, v]) => `${k}: ${v || '—'}`).join(' · ')}</td></tr>)}</tbody></table></>}
              {preview.p.warnings.length > 0 && <><h2>Warnings</h2><ul className="small">{preview.p.warnings.map((w: string, i: number) => <li key={i}>{w}</li>)}</ul></>}
            </>
          )}
        </Modal>
      )}
    </>
  );
}

// ====================================================================== Google account for sheet updates
function loadGsi(): Promise<any> {
  const w = window as any;
  if (w.google?.accounts?.oauth2) return Promise.resolve(w.google);
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client'; s.async = true;
    s.onload = () => resolve(w.google); s.onerror = () => reject(new Error('Could not load Google sign-in.'));
    document.head.appendChild(s);
  });
}

function GoogleAccountPanel({ info, onChange }: { info: any; onChange: (s: any) => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const ga = info.googleAccount ?? {};
  async function connect() {
    setBusy(true);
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
      toast(`Connected ${r.email} — PSM updates are now written to the task sheet`);
      onChange(await api('GET', 'admin/settings'));
    } catch (e: any) { toast(e.message, true); }
    setBusy(false);
  }
  async function disconnect() {
    if (!confirm(`Disconnect ${ga.email}? PSM updates will be saved and wait until an account is connected again.`)) return;
    try { await api('DELETE', 'admin/google-account'); toast('Disconnected'); onChange(await api('GET', 'admin/settings')); } catch (e: any) { toast(e.message, true); }
  }
  return (
    <div className="panel pad" style={{ marginTop: 16 }}>
      <h2>Google account for sheet updates</h2>
      <p className="small">When a PSM clicks <b>Update the sheet</b>, the portal writes Input, Output, Shortlisting Logic and Delivered date &amp; time into the PSM task sheet <b>as this account</b>. Use a company account that can edit the task sheet. Only those 4 cells are ever written; your password is never seen or stored.</p>
      {ga.connected && !(ga.docs && ga.drive) && <div className="alert warn"><div><b>Google Docs and Drive are not both allowed yet.</b> Click <b>Switch account</b>, choose the same account and tick all the boxes. They are needed to read drill-downs and create prep documents.</div></div>}
      {ga.connected ? (
        <div className="toolbar">
          <Pill label="Connected" kind="Active" /> <span><b>{ga.email}</b> <span className="small muted">· since {fmtDateTime(ga.connectedAt)} by {ga.connectedBy}</span></span>
          <span className="spacer" />
          <button className="btn ghost" disabled={busy} onClick={connect}>Switch account</button>
          <button className="btn danger" onClick={disconnect}>Disconnect</button>
        </div>
      ) : ga.available ? (
        <div className="toolbar">
          <button className="btn" disabled={busy} onClick={connect}>{busy ? 'Waiting for Google…' : 'Connect Google account'}</button>
          <span className="small muted">Google may show “Google hasn’t verified this app” — choose <b>Advanced → Go to PSM-Dashboard</b>, then tick all the boxes (Google Sheets, Docs and Drive).</span>
        </div>
      ) : (
        <p className="small" style={{ color: 'var(--warn-ink)' }}>Not available: the server needs GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.</p>
      )}
    </div>
  );
}

// ====================================================================== Sheet link + tab dropdown (all sheets)
/** Paste link → "Load tabs" → pick a tab → a read-only check of that tab (nothing is saved until "Save"). */
function SheetTabPicker({ kind, label, sheet, tab, onSheet, onTab, needs, lockSheet }: {
  kind: 'main' | 'task' | 'assignment' | 'drill'; label: string; sheet: string; tab: string; needs: string;
  onSheet: (v: string) => void; onTab: (v: string) => void; lockSheet?: boolean;
}) {
  const toast = useToast();
  const [tabs, setTabs] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<any>(null);
  async function loadTabs() {
    setBusy(true); setPreview(null);
    try { const r = await api('GET', 'admin/sheet-tabs?link=' + encodeURIComponent(sheet)); setTabs(r.tabs); if (tab && !r.tabs.includes(tab)) onTab(''); }
    catch (e: any) { toast(e.message, true); setTabs(null); }
    setBusy(false);
  }
  async function pick(t: string) {
    onTab(t); setPreview(null);
    if (!t) return;
    setBusy(true);
    try { setPreview({ tab: t, ...(await api('GET', `admin/sheet-preview?kind=${kind}&link=${encodeURIComponent(sheet)}&tab=${encodeURIComponent(t)}`)) }); }
    catch (e: any) { toast(e.message, true); }
    setBusy(false);
  }
  return (
    <div className="sheet-pick">
      <div className="form-grid">
        <label className="field" style={{ gridColumn: 'span 2' }}>{label}
          <input type="text" value={sheet} readOnly={lockSheet} disabled={lockSheet} onChange={(e) => { onSheet(e.target.value); setTabs(null); setPreview(null); }} placeholder="https://docs.google.com/spreadsheets/d/…" /></label>
        <div><button type="button" className="btn ghost" disabled={!sheet || busy} onClick={loadTabs}>{busy && !tabs ? 'Loading…' : 'Load tabs'}</button></div>
      </div>
      {tabs ? (
        <label className="field" style={{ maxWidth: 420 }}>Which tab?
          <select value={tab} onChange={(e) => pick(e.target.value)}>
            <option value="">— choose a tab ({tabs.length}) —</option>
            {tabs.map((t) => <option key={t} value={t}>{t}</option>)}
          </select></label>
      ) : tab ? <div className="small muted">Saved tab: <b>{tab}</b> — click “Load tabs” to change it.</div>
        : sheet ? <div className="small muted">No tab chosen yet — click “Load tabs”.</div> : null}
      {busy && tabs && <div className="small muted">Checking the tab…</div>}
      {preview && (preview.ok ? (
        <div className="write-status WRITTEN" style={{ display: 'block' }}>
          {kind === 'assignment' ? (
            <><b>“{preview.tab}” can be imported.</b> {preview.rows} rows · would add <b>{preview.toAdd}</b> new candidate(s) · {preview.alreadyPresent} already in the portal · {preview.noMentor} without a PSM (added as unassigned)
              {Object.keys(preview.perMentor).length > 0 && <div>Per PSM: {Object.entries(preview.perMentor).map(([k, v]) => `${k} ${v}`).join(', ')}</div>}
              {preview.noMobile > 0 && <div>{preview.noMobile} without a mobile number — added anyway; fill the number in later.</div>}
              {(preview.invalid > 0 || preview.conflicts > 0) && <div>{preview.invalid} row(s) with no usable name or number, {preview.conflicts} with conflicting PSMs — skipped.</div>}</>
          ) : <><b>“{preview.tab}” looks right.</b> {preview.summary}</>}
          {preview.unknownMentors?.length > 0 && <div style={{ color: 'var(--bad-ink)' }}>Not users yet: {preview.unknownMentors.join(', ')} — add them in Users &amp; access with exactly that name.</div>}
          {preview.warnings?.length > 0 && <div className="small">{preview.warnings.join(' · ')}</div>}
          <div className="small">Nothing is saved yet: click <b>Save</b> below.</div>
        </div>
      ) : (
        <div className="write-status FAILED" style={{ display: 'block' }}>
          <b>“{preview.tab}” can’t be used:</b> {preview.error}
          {preview.header?.length > 0 && <div className="small">Its columns: {preview.header.join(' · ')}</div>}
          <div className="small">It needs {needs}.</div>
        </div>
      ))}
    </div>
  );
}

// ====================================================================== Settings & imports
export function SettingsAdmin({ onChanged }: { onChanged: () => void }) {
  const toast = useToast();
  const [s, setS] = useState<any>(null);
  const [form, setForm] = useState({ mainSpreadsheet: '', mainSheetName: '', assignmentSheet: '', assignmentTab: '', taskSheet: '', taskTab: '', companyFromMonth: 'Dec', drillTab: '', dayplanSheet: '', dayplanTab: '> 8' });
  const [onlyMentor, setOnlyMentor] = useState('');
  const [result, setResult] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api('GET', 'admin/settings').then((r) => {
      setS(r);
      setForm({ mainSpreadsheet: r.main_spreadsheet_id, mainSheetName: r.main_sheet_name, assignmentSheet: r.assignment_sheet_id, assignmentTab: r.assignment_sheet_tab,
        taskSheet: r.task_sheet_id, taskTab: r.task_sheet_tab, companyFromMonth: r.company_from_month || 'Dec', drillTab: r.drill_tab || 'Edge Team drill down', dayplanSheet: r.dayplan_sheet_id || '', dayplanTab: r.dayplan_tab || '> 8' });
    }).catch((e) => toast(e.message, true));
  }, [toast]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    try { setS(await api('PUT', 'admin/settings', form)); toast('Settings saved'); } catch (err: any) { toast(err.message, true); }
  }
  async function importAssignments() {
    setBusy(true); setResult(null);
    try { setResult(await api('POST', 'admin/import/assignments', { onlyMentor })); onChanged(); } catch (err: any) { toast(err.message, true); }
    setBusy(false);
  }
  async function importMain() {
    try { const r = await api('POST', 'admin/import/main'); toast(r.message); } catch (err: any) { toast(err.message, true); }
  }
  if (!s) return <Empty>Loading…</Empty>;
  return (
    <>
      <div className="panel pad">
        <h2>Google access</h2>
        <p>Share every company sheet, the Main Spreadsheet and the assignment sheet with <span className="code">{s.serviceAccountEmail || '(service account not configured)'}</span> as <b>Viewer</b>. The portal only ever reads them.</p>
        <p>The <b>PSM task sheet</b> needs <b>Editor</b> access for the same account: the portal writes only Input, Output, Shortlisting Logic and Delivered date &amp; time on a task’s row, when a PSM clicks “Update the sheet”.
          {s.canWrite ? <> Updates are written as <b>{s.writeAccount}</b>.</> : <> <b style={{ color: 'var(--warn-ink)' }}>Right now the portal cannot write</b> — connect a Google account below. PSM updates are saved and written automatically once it is connected.</>}</p>
        <div className="kv small"><span className="muted">Last check</span><span>{s.last_poll_at ? fmtDateTime(s.last_poll_at) : 'never'}</span>
          <span className="muted">Last full check</span><span>{s.last_full_at ? fmtDateTime(s.last_full_at) : 'never'}</span>
          <span className="muted">Task sheet last read</span><span>{s.task_last_read ? fmtDateTime(s.task_last_read) : s.task_sheet_id ? 'not yet' : 'not connected'}</span>
          <span className="muted">Drill-down tab last read</span><span>{s.drill_last_read ? fmtDateTime(s.drill_last_read) : s.task_sheet_id ? 'not yet' : 'not connected'}</span>
          {s.drill_last_error && <><span className="muted">Drill-down tab problem</span><span style={{ color: 'var(--bad)' }}>{s.drill_last_error}</span></>}
          {s.task_last_error && <><span className="muted">Task sheet problem</span><span style={{ color: 'var(--bad)' }}>{s.task_last_error}</span></>}</div>
      </div>
      <GoogleAccountPanel info={s} onChange={setS} />
      <PrepPromptPanel />
      <div className="panel pad" style={{ marginTop: 16 }}>
        <h2>Sheets</h2>
        <form className="form-grid" onSubmit={save}>
          <SheetTabPicker kind="main" label="Main Spreadsheet (company master) link" sheet={form.mainSpreadsheet} tab={form.mainSheetName}
            needs="“Company Name”, “CRP Month” and “Company Sheet Link” columns in the same header row"
            onSheet={(v) => setForm((f) => ({ ...f, mainSpreadsheet: v }))} onTab={(v) => setForm((f) => ({ ...f, mainSheetName: v }))} />
          <SheetTabPicker kind="drill" lockSheet label="Interview prep: the drill-down tab of the PSM sheet (same sheet as above)" sheet={form.taskSheet} tab={form.drillTab}
            needs="“Company Name” and “Prep given by” columns in the same header row (tab “Edge Team drill down”)"
            onSheet={() => undefined} onTab={(v) => setForm((f) => ({ ...f, drillTab: v }))} />
          <label className="field">Watch company sheets from CRP Month
            <select value={form.companyFromMonth} onChange={(e) => setForm((f) => ({ ...f, companyFromMonth: e.target.value }))}>
              {['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'].map((m) => <option key={m}>{m}</option>)}</select>
            <span className="small muted">Only rows of this month and the next three (Dec → Dec, Jan, Feb, Mar) whose <b>Company Sheet Link</b> is filled are watched. Every tab (batch) of that company sheet is checked; the internal sheet is never read.</span></label>
          <SheetTabPicker kind="assignment" label="Assigned-candidates (PSM-wise) sheet link" sheet={form.assignmentSheet} tab={form.assignmentTab}
            needs="a mobile column (Mobile / Mobile Number / Phone…) and a PSM column (Mentor / PSM / Assigned Mentor…) in the same tab"
            onSheet={(v) => setForm((f) => ({ ...f, assignmentSheet: v }))} onTab={(v) => setForm((f) => ({ ...f, assignmentTab: v }))} />
          <SheetTabPicker kind="task" label="PSM task sheet (“Edge Team PC || PSM Task Coordination”) link" sheet={form.taskSheet} tab={form.taskTab}
            needs="“Company Name” and “Task Done by (PSM)” columns in the same header row"
            onSheet={(v) => setForm((f) => ({ ...f, taskSheet: v }))} onTab={(v) => setForm((f) => ({ ...f, taskTab: v }))} />
          <label className="field" style={{ gridColumn: 'span 2' }}>Day plan sheet link (the team’s daily work sheet)
            <input type="text" value={form.dayplanSheet} onChange={(e) => setForm((f) => ({ ...f, dayplanSheet: e.target.value }))} placeholder="https://docs.google.com/spreadsheets/d/…" />
            <span className="small muted">The connected Google account needs <b>Editor</b> access. Needs the columns Date, Owner and Agenda in the first rows.</span></label>
          <label className="field">Day plan tab name
            <input type="text" value={form.dayplanTab} onChange={(e) => setForm((f) => ({ ...f, dayplanTab: e.target.value }))} placeholder="> 8" /></label>
          <div><button className="btn">Save</button></div>
        </form>
      </div>
      <div className="panel pad" style={{ marginTop: 16 }}>
        <h2>Import pools from the assignment sheet</h2>
        <p className="small muted">Adds candidates whose mobile is not in the portal yet, owned by their mentor (mentor names must match users&apos; names). Existing candidates and portal edits are never overwritten. Safe to run again.</p>
        <div className="toolbar">
          <input type="text" placeholder="Only this mentor (optional, e.g. Rakesh)" value={onlyMentor} onChange={(e) => setOnlyMentor(e.target.value)} />
          <button className="btn" disabled={busy} onClick={importAssignments}>{busy ? 'Importing…' : 'Import now'}</button>
          <button className="btn ghost" onClick={importMain}>Import companies from Main Spreadsheet now</button>
        </div>
        {result && (
          <div className="kv small">
            <span className="muted">Added</span><span>{result.added} ({result.unassigned} without a PSM yet)</span>
            <span className="muted">PSM filled in</span><span>{result.filled}</span>
            <span className="muted">Assessment details refreshed</span><span>{result.detailsUpdated ?? 0} candidate(s)</span>
            <span className="muted">Already in the portal</span><span>{result.alreadyPresent}</span>
            <span className="muted">No mentor in the sheet</span><span>{result.noMentor}{result.noMentor > 0 && ' — unassigned ones are in Candidates → Unassigned'}</span>
            {result.mobilesAdded > 0 && <><span className="muted">Mobile numbers filled in</span><span>{result.mobilesAdded}</span></>}
            {result.noMobile?.length > 0 && <><span className="muted">Added without a mobile</span><span><ul className="issues">{result.noMobile.map((c: string, i: number) => <li key={i}>{c}</li>)}</ul></span></>}
            <span className="muted">Per mentor</span><span>{Object.entries(result.perMentor).map(([k, v]) => `${k} ${v}`).join(', ') || '—'}</span>
            {result.unknownMentors.length > 0 && <><span className="muted">Mentors not yet users</span><span style={{ color: 'var(--bad)' }}>{result.unknownMentors.join(', ')} — add them in Users, then import again</span></>}
            {result.conflicts.length > 0 && <><span className="muted">Conflicts (not changed)</span><span><ul className="issues">{result.conflicts.map((c: string, i: number) => <li key={i}>{c}</li>)}</ul></span></>}
            {result.invalid.length > 0 && <><span className="muted">Skipped rows</span><span><ul className="issues">{result.invalid.map((c: string, i: number) => <li key={i}>{c}</li>)}</ul></span></>}
          </div>
        )}
      </div>
    </>
  );
}

// ====================================================================== Audit
export function AuditLog() {
  const toast = useToast();
  const [rows, setRows] = useState<any[] | null>(null);
  useEffect(() => { api('GET', 'admin/audit').then((r) => setRows(r.audit)).catch((e) => toast(e.message, true)); }, [toast]);
  const diff = (b: any, a: any) => !b ? 'created' : Object.keys(a ?? {}).filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k])).map((k) => `${k}: ${b[k] ?? '—'} → ${a[k] ?? '—'}`).join('; ') || '—';
  if (!rows) return <Empty>Loading…</Empty>;
  if (!rows.length) return <Empty>No pool changes yet.</Empty>;
  return (
    <div className="panel table-wrap"><table>
      <thead><tr><th>When</th><th>Who</th><th>Action</th><th>Candidate</th><th>Change</th></tr></thead>
      <tbody>{rows.map((r, i) => <tr key={i}><td className="small">{fmtDateTime(r.at)}</td><td className="small">{r.by}</td><td>{r.action}</td><td>{r.candidate} <span className="small muted">{r.code}</span></td><td className="small">{diff(r.before, r.after)}</td></tr>)}</tbody>
    </table></div>
  );
}
