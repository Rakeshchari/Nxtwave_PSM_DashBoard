'use client';
/**
 * The signed-in app: sidebar navigation, live data, 15-second update checks with pop-ups and browser
 * notifications, and the admin area. Every piece of data comes from the API, which enforces access.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { ago, api, parseIst } from '@/lib/client';
import { AuditLog, CompaniesAdmin, Users } from './Admin';
import { SettingsAdmin } from './Settings';
import { HistoryModal } from './History';
import { Pool } from './Pool';
import { Icon } from './icons';
import { Avatar, Empty, ToastProvider, useToast } from './ui';
import { Tasks } from './Tasks';
import { PrepPage } from './Prep';
import { DayPlanPage } from './DayPlan';
import { AllCompaniesPage } from './AllCompanies';
import { MyCompaniesPage } from './MyCompanies';
import { DrilldownsPage } from './Drilldowns';
import { ApplicationsPage } from './Applications';
import { Candidates, CompanyTracking, FeedItem, NO_FILTERS, Notifications, Overview, PrepOpener, PrepTable, TaskOpener, type Filters } from './Views';

const POLL_MS = 15_000;
const TAB_TITLES: Record<string, string> = {
  overview: 'Overview', notifications: 'Notifications', tasks: 'Shortlisting tasks', prep: 'Interview prep', dayplan: 'Day plan', candidates: 'Candidates', pool: 'Pools', companies: 'Companies', crp: 'All companies', applications: 'Applications',
  preparation: 'Preparation', 'admin-users': 'Users & access', 'admin-companies': 'Companies & sync', 'admin-settings': 'Settings & imports', 'admin-audit': 'Pool change log',
};
type Me = { email: string; name: string; role: 'ADMIN' | 'PSM' };

export default function App() {
  return <ToastProvider><Shell /></ToastProvider>;
}

function Shell() {
  const toast = useToast();
  const [me, setMe] = useState<Me | null>(null);
  const [data, setData] = useState<any>(null);
  const [tab, setTab] = useState('overview');
  const [viewAs, setViewAs] = useState('');
  // Admins who also own a pool switch between the Admin workspace and their own PSM workspace.
  const [mode, setMode] = useState<'admin' | 'psm'>('admin');
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [history, setHistory] = useState<string | null>(null);
  const [taskKey, setTaskKey] = useState<string | null>(null);
  const [prepKey, setPrepKey] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [menu, setMenu] = useState(false);
  const [bell, setBell] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const [rail, setRail] = useState(false);          // sidebar collapsed to an icon rail (desktop)
  const [adminOpen, setAdminOpen] = useState(true); // the Admin group of the sidebar
  const [search, setSearch] = useState('');
  const [dark, setDark] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const [, setTick] = useState(0);
  const since = useRef('');
  const psmMode = !!me && me.role === 'ADMIN' && mode === 'psm';
  const scopeAs = psmMode ? me!.email : viewAs;

  const load = useCallback(async () => {
    try {
      const d = await api('GET', `dashboard${scopeAs ? `?viewAs=${encodeURIComponent(scopeAs)}` : ''}`);
      since.current = d.generatedAt;
      setData(d);
    } catch (e: any) { toast(e.message, true); }
  }, [scopeAs, toast]);

  useEffect(() => {
    api('GET', 'me').then((r) => { if (r.user?.role === 'ADMIN' && localStorage.getItem('psm-mode') === 'psm') setMode('psm'); setMe(r.user); }).catch(() => { window.location.href = '/login'; });
  }, []);
  useEffect(() => { if (me) load(); }, [me, load]);
  useEffect(() => { document.title = (TAB_TITLES[tab] ? TAB_TITLES[tab] + ' · ' : '') + 'PSM Dashboard'; }, [tab]);
  useEffect(() => {
    try { setRail(localStorage.getItem('psm-rail') === '1'); setAdminOpen(localStorage.getItem('psm-admin-open') !== '0'); } catch { /* private mode */ }
  }, []);
  const toggleRail = useCallback(() => setRail((r) => { try { localStorage.setItem('psm-rail', r ? '0' : '1'); } catch { /* ignore */ } return !r; }), []);
  const toggleAdmin = () => setAdminOpen((o) => { try { localStorage.setItem('psm-admin-open', o ? '0' : '1'); } catch { /* ignore */ } return !o; });
  useEffect(() => { // "[" collapses / expands the sidebar (not while typing)
    const k = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key === '[' && !e.ctrlKey && !e.metaKey && !/^(INPUT|TEXTAREA|SELECT)$/.test(t?.tagName ?? '') && !t?.isContentEditable) toggleRail();
    };
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  }, [toggleRail]);
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 8);
    on(); window.addEventListener('scroll', on, { passive: true });
    return () => window.removeEventListener('scroll', on);
  }, []);
  // Pointer spotlight on cards: sets --mx/--my so the CSS glow follows the cursor (no re-render, no layout work).
  useEffect(() => {
    const move = (e: PointerEvent) => {
      const el = (e.target as HTMLElement | null)?.closest?.('.kpi, .co-card, .task-card') as HTMLElement | null;
      if (!el) return;
      const r = el.getBoundingClientRect();
      el.style.setProperty('--mx', `${e.clientX - r.left}px`);
      el.style.setProperty('--my', `${e.clientY - r.top}px`);
    };
    document.addEventListener('pointermove', move, { passive: true });
    return () => document.removeEventListener('pointermove', move);
  }, []);

  // Live updates: every 15 s ask "anything new since I loaded?"; refresh + pop-up when yes.
  useEffect(() => {
    if (!me) return;
    const poll = async () => {
      if (document.hidden || !since.current) return;
      try {
        const u = await api('GET', `updates?since=${encodeURIComponent(since.current)}${scopeAs ? `&viewAs=${encodeURIComponent(scopeAs)}` : ''}`);
        if (u.newCount > 0) {
          // every new item gets its own toast — several can land in the same poll (e.g. an ISE updating several
          // candidates in a row) and none should be silently absorbed into "N new updates: <only the last one>".
          // The server already caps u.latest at the 5 most recent messages; newCount is the true total.
          const shown: string[] = u.latest;
          shown.forEach((line: string) => toast(line));
          if (u.newCount > shown.length) toast(`+${u.newCount - shown.length} more — open Notifications to see all ${u.newCount} new updates.`);
          if ('Notification' in window && Notification.permission === 'granted') {
            try { new Notification(`PSM Dashboard: ${u.newCount} new update${u.newCount > 1 ? 's' : ''}`, { body: u.latest.join('\n') }); } catch { /* ignore */ }
          }
          load();
        } else {
          setData((d: any) => (d ? { ...d, lastSyncAt: u.lastSyncAt, unreadCount: u.unreadCount } : d));
        }
      } catch { /* offline: next poll */ }
    };
    const t = setInterval(poll, POLL_MS);
    // While the portal is open and visible, ask the server to check the sheets every 30 s (the server allows one check per
    // 30 s for everybody and never overlaps two), so changes in sheets nobody can add a script to still show up within ~a minute.
    const ping = async () => {
      if (document.hidden) return;
      try { const r = await api('POST', 'sync/check'); if (r.status !== 'RECENT') poll(); } catch { /* next time */ }
    };
    const t2 = setInterval(ping, 30_000);
    const vis = () => { if (!document.hidden) { poll(); ping(); } };
    document.addEventListener('visibilitychange', vis);
    const clock = setInterval(() => setTick((x) => x + 1), 30_000);
    return () => { clearInterval(t); clearInterval(t2); clearInterval(clock); document.removeEventListener('visibilitychange', vis); };
  }, [me, scopeAs, load, toast]);

  const askNotify = () => { if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {}); };

  async function checkNow() {
    askNotify();
    setChecking(true);
    try {
      const r = await api('POST', 'sync/check');
      toast(r.status === 'RECENT' ? 'Checked less than 30 seconds ago — showing the latest data'
        : r.status === 'SKIPPED_LOCKED' ? 'A check is already running — results appear in a moment'
        : `Checked ${r.read} changed sheet(s): ${r.changes} update(s)` + (r.onboarded?.length ? `, ${r.onboarded.length} new compan${r.onboarded.length > 1 ? 'ies' : 'y'} added` : ''));
      await load();
    } catch (e: any) { toast(e.message, true); }
    setChecking(false);
  }

  async function markRead(ids: string[] | 'ALL') {
    try { const r = await api('POST', 'notifications/read', { ids }); toast(`${r.marked} marked as read`); load(); }
    catch (e: any) { toast(e.message, true); }
  }


  async function logout() {
    await api('POST', 'auth/logout').catch(() => {});
    window.location.href = '/login';
  }

  const go = (t: string, f?: Partial<Filters>) => { setTab(t); setTaskKey(null); setPrepKey(null); setMenu(false); setBell(false); if (f) setFilters({ ...NO_FILTERS, ...f }); window.scrollTo(0, 0); };

  // Theme: OS preference by default; the toggle stores an explicit choice.
  useEffect(() => {
    const saved = localStorage.getItem('psm-theme');
    setDark(saved ? saved === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches);
  }, []);
  function toggleTheme() {
    const next = !dark;
    setDark(next);
    document.documentElement.dataset.theme = next ? 'dark' : 'light';
    localStorage.setItem('psm-theme', next ? 'dark' : 'light');
  }
  // "/" focuses the search box
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const t = e.target;
      if (e.key === '/' && !(t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement)) { e.preventDefault(); searchRef.current?.focus(); }
    };
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  }, []);

  if (!me) return <div className="boot"><div className="sk" style={{ width: 220, height: 14 }} /></div>;
  const realAdmin = me.role === 'ADMIN';
  const isAdmin = realAdmin && !psmMode; // what the UI shows: the admin workspace, or (in PSM mode) a normal PSM view
  const switchMode = (m: 'admin' | 'psm') => {
    if (m === mode) return;
    localStorage.setItem('psm-mode', m); setMode(m); setViewAs(''); setData(null); since.current = '';
    setTab('overview'); setTaskKey(null); setFilters(NO_FILTERS); setMenu(false); window.scrollTo(0, 0);
  };
  const allScope = !!data && data.scope === null;
  const psms: any[] = data?.admin?.psms ?? [];
  const unread = data?.unreadCount || 0;
  const failing: any[] = isAdmin ? [
    ...(data?.admin?.syncHealth ?? []).filter((h: any) => /FAIL/.test(h.lastStatus || '')).map((h: any) => ({ companyId: h.companyId, company: h.company, reason: `last check failed — ${h.errors || 'see Companies & sync'}` })),
    ...(data?.admin?.setupFailures ?? []).map((f: any) => ({ ...f, reason: `could not be set up — ${String(f.reason).slice(0, 180)}` })),
  ] : [];
  const taskIssues: any[] = isAdmin ? data?.admin?.taskIssues ?? [] : [];
  const attention = isAdmin && data?.admin ? (data.admin.unassigned > 0 ? 1 : 0) + (data.admin.dataIssues?.length || 0) + failing.length + taskIssues.length : 0;
  const openTask = (k: string) => { setBell(false); setTab('tasks'); setMenu(false); setTaskKey(k); };
  const openPrep = (k: string) => { setBell(false); setTab('prep'); setMenu(false); setPrepKey(k); };

  const nav: [string, string, string, (string | number)?][] = [
    ['overview', 'Overview', 'home'],
    ['notifications', 'Notifications', 'bell', unread || undefined],
    ['tasks', 'Shortlisting tasks', 'target', data?.tasks?.open || undefined],
    ['prep', 'Interview prep', 'clock', data?.prep?.open || undefined],
    ['drills', 'Drill-downs', 'layers'],
    ['dayplan', 'Day plan', 'pencil'],
    ['candidates', allScope ? 'All candidates' : 'My candidates', 'users'],
    ['pool', isAdmin ? 'Pools' : 'My pool', 'pool'],
    ['applications', 'Applications', 'inbox'],
    ['mycos', 'My companies', 'target'],
    ['crp', 'All companies', 'sheet'],
    ['companies', 'Companies', 'building'],
    ['preparation', 'Preparation', 'book', data?.overview?.preparation || undefined],
  ];
  const adminNav: [string, string, string, (string | number)?][] = [
    ['admin-users', 'Users & access', 'shield'], ['admin-companies', 'Companies & sync', 'sheet', failing.length || undefined],
    ['admin-settings', 'Settings & imports', 'gear'], ['admin-audit', 'Pool change log', 'log'],
  ];
  const SUB: Record<string, string> = {
    overview: allScope ? 'Everything across all PSMs' : 'Your candidates at a glance',
    notifications: 'New shortlisting tasks and status changes from the sheets',
    tasks: allScope ? 'Every company in the PSM task sheet — who has it, what is due' : 'Companies the ISEs assigned to you — update Input, Output and logic here',
    prep: allScope ? 'Interviews from the drill-down sheet — who is preparing whom' : 'Interviews the ISEs assigned to you for prep — record the prep, drilldown and RSA call',
    candidates: 'Every company application of the candidates in scope',
    pool: isAdmin ? 'Who owns which candidate (by mobile number)' : 'Add, edit or remove candidates in your pool',
    companies: 'Progress per company and role',
    applications: 'Which candidates applied to which companies this month',
    drills: 'Every company’s drill-downs — read one, or merge a whole round into one overview',
    mycos: 'The companies of your ISE that are in the pipeline — open one for every number',
    crp: 'Every company in the Main sheet — the ones ISE updated last come first',
    dayplan: allScope ? 'What each PSM logged today' : 'Log what you worked on today — it goes into your row of the day-plan sheet',
    preparation: 'Cleared a round — prepare them for the next one',
    'admin-users': 'Who can sign in, and as what', 'admin-companies': 'Company sheets, mappings and sync health',
    'admin-settings': 'Main Spreadsheet, assignment sheet and imports', 'admin-audit': 'Every pool change: who, when, before → after',
  };
  const title = [...nav, ...adminNav].find((n) => n[0] === tab)?.[1] ?? '';
  const NAV_ICON: Record<string, string> = Object.fromEntries([...nav, ...adminNav].map((n) => [n[0], n[2]]));
  const area = tab.startsWith('admin') ? 'Admin' : psmMode ? 'My PSM work' : 'Workspace';
  // The top bar only shows what the current page can use: the global candidate search and "view as" are
  // meaningless on the pool and notification pages (they have their own search), on the admin pages, and on tasks.
  const showSearch = ['overview', 'candidates', 'companies', 'preparation'].includes(tab);
  const showViewAs = isAdmin && ['overview', 'notifications', 'tasks', 'prep', 'dayplan', 'applications', 'candidates', 'companies', 'preparation', 'mycos'].includes(tab);
  const viewingAs = psms.find((p) => p.email === viewAs);
  const lastSync = parseIst(data?.lastSyncAt);
  const stale = !lastSync || Date.now() - lastSync.getTime() > 5 * 60_000;
  const navBtn = ([k, label, icon, badge]: [string, string, string, (string | number)?]) => (
    <button key={k} className={'nav' + (tab === k ? ' active' : '')} onClick={() => go(k)} title={rail ? label : undefined}
      aria-current={tab === k ? 'page' : undefined} aria-label={rail ? label : undefined}>
      <Icon name={icon} size={18} /><span className="lbl">{label}</span>
      {badge ? <span className={'badge' + (k === 'admin-companies' ? ' badge-bad' : '')}>{badge}</span> : null}
    </button>
  );

  return (
    <TaskOpener.Provider value={openTask}>
    <PrepOpener.Provider value={openPrep}>
    <div className={'shell' + (rail ? ' rail' : '')}>
      <aside className={'side' + (menu ? ' open' : '')}>
        <div className="brand"><span className="brand-mark">PD</span><div className="brand-text"><b>PSM Dashboard</b><small>Placements, live</small></div>
          <button className="rail-toggle" onClick={toggleRail} aria-label={rail ? 'Expand sidebar' : 'Collapse sidebar'} title={(rail ? 'Expand' : 'Collapse') + ' sidebar  ['}>
            <Icon name="chevL" size={16} /></button></div>
        {realAdmin && (
          <div className="mode-switch" role="tablist" aria-label="Workspace">
            <button role="tab" aria-selected={!psmMode} className={!psmMode ? 'on' : ''} onClick={() => switchMode('admin')} title="Admin workspace"><Icon name="shield" size={15} /><span>Admin</span></button>
            <button role="tab" aria-selected={psmMode} className={psmMode ? 'on' : ''} onClick={() => switchMode('psm')} title="My PSM work"><Icon name="user" size={15} /><span>My PSM work</span></button>
          </div>
        )}
        <div className="nav-group">{psmMode ? 'My PSM work' : 'Workspace'}</div>
        {nav.map(navBtn)}
        {isAdmin && (
          <button className="nav-group nav-group-btn" onClick={toggleAdmin} aria-expanded={adminOpen || tab.startsWith('admin')}>
            <span>Admin</span><Icon name="chevD" size={14} className={adminOpen || tab.startsWith('admin') ? '' : 'rot'} /></button>)}
        {isAdmin && (adminOpen || tab.startsWith('admin')) && <div className="nav-sub">{adminNav.map(navBtn)}</div>}
        <div className="side-foot">
          <Avatar name={me.name} />
          <div className="who"><b>{me.name}</b><span title={me.email}>{realAdmin ? (psmMode ? 'Admin · PSM view' : 'Admin') : 'PSM'} · {me.email}</span></div>
          <button className="btn ghost icon" title="Sign out" aria-label="Sign out" onClick={logout}><Icon name="logout" size={16} /></button>
        </div>
      </aside>
      <div className="main">
        <header className={'top' + (scrolled ? ' scrolled' : '')} data-tab={tab}>
          <button className="btn ghost icon menu-btn" aria-label="Menu" onClick={() => setMenu(!menu)}><Icon name="menu" size={18} /></button>
          <span className="top-ico" aria-hidden="true"><Icon name={NAV_ICON[tab] ?? 'home'} size={20} /></span>
          <div className="top-title" key={tab}>
            <div className="eyebrow">{area}{viewingAs && showViewAs ? <> · <b>viewing as {viewingAs.name}</b></> : null}</div>
            <h1>{title}</h1><div className="sub">{SUB[tab]}</div>
          </div>
          <div className="top-right">
            {showSearch && (
              <form className="search" onSubmit={(e) => { e.preventDefault(); go('candidates', { q: search }); }}>
                <Icon name="search" size={16} />
                <input type="search" placeholder="Search candidates…   /" value={search} ref={searchRef} onChange={(e) => setSearch(e.target.value)} />
              </form>
            )}
            {showViewAs && (
              <select value={viewAs} onChange={(e) => setViewAs(e.target.value)} aria-label="View as">
                <option value="">All PSMs</option>
                {psms.map((p) => <option key={p.email} value={p.email}>View as {p.name}{p.role === 'ADMIN' ? ' (admin)' : ''}</option>)}
              </select>
            )}
            <span className={'live' + (stale ? ' stale' : '')} title="Company sheets are checked automatically every minute">
              <i />{data?.lastSyncAt ? `Live · ${ago(data.lastSyncAt)}` : 'Waiting for first check'}
            </span>
            <button className="btn ghost icon" title="Check sheets now" aria-label="Check sheets now" disabled={checking} onClick={checkNow}>
              <Icon name="refresh" size={17} className={checking ? 'spin' : ''} /></button>
            <div className="rel">
              <button className="btn ghost icon" aria-label="Notifications" onClick={() => setBell(!bell)}><Icon name="bell" size={17} /></button>
              {unread > 0 && <span className="badge bell-dot">{unread > 99 ? '99+' : unread}</span>}
              {bell && data && (
                <div className="pop" onMouseLeave={() => setBell(false)}>
                  <div className="panel-head"><h3>Notifications</h3><span className="muted">{unread} unread</span><span className="spacer" />
                    {unread > 0 && !allScope && <button className="link small" onClick={() => markRead('ALL')}>Mark all read</button>}</div>
                  {data.notifications.length ? <div className="feed">{data.notifications.slice(0, 6).map((n: any) => (
                    <FeedItem key={n.id} n={n} openHistory={(m) => { setBell(false); setHistory(m); }} allScope={allScope} markRead={markRead} />))}</div>
                    : <Empty icon="inbox">No notifications yet.</Empty>}
                  <div style={{ padding: 10, textAlign: 'center', borderTop: '1px solid var(--line-2)' }}>
                    <button className="link small" onClick={() => go('notifications')}>Open all notifications</button></div>
                </div>
              )}
            </div>
            <button className="btn ghost icon" title="Light / dark" aria-label="Toggle theme" onClick={toggleTheme}><Icon name={dark ? 'sun' : 'moon'} size={17} /></button>
          </div>
        </header>
        <main className="content" onClick={() => { if (menu) setMenu(false); }}>
          {!data && !tab.startsWith('admin') ? (
            <div className="grid kpis">{Array.from({ length: 8 }).map((_, i) => <div key={i} className="sk" style={{ height: 118 }} />)}</div>
          ) : (
            <div className="page" key={mode + ':' + tab}>
              {isAdmin && tab === 'overview' && attention > 0 && (
                <div className="alert" style={{ marginBottom: 18 }}>
                  <Icon name="shield" size={18} />
                  <div style={{ flex: 1 }}>
                    <b>Needs attention</b>
                    {data.admin.unassigned > 0 && <div><button className="link" onClick={() => go('pool')}>{data.admin.unassigned} candidate(s) have no PSM</button> — their updates are recorded, but nobody is notified until they are assigned.</div>}
                    {failing.map((h: any) => (
                      <div key={h.companyId + h.reason}><button className="link" onClick={() => go('admin-companies')}>{h.company}</button>: {h.reason}</div>))}
                    {taskIssues.slice(0, 6).map((t: any) => (
                      <div key={t.company + t.psm}><button className="link" onClick={() => go('tasks')}>{t.company}</button>: task sheet says “{t.psm}”, which matches no user — add them in <button className="link" onClick={() => go('admin-users')}>Users &amp; access</button> with exactly that name.</div>))}
                    {data.admin.dataIssues.slice(0, 8).map((d: string, i: number) => <div key={i} className="small">{d}</div>)}
                  </div>
                </div>
              )}
              {tab === 'overview' && <Overview data={data} openHistory={setHistory} allScope={allScope} go={go} markRead={markRead} me={me} />}
              {tab === 'tasks' && <Tasks key={mode + scopeAs} scopeAs={scopeAs} adminView={isAdmin} stamp={data.generatedAt} onChanged={load} openKey={taskKey} setOpenKey={setTaskKey} />}
              {tab === 'prep' && <PrepPage key={mode + scopeAs} scopeAs={scopeAs} adminView={isAdmin} stamp={data.generatedAt} onChanged={load} openKey={prepKey} setOpenKey={setPrepKey} />}
              {tab === 'applications' && <ApplicationsPage key={mode + scopeAs} scopeAs={isAdmin ? scopeAs : me.email} openHistory={setHistory} stamp={data.generatedAt} />}
              {tab === 'drills' && <DrilldownsPage stamp={data.generatedAt} />}
              {tab === 'mycos' && <MyCompaniesPage key={mode + scopeAs} scopeAs={isAdmin ? scopeAs : ''} stamp={data.generatedAt} />}
              {tab === 'crp' && <AllCompaniesPage stamp={data.generatedAt} />}
              {tab === 'dayplan' && <DayPlanPage key={mode + scopeAs} scopeAs={scopeAs} adminView={isAdmin} myEmail={me.email} stamp={data.generatedAt} />}
              {tab === 'notifications' && <Notifications data={data} openHistory={setHistory} allScope={allScope} markRead={markRead} />}
              {tab === 'candidates' && <Candidates data={data} openHistory={setHistory} allScope={allScope} filters={filters} setFilters={setFilters} />}
              {tab === 'pool' && <Pool key={mode} me={{ ...me, role: isAdmin ? 'ADMIN' : 'PSM' }} psms={psms} openHistory={setHistory} onChanged={load} />}
              {tab === 'companies' && <CompanyTracking data={data} openHistory={setHistory} allScope={allScope} go={go} />}
              {tab === 'preparation' && <PrepTable rows={data.preparation} openHistory={setHistory} allScope={allScope} />}
              {tab === 'admin-users' && <Users me={me} />}
              {tab === 'admin-companies' && <CompaniesAdmin onChanged={load} />}
              {tab === 'admin-settings' && <SettingsAdmin onChanged={load} />}
              {tab === 'admin-audit' && <AuditLog />}
            </div>
          )}
        </main>
      </div>
      {history && <HistoryModal mobile={history} onClose={() => setHistory(null)} />}
    </div>
    </PrepOpener.Provider>
    </TaskOpener.Provider>
  );
}
