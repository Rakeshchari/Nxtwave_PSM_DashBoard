'use client';
import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import { ago, fmtDate, fmtDateTime, parseIst, showMobile } from '@/lib/client';
import { DailyBars, Funnel, Ring, StackBar, type Part } from './charts';
import { Icon } from './icons';
import { Avatar, CountUp, Empty, Person, Pill, Transition, colorFor, initials, outcomeOf } from './ui';

/** Opens a shortlisting task (Phase 2); provided by the App shell so every feed can link to a task. */
export const TaskOpener = createContext<(key: string) => void>(() => {});
export const PrepOpener = createContext<(key: string) => void>(() => {});

export type Filters = { q: string; company: string; overall: string; group: string };
export const NO_FILTERS: Filters = { q: '', company: '', overall: '', group: '' };
const GROUPS: Record<string, string[]> = {
  'Screening & Assessment': ['Screening', 'Assessment'],
  'Technical & Managerial': ['Technical', 'Managerial'],
  'HR & Final': ['HR', 'Final'],
  Other: ['Other'],
};
const NOT_YET = 'Not in a company yet';
const OVERALL = ['Hired', 'In Progress', 'On Hold', 'Selected', 'Rejected', 'Not Started', 'Not Shortlisted', NOT_YET];
const OVERALL_CLS: Record<string, string> = { Hired: 'c-good', 'In Progress': 'c-info', 'On Hold': 'c-warn', Selected: 'c-good', Rejected: 'c-bad', 'Not Started': 'c-neutral', 'Not Shortlisted': 'c-bad', [NOT_YET]: 'c-neutral' };
/** A pool candidate who is in no company sheet yet has no application: show that, not an outcome. */
const overallOf = (r: any) => (r.hired ? 'Hired' : r.company ? r.overall : NOT_YET);
const PILL_KIND: Record<string, string> = { [NOT_YET]: 'x', 'Not Started': 'x' };

interface Common { data: any; openHistory: (mobile: string) => void; allScope: boolean }
type Go = (tab: string, f?: Partial<Filters>) => void;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function greeting() {
  const h = Number(new Date().toLocaleString('en-US', { hour: 'numeric', hour12: false, timeZone: 'Asia/Kolkata' }));
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

export function overallParts(rows: any[]): Part[] {
  const n: Record<string, number> = {};
  rows.filter((r) => r.company).forEach((r) => { n[r.overall] = (n[r.overall] ?? 0) + 1; });
  return OVERALL.filter((k) => k !== NOT_YET && (n[k] || ['In Progress', 'On Hold', 'Selected', 'Rejected'].includes(k))).map((k) => ({ label: k, value: n[k] ?? 0, cls: OVERALL_CLS[k] }));
}

// ====================================================================== Overview
export function Overview({ data, openHistory, allScope, go, markRead, me }: Common & { go: Go; markRead: (ids: string[] | 'ALL') => void; me: { name: string } }) {
  const o = data.overview;
  const rows: any[] = data.candidates;
  const apps = rows.filter((r) => r.company);
  const people = new Set(apps.map((r) => r.mobile)).size;
  const hiredNow = (data.hires ?? []) as any[];
  const kpis: [string, number, string, string, () => void, string?][] = [
    [allScope ? 'Candidates in pools' : 'Assigned to you', o.totalAssigned, 'users', 'tone-info', () => go('pool'), `${people} found in company sheets`],
    ['Shortlisted', o.shortlisted, 'spark', 'tone-info', () => go('candidates')],
    ['In screening', o.inScreening, 'layers', 'tone-neutral', () => go('candidates', { group: 'Screening & Assessment' })],
    ['In technical rounds', o.inTechnical, 'target', 'tone-neutral', () => go('candidates', { group: 'Technical & Managerial' })],
    ['In HR / final', o.inHrFinal, 'user', 'tone-neutral', () => go('candidates', { group: 'HR & Final' })],
    ['Selected', o.selected, 'trophy', 'tone-good', () => go('candidates', { overall: 'Selected' })],
    ['Rejected', o.rejected, 'x', 'tone-bad', () => go('candidates', { overall: 'Rejected' })],
    ['Hired', hiredNow.length, 'trophy', 'tone-good', () => go('candidates', { overall: 'Hired' }),
      allScope ? 'all companies' : `${hiredNow.filter((h) => h.mine).length} yours · ${hiredNow.filter((h) => !h.mine).length} from your companies`],
    ['Need preparation', o.preparation, 'book', 'tone-warn', () => go('preparation')],
  ];
  const decided = o.selected + o.rejected;
  const companies: any[] = data.companies;
  const firstName = String(me.name || '').split(' ')[0];

  return (
    <>
      <div className="hero">
        <Avatar name={me.name} lg />
        <div>
          <h2>{greeting()}, {firstName}</h2>
          <p>{allScope ? 'Team view' : 'Your pool'} · {people} candidate{people === 1 ? '' : 's'} in {apps.length} application{apps.length === 1 ? '' : 's'} across {companies.length} compan{companies.length === 1 ? 'y' : 'ies'}</p>
        </div>
        <div className="spacer" />
        {data.unreadCount > 0 && (
          <button className="btn" onClick={() => go('notifications')}><Icon name="bell" size={16} /> {data.unreadCount} new update{data.unreadCount > 1 ? 's' : ''}</button>
        )}
      </div>

      <div className="grid kpis">
        {kpis.map(([label, n, icon, tone, fn, hint]) => (
          <button key={label} className={'card kpi ' + tone} onClick={fn}>
            <div className="ico"><Icon name={icon} size={18} /></div>
            <div className="num"><CountUp value={n} /></div>
            <div className="lbl">{label}</div>
            {hint && <div className="hint">{hint}</div>}
          </button>
        ))}
      </div>

      <div className="grid two mt">
        <section className="panel">
          <div className="panel-head"><h3>Pipeline</h3><span className="muted">where tracked candidates are now · click a row to open</span></div>
          <div className="panel-body">
            <Funnel rows={[
              { label: 'Shortlisted', value: o.shortlisted, onClick: () => go('candidates'), hint: 'shortlisted by companies' },
              { label: 'Screening', value: o.inScreening, onClick: () => go('candidates', { group: 'Screening & Assessment' }), hint: 'in screening / assessment' },
              { label: 'Technical', value: o.inTechnical, onClick: () => go('candidates', { group: 'Technical & Managerial' }), hint: 'in technical / managerial rounds' },
              { label: 'HR / Final', value: o.inHrFinal, onClick: () => go('candidates', { group: 'HR & Final' }), hint: 'in HR / final rounds' },
              { label: 'Selected', value: o.selected, onClick: () => go('candidates', { overall: 'Selected' }), hint: 'selected' },
            ]} />
          </div>
        </section>
        <section className="panel">
          <div className="panel-head"><h3>Outcomes</h3><span className="muted">per application</span></div>
          <div className="panel-body">
            <div className="big-donut">
              <Ring value={o.selected} total={decided} />
              <div>
                <div className="ring-label">{o.selected}<span className="muted" style={{ fontSize: 16, fontWeight: 600 }}> / {decided}</span></div>
                <div className="muted small">selected of decided (selected + rejected)</div>
              </div>
            </div>
            <div className="mt"><StackBar parts={overallParts(rows)} tall /></div>
          </div>
        </section>
      </div>

      <div className="grid two mt">
        <section className="panel">
          <div className="panel-head"><h3>Recent activity</h3><span className="spacer" />
            <button className="link small" onClick={() => go('notifications')}>View all</button></div>
          {data.notifications.length ? (
            <div className="feed">{data.notifications.slice(0, 6).map((n: any) => <FeedItem key={n.id} n={n} openHistory={openHistory} allScope={allScope} markRead={markRead} />)}</div>
          ) : <Empty icon="inbox">No updates yet. They appear here within a minute or two of an ISE updating a company sheet.</Empty>}
        </section>
        <div className="grid" style={{ alignContent: 'start' }}>
          <section className="panel">
            <div className="panel-head"><h3>Updates per day</h3><span className="muted">last 14 days</span></div>
            <div className="panel-body"><DailyBars timestamps={data.notifications.map((n: any) => n.createdAt)} /></div>
          </section>
          <section className="panel">
            <div className="panel-head"><h3>Companies</h3><span className="spacer" /><button className="link small" onClick={() => go('companies')}>View all</button></div>
            <div className="panel-body" style={{ display: 'grid', gap: 14 }}>
              {companies.length ? companies.slice(0, 5).map((c) => (
                <div key={c.company + c.role + c.jobId} style={{ cursor: 'pointer' }} onClick={() => go('candidates', { company: c.company })}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6, gap: 8 }}>
                    <span><b>{c.company}</b> <span className="muted small">{c.role}</span></span><span className="small muted tnum">{c.candidates}</span>
                  </div>
                  <StackBar legend={false} parts={companyParts(c)} />
                </div>
              )) : <Empty icon="building">None of {allScope ? 'the' : 'your'} candidates are in a monitored company sheet yet.</Empty>}
              {companies.length > 0 && <div className="legend" style={{ marginTop: 0 }}>{companyParts(companies[0]).map((p) => <span key={p.label}><i className={p.cls} />{p.label}</span>)}</div>}
            </div>
          </section>
        </div>
      </div>

      <section className="panel mt">
        <div className="panel-head"><h3>Preparation required</h3><span className="muted">cleared a round · next round coming</span><span className="spacer" />
          <button className="link small" onClick={() => go('preparation')}>View all</button></div>
        <PrepTable rows={data.preparation.slice(0, 5)} openHistory={openHistory} allScope={allScope} bare />
      </section>
    </>
  );
}

function companyParts(c: any): Part[] {
  const other = Math.max(0, c.candidates - c.inProgress - c.onHold - c.selected - c.rejected);
  return [
    { label: 'In progress', value: c.inProgress, cls: 'c-info' }, { label: 'On hold', value: c.onHold, cls: 'c-warn' },
    { label: 'Selected', value: c.selected, cls: 'c-good' }, { label: 'Rejected', value: c.rejected, cls: 'c-bad' },
    { label: 'Not started', value: other, cls: 'c-neutral' },
  ];
}

// ====================================================================== Notifications
export function FeedItem({ n, openHistory, allScope, markRead }: { n: any; openHistory: (m: string) => void; allScope: boolean; markRead: (ids: string[]) => void }) {
  const openTask = useContext(TaskOpener);
  const openPrep = useContext(PrepOpener);
  if (n.type === 'COMPANY_CLOSED') {
    const [ico, cls] = /nxtwave/i.test(n.next || '') ? ['trophy', 'tone-good'] : /other/i.test(n.next || '') ? ['x', 'tone-bad'] : ['building', 'tone-neutral'];
    return (
      <div className={'feed-item ' + cls + (n.read ? '' : ' unread')}>
        <div className="ico"><Icon name={ico} size={17} /></div>
        <div className="what">
          <div className="line1"><b>{n.company}</b><span className="muted" style={{ fontWeight: 500 }}> · position closed</span></div>
          <div className="line2">{n.message}</div>
          <div className="meta">{[allScope ? `PSM: ${n.psm}` : '', fmtDateTime(n.createdAt)].filter(Boolean).join(' · ')}</div>
        </div>
        <div className="when">
          <span title={fmtDateTime(n.createdAt)}>{ago(n.createdAt)}</span>
          {!n.read && <button className="btn ghost sm" onClick={() => markRead([n.id])}>Mark read</button>}
        </div>
      </div>
    );
  }
  if (n.type === 'PREP_ASSIGNED' || n.type === 'PREP_RESCHEDULED') {
    const resched = n.type === 'PREP_RESCHEDULED';
    return (
      <div className={'feed-item tone-warn' + (n.read ? '' : ' unread')}>
        <div className="ico"><Icon name="clock" size={17} /></div>
        <div className="what">
          <div className="line1">
            <button className="link" style={{ color: 'var(--text)' }} onClick={() => n.prepKey && openPrep(n.prepKey)}>{n.candidate || 'Candidate'}</button>
            <span className="muted" style={{ fontWeight: 500 }}> · {n.company} · {resched ? 'interview rescheduled' : 'interview prep'}</span>
          </div>
          <div className="line2">{n.mobile ? `${showMobile(n.mobile)} · ` : ''}{n.stage || 'Interview'}{n.next ? <> · <b style={{ fontWeight: 600, color: 'var(--text)' }}>status: {n.next}</b></> : null}</div>
          <div className="meta">{String(n.message || '').replace(/^Prep request: [^·]*· [^—·]*(— )?/, '')}</div>
          <div className="meta">{[allScope ? `PSM: ${n.psm}` : '', fmtDateTime(n.createdAt)].filter(Boolean).join(' · ')}</div>
          {n.prepKey && <div className="action"><button className="link small" onClick={() => openPrep(n.prepKey)}>Open prep — interview details, update the sheet</button></div>}
        </div>
        <div className="when">
          <span title={fmtDateTime(n.createdAt)}>{ago(n.createdAt)}</span>
          {!n.read && <button className="btn ghost sm" onClick={() => markRead([n.id])}>Mark read</button>}
        </div>
      </div>
    );
  }
  if (n.type === 'TASK_ASSIGNED') {
    return (
      <div className={'feed-item tone-info' + (n.read ? '' : ' unread')}>
        <div className="ico"><Icon name="target" size={17} /></div>
        <div className="what">
          <div className="line1">
            <button className="link" style={{ color: 'var(--text)' }} onClick={() => n.taskKey && openTask(n.taskKey)}>{n.company}</button>
            <span className="muted" style={{ fontWeight: 500 }}> · new shortlisting task</span>
          </div>
          <div className="line2">{n.role || 'Tech stack not given'}{n.next ? <> · <b style={{ fontWeight: 600, color: 'var(--text)' }}>deadline {n.next}</b></> : null}</div>
          <div className="meta">{[allScope ? `PSM: ${n.psm}` : '', fmtDateTime(n.createdAt)].filter(Boolean).join(' · ')}</div>
          {n.taskKey && <div className="action"><button className="link small" onClick={() => openTask(n.taskKey)}>Open task — HubSpot, internal sheet, JD, remarks</button></div>}
        </div>
        <div className="when">
          <span title={fmtDateTime(n.createdAt)}>{ago(n.createdAt)}</span>
          {!n.read && <button className="btn ghost sm" onClick={() => markRead([n.id])}>Mark read</button>}
        </div>
      </div>
    );
  }
  if (n.type === 'PC_STAGE') {
    const o = outcomeOf(n.next);
    const [ico, cls] = o === 'Selected' ? ['check', 'tone-good'] : o === 'Rejected' ? ['x', 'tone-bad'] : o === 'OnHold' ? ['clock', 'tone-warn'] : ['refresh', 'tone-neutral'];
    return (
      <div className={'feed-item ' + cls + (n.read ? '' : ' unread')}>
        <div className="ico"><Icon name={ico} size={17} /></div>
        <div className="what">
          <div className="line1"><b>{n.candidate}</b><span className="muted" style={{ fontWeight: 500 }}> · {n.company} · your PC’s company</span></div>
          <div className="line2"><b style={{ fontWeight: 600, color: 'var(--text)' }}>{n.stage}</b>&nbsp; <Transition prev={n.prev} next={n.next} /></div>
          <div className="meta">{[showMobile(n.mobile), n.role, allScope ? `PSM: ${n.psm}` : '', fmtDateTime(n.createdAt)].filter(Boolean).join(' · ')}</div>
        </div>
        <div className="when">
          <span title={fmtDateTime(n.createdAt)}>{ago(n.createdAt)}</span>
          {!n.read && <button className="btn ghost sm" onClick={() => markRead([n.id])}>Mark read</button>}
        </div>
      </div>
    );
  }
  if (n.type === 'APPLIED' || n.type === 'APPLIED_SUMMARY' || n.type === 'NOT_SHORTLISTED') {
    const no = n.type === 'NOT_SHORTLISTED';
    return (
      <div className={'feed-item ' + (no ? 'tone-bad' : 'tone-info') + (n.read ? '' : ' unread')}>
        <div className="ico"><Icon name={no ? 'x' : 'inbox'} size={17} /></div>
        <div className="what">
          <div className="line1">
            {n.mobile ? <button className="link" style={{ color: 'var(--text)' }} onClick={() => openHistory(n.mobile)}>{n.candidate || n.mobile}</button> : <b>Applications</b>}
            {n.company ? <span className="muted" style={{ fontWeight: 500 }}> · {n.company}</span> : null}
          </div>
          <div className="line2">{n.type === 'APPLIED' ? 'Applied to this company' : no ? <b style={{ fontWeight: 600, color: 'var(--text)' }}>Not shortlisted (rejected)</b> : n.message}</div>
          <div className="meta">{[n.role, allScope ? `PSM: ${n.psm}` : '', fmtDateTime(n.createdAt)].filter(Boolean).join(' · ')}</div>
        </div>
        <div className="when">
          <span title={fmtDateTime(n.createdAt)}>{ago(n.createdAt)}</span>
          {!n.read && <button className="btn ghost sm" onClick={() => markRead([n.id])}>Mark read</button>}
        </div>
      </div>
    );
  }
  const out = n.type === 'NEW_APPLICATION' ? '' : outcomeOf(n.next);
  const [icon, tone] = n.type === 'NEW_APPLICATION' ? ['spark', 'tone-info'] : out === 'Selected' ? ['check', 'tone-good'] : out === 'Rejected' ? ['x', 'tone-bad'] : out === 'OnHold' ? ['clock', 'tone-warn'] : ['refresh', 'tone-neutral'];
  return (
    <div className={'feed-item ' + tone + (n.read ? '' : ' unread')}>
      <div className="ico"><Icon name={icon} size={17} /></div>
      <div className="what">
        <div className="line1">
          <button className="link" style={{ color: 'var(--text)' }} onClick={() => openHistory(n.mobile)}>{n.candidate || n.mobile}</button>
          <span className="muted" style={{ fontWeight: 500 }}> · {n.company}</span>
        </div>
        <div className="line2">
          {n.type === 'NEW_APPLICATION' ? <>Shortlisted for this company</> : <><b style={{ fontWeight: 600, color: 'var(--text)' }}>{n.stage}</b>&nbsp; <Transition prev={n.prev} next={n.next} /></>}
        </div>
        <div className="meta">{[n.role, allScope ? `PSM: ${n.psm}` : '', fmtDateTime(n.createdAt)].filter(Boolean).join(' · ')}</div>
        {n.action && <div className="action"><Icon name="book" size={14} /> {n.action}</div>}
      </div>
      <div className="when">
        <span title={fmtDateTime(n.createdAt)}>{ago(n.createdAt)}</span>
        {!n.read && <button className="btn ghost sm" onClick={() => markRead([n.id])}>Mark read</button>}
      </div>
    </div>
  );
}

function dayLabel(ts: string) {
  const d = parseIst(ts);
  if (!d) return 'Earlier';
  const k = (x: Date) => x.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const now = new Date();
  if (k(d) === k(now)) return 'Today';
  if (k(d) === k(new Date(now.getTime() - 86_400_000))) return 'Yesterday';
  return fmtDate(ts);
}

/**
 * Notifications as a compact inbox: tabs on top, one slim row per notification, and many people applying to the same
 * company folded into one row. Click a row to open it (and mark it read).
 */
const NOTE_GROUPS = [
  { id: 'prep', label: 'Interview prep', icon: 'clock', types: ['PREP_ASSIGNED', 'PREP_RESCHEDULED'], action: true },
  { id: 'tasks', label: 'Shortlisting', icon: 'target', types: ['TASK_ASSIGNED'], action: true },
  { id: 'updates', label: 'Candidate updates', icon: 'refresh', types: ['NEW_APPLICATION', 'STAGE_CHANGE', 'HIRED'], action: false },
  { id: 'pc', label: 'PC’s companies', icon: 'building', types: ['PC_STAGE', 'COMPANY_CLOSED'], action: false },
  { id: 'apps', label: 'Applications', icon: 'inbox', types: ['APPLIED', 'APPLIED_SUMMARY', 'NOT_SHORTLISTED'], action: false },
] as const;
const groupOfNote = (n: any) => NOTE_GROUPS.find((g) => (g.types as readonly string[]).includes(n.type))?.id ?? 'updates';
const kindOf = (n: any) => (n.type === 'NEW_APPLICATION' ? 'New' : n.type === 'HIRED' ? 'Hired' : outcomeOf(n.next) || 'Other');

/** What a notification says, in one slim row. */
function describeNote(n: any): { icon: string; tone: string; title: string; sub: string; detail: ReactNode } {
  const who = n.candidate || n.mobile || 'Candidate';
  const o = outcomeOf(n.next);
  const stageTone = o === 'Selected' ? ['check', 'good'] : o === 'Rejected' ? ['x', 'bad'] : o === 'OnHold' ? ['clock', 'warn'] : ['refresh', 'neutral'];
  switch (n.type) {
    case 'PREP_ASSIGNED': return { icon: 'clock', tone: 'warn', title: who, sub: `${n.company || ''} · ${n.stage || 'Interview'} prep`, detail: String(n.message || '').replace(/^Prep request: [^·]*· [^—·]*(— )?/, '') };
    case 'PREP_RESCHEDULED': return { icon: 'clock', tone: 'warn', title: who, sub: `${n.company || ''} · interview rescheduled`, detail: n.message };
    case 'TASK_ASSIGNED': return { icon: 'target', tone: 'info', title: n.company || 'Company', sub: 'new shortlisting task', detail: [n.role, n.next && `deadline ${n.next}`].filter(Boolean).join(' · ') };
    case 'PC_STAGE': return { icon: stageTone[0], tone: stageTone[1], title: who, sub: `${n.company} · PC`, detail: <><b>{n.stage}</b>&nbsp; <Transition prev={n.prev} next={n.next} /></> };
    case 'COMPANY_CLOSED': {
      const [ico, tone] = /nxtwave/i.test(n.next || '') ? ['trophy', 'good'] : /other/i.test(n.next || '') ? ['x', 'bad'] : ['building', 'neutral'];
      return { icon: ico, tone, title: n.company || 'Company', sub: 'position closed', detail: n.message };
    }
    case 'NEW_APPLICATION': return { icon: 'spark', tone: 'info', title: who, sub: n.company || '', detail: ['Shortlisted', n.role].filter(Boolean).join(' · ') };
    case 'HIRED': return { icon: 'trophy', tone: 'good', title: who, sub: n.company || '', detail: ['Hired', n.role].filter(Boolean).join(' · ') };
    case 'APPLIED': return { icon: 'inbox', tone: 'info', title: who, sub: n.company || '', detail: ['Applied', n.role].filter(Boolean).join(' · ') };
    case 'NOT_SHORTLISTED': return { icon: 'x', tone: 'bad', title: who, sub: n.company || '', detail: 'Not shortlisted' };
    case 'APPLIED_SUMMARY': return { icon: 'inbox', tone: 'info', title: 'Applications', sub: n.company || '', detail: n.message };
    default: return { icon: stageTone[0], tone: stageTone[1], title: who, sub: n.company || '', detail: <><b>{n.stage}</b>&nbsp; <Transition prev={n.prev} next={n.next} /></> };
  }
}

function NoteRow({ n, open, markRead }: { n: any; open?: () => void; markRead: (ids: string[]) => void }) {
  const d = describeNote(n);
  const go = () => { if (!n.read) markRead([n.id]); open?.(); };
  return (
    <div className={'nr' + (n.read ? '' : ' unread') + (open ? ' click' : '')} role={open ? 'button' : undefined} tabIndex={open ? 0 : undefined}
      onClick={go} onKeyDown={(e) => { if (open && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); go(); } }}>
      <span className={'nr-ico t-' + d.tone}><Icon name={d.icon} size={15} /></span>
      <div className="nr-main">
        <div className="nr-top"><b>{d.title}</b>{d.sub && <span className="nr-sub">{d.sub}</span>}</div>
        {d.detail ? <div className="nr-detail">{d.detail}</div> : null}
      </div>
      <div className="nr-side">
        <time title={fmtDateTime(n.createdAt)}>{ago(n.createdAt)}</time>
        {!n.read && <button type="button" className="nr-read" title="Mark read" aria-label="Mark read" onClick={(e) => { e.stopPropagation(); markRead([n.id]); }}><Icon name="check" size={14} /></button>}
      </div>
    </div>
  );
}

/** Many people applied to the same company the same day: one row; the names open below as small tags. */
function ApplyRow({ items, open, toggle, markRead, openHistory }: { items: any[]; open: boolean; toggle: () => void; markRead: (ids: string[]) => void; openHistory: (m: string) => void }) {
  const unread = items.filter((n) => !n.read);
  return (
    <div className={'nr-group' + (unread.length ? ' unread' : '')}>
      <div className={'nr click' + (unread.length ? ' unread' : '')} role="button" tabIndex={0} aria-expanded={open} onClick={toggle} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } }}>
        <span className="nr-ico t-info nr-letter">{initials(items[0].company)}</span>
        <div className="nr-main">
          <div className="nr-top"><b>{items[0].company}</b><span className="nr-sub">{items.length} applied{items[0].role ? ` · ${items[0].role}` : ''}</span></div>
          <div className="nr-detail">{items.slice(0, 3).map((n) => n.candidate || n.mobile).join(', ')}{items.length > 3 ? ` +${items.length - 3} more` : ''}</div>
        </div>
        <div className="nr-side">
          <time title={fmtDateTime(items[0].createdAt)}>{ago(items[0].createdAt)}</time>
          {unread.length > 0 && <button type="button" className="nr-read wide" title="Mark all of these read" onClick={(e) => { e.stopPropagation(); markRead(unread.map((n) => n.id)); }}>✓ {unread.length}</button>}
          <span className={'nr-chev' + (open ? ' open' : '')} aria-hidden><Icon name="arrow" size={14} /></span>
        </div>
      </div>
      {open && (
        <div className="nr-names">
          {items.map((n) => (
            <button key={n.id} type="button" className={'nr-name' + (n.read ? '' : ' unread')} title={fmtDateTime(n.createdAt)} onClick={() => { if (!n.read) markRead([n.id]); openHistory(n.mobile); }}>
              {n.candidate || n.mobile}<time>{ago(n.createdAt)}</time></button>))}
        </div>)}
    </div>
  );
}

export function Notifications({ data, openHistory, allScope, markRead }: Common & { markRead: (ids: string[] | 'ALL') => void }) {
  const openTask = useContext(TaskOpener);
  const openPrep = useContext(PrepOpener);
  const all = data.notifications as any[];
  const unreadBy = useMemo(() => {
    const m: Record<string, number> = {};
    all.forEach((n) => { if (!n.read) m[groupOfNote(n)] = (m[groupOfNote(n)] ?? 0) + 1; });
    return m;
  }, [all]);
  const [group, setGroup] = useState<string>(() => NOTE_GROUPS.find((g) => unreadBy[g.id])?.id ?? 'all');
  const [filter, setFilter] = useState<'unread' | 'all'>(data.unreadCount ? 'unread' : 'all');
  const [kind, setKind] = useState('');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const term = q.trim().toLowerCase();
  const list = all.filter((n) => {
    if (group !== 'all' && groupOfNote(n) !== group) return false;
    if (filter === 'unread' && n.read) return false;
    if (kind && kindOf(n) !== kind) return false;
    if (term && ![n.candidate, n.mobile, n.company, n.role, n.stage, n.next, n.psm].join(' ').toLowerCase().includes(term)) return false;
    return true;
  });
  // per day; people who applied to the same company (3 or more) become one row
  const days = useMemo(() => {
    const out: { label: string; rows: ({ n: any } | { key: string; items: any[] })[] }[] = [];
    list.forEach((n) => {
      const label = dayLabel(n.createdAt);
      let day = out[out.length - 1];
      if (!day || day.label !== label) { day = { label, rows: [] }; out.push(day); }
      day.rows.push({ n });
    });
    out.forEach((day) => {
      const by = new Map<string, any[]>();
      day.rows.forEach((r) => { const n = (r as { n: any }).n; if (n.type === 'APPLIED' && n.company) { const k = `${day.label}|${n.company}|${n.role}`; by.set(k, [...(by.get(k) ?? []), n]); } });
      const done = new Set<string>();
      const rows: typeof day.rows = [];
      day.rows.forEach((r) => {
        const n = (r as { n: any }).n, k = `${day.label}|${n.company}|${n.role}`;
        if (n.type === 'APPLIED' && n.company && (by.get(k)?.length ?? 0) >= 3) { if (!done.has(k)) { done.add(k); rows.push({ key: k, items: by.get(k)! }); } return; }
        rows.push(r);
      });
      day.rows = rows;
    });
    return out;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all, group, filter, kind, term]);
  const opener = (n: any) => ((n.type === 'PREP_ASSIGNED' || n.type === 'PREP_RESCHEDULED') && n.prepKey ? () => openPrep(n.prepKey)
    : n.type === 'TASK_ASSIGNED' && n.taskKey ? () => openTask(n.taskKey)
    : n.mobile && n.type !== 'APPLIED_SUMMARY' ? () => openHistory(n.mobile) : undefined);
  const unreadHere = list.filter((n) => !n.read);
  const markHere = () => (group === 'all' && !term && !kind ? markRead('ALL') : markRead(unreadHere.slice(0, 500).map((n) => n.id)));
  const needAction = NOTE_GROUPS.filter((g) => g.action && unreadBy[g.id] && g.id !== group);
  const tabs: [string, string, string, number][] = [['all', 'Everything', 'inbox', data.unreadCount || 0], ...NOTE_GROUPS.map((g): [string, string, string, number] => [g.id, g.label, g.icon, unreadBy[g.id] || 0])];
  return (
    <div className="nt2">
      <div className="nt2-tabs" role="tablist">
        {tabs.map(([id, label, icon, n]) => (
          <button key={id} role="tab" aria-selected={group === id} className={'nt2-tab' + (group === id ? ' on' : '')} onClick={() => { setGroup(id); setKind(''); }}>
            <Icon name={icon} size={15} />{label}{n > 0 && <b>{n}</b>}</button>))}
      </div>
      <div className="toolbar">
        <div className="seg">
          <button className={filter === 'unread' ? 'on' : ''} onClick={() => setFilter('unread')}>Unread</button>
          <button className={filter === 'all' ? 'on' : ''} onClick={() => setFilter('all')}>All</button>
        </div>
        {(group === 'updates' || group === 'pc') && [['New', 'Shortlisted'], ['Selected', 'Selected'], ['Rejected', 'Rejected'], ['OnHold', 'On hold'], ['Hired', 'Hired']].map(([k, l]) => (
          <button key={k} className={'chip' + (kind === k ? ' on' : '')} onClick={() => setKind(kind === k ? '' : k)}>{l}{kind === k && <span className="x">×</span>}</button>
        ))}
        <input type="search" placeholder="Search candidate, company, stage…" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className="btn ghost" disabled={!unreadHere.length || (allScope && group === 'all' && !term && !kind)} title={allScope ? 'Choose a PSM in "View as" first' : ''} onClick={markHere}>
          <Icon name="check" size={16} /> Mark {group === 'all' ? 'all' : 'these'} read</button>
      </div>
      {needAction.length > 0 && (
        <div className="nt2-action">
          <b>Needs you:</b>
          {needAction.map((g) => <button key={g.id} type="button" className="chip" onClick={() => { setGroup(g.id); setKind(''); }}><Icon name={g.icon} size={13} />{unreadBy[g.id]} {g.id === 'prep' ? 'to prepare' : 'new task' + (unreadBy[g.id] > 1 ? 's' : '')}</button>)}
        </div>)}
      <section className="panel nt2-list">
        {list.length ? days.map((day) => (
          <div key={day.label}>
            <div className="nt2-day">{day.label}</div>
            {day.rows.map((r) => ('n' in r
              ? <NoteRow key={r.n.id} n={r.n} open={opener(r.n)} markRead={markRead} />
              : <ApplyRow key={r.key} items={r.items} open={!!open[r.key]} toggle={() => setOpen((o) => ({ ...o, [r.key]: !o[r.key] }))} markRead={markRead} openHistory={openHistory} />))}
          </div>
        )) : <Empty icon="inbox">{filter === 'unread' && !kind && !term ? 'You are all caught up here.' : 'No notifications match.'}</Empty>}
      </section>
      <p className="small muted">One notification per real change: a status that stays the same for days is never notified twice.</p>
    </div>
  );
}

// ====================================================================== Candidates
export function Candidates({ data, openHistory, allScope, filters, setFilters }: Common & { filters: Filters; setFilters: (f: Filters) => void }) {
  const rows: any[] = data.candidates;
  const companies = useMemo(() => Array.from(new Set(rows.map((r) => r.company).filter(Boolean))).sort(), [rows]);
  const f = filters;
  const q = f.q.trim().toLowerCase();
  const shown = rows.filter((r) => {
    if (f.company && r.company !== f.company) return false;
    if (f.overall && overallOf(r) !== f.overall) return false;
    if (f.group && !(GROUPS[f.group] ?? []).includes(r.category)) return false;
    if (q && ![r.name, r.mobile, r.company, r.role, r.stage, r.status, r.owner].join(' ').toLowerCase().includes(q)) return false;
    return true;
  }).sort((a, b) => Number(!a.company) - Number(!b.company) || String(b.lastUpdated || '').localeCompare(String(a.lastUpdated || '')));
  const set = (p: Partial<Filters>) => setFilters({ ...f, ...p });
  const counts: Record<string, number> = {};
  rows.forEach((r) => { const k = overallOf(r); counts[k] = (counts[k] ?? 0) + 1; });
  // Hired: everyone found hired in ANY company sheet (every month), each with the company
  const allHires: any[] = data.hires ?? [];
  const [hiredMonth, setHiredMonth] = useState('');   // '' = every month; the month is the one the Main sheet lists the company under
  const hires = allHires.filter((h) => !hiredMonth || h.month === hiredMonth);
  const hireMonths = Array.from(new Set(allHires.map((h) => h.month).filter(Boolean)));
  if (!hireMonths.includes(hiredMonth) && hiredMonth) hireMonths.push(hiredMonth);
  hireMonths.sort((a, b) => MONTHS.indexOf(a) - MONTHS.indexOf(b));
  counts.Hired = hires.length;
  const hiredShown = f.overall === 'Hired' ? hires.filter((h) => (!f.company || h.company === f.company)
    && (!q || [h.name, h.mobile, h.company, h.role, h.psm].join(' ').toLowerCase().includes(q))) : [];
  const hiredCompanies = f.overall === 'Hired' ? Array.from(new Set(hires.map((h) => h.company).filter(Boolean))).sort() : companies;
  const hiredMine = hiredShown.filter((h) => h.mine).length;
  return (
    <>
      <div className="toolbar">
        <div className="search" style={{ flex: '1 1 260px', display: 'block' }}>
          <Icon name="search" size={16} />
          <input type="search" style={{ width: '100%' }} placeholder="Search name, mobile, company, role, stage…" value={f.q} onChange={(e) => set({ q: e.target.value })} />
        </div>
        {f.overall === 'Hired' && <select value={hiredMonth} onChange={(e) => setHiredMonth(e.target.value)}><option value="">All months</option>{hireMonths.map((m) => <option key={m} value={m}>{m}</option>)}</select>}
        <select value={f.company} onChange={(e) => set({ company: e.target.value })}><option value="">All companies</option>{hiredCompanies.map((c) => <option key={c}>{c}</option>)}</select>
        <select value={f.group} onChange={(e) => set({ group: e.target.value })}><option value="">Any round</option>{Object.keys(GROUPS).map((g) => <option key={g}>{g}</option>)}</select>
        {(f.q || f.company || f.group || f.overall) && <button className="link small" onClick={() => setFilters(NO_FILTERS)}>Clear filters</button>}
      </div>
      <div className="toolbar">
        <button className={'chip' + (!f.overall ? ' on' : '')} onClick={() => set({ overall: '' })}>All <b className="tnum">{rows.length}</b></button>
        {OVERALL.filter((s) => counts[s] || (s === 'Hired' && f.overall === 'Hired')).map((s) => (
          <button key={s} className={'chip' + (f.overall === s ? ' on' : '')} onClick={() => set({ overall: f.overall === s ? '' : s })}>
            <i className={OVERALL_CLS[s]} style={{ width: 8, height: 8, borderRadius: '50%', display: 'inline-block' }} />{s} <b className="tnum">{counts[s]}</b>
          </button>
        ))}
        <span className="spacer small muted">{f.overall === 'Hired' ? (allScope ? `${hiredShown.length} hired` : `${hiredShown.length} hired · ${hiredMine} yours · ${hiredShown.length - hiredMine} from your companies`) : `${shown.length} of ${rows.length} rows`}</span>
      </div>
      {f.overall === 'Hired' ? (
        <div className="panel table-wrap">
          <table className="fit-table">
            <thead><tr><th>Candidate</th>{allScope && <th>PSM</th>}<th>Hired at</th><th>Role</th><th>Found in</th></tr></thead>
            <tbody>
              {hiredShown.map((h, i) => (
                <tr key={h.mobile + h.company + i} className="click" onClick={() => openHistory(h.mobile)}>
                  <td><Person name={h.name} sub={showMobile(h.mobile)} /></td>
                  {allScope && <td>{h.psm || <span className="muted">Unassigned</span>}</td>}
                  <td><Pill label={h.company || 'Company'} kind="Selected" />{!allScope && <div className="small muted" style={{ marginTop: 4 }}>{h.mine ? 'My candidate' : 'My company'}</div>}</td>
                  <td className="small">{h.role || <span className="muted">—</span>}</td>
                  <td className="small muted">{h.tab ? `${h.company} sheet · ${h.tab}` : 'Tracked company sheet'}{h.foundAt ? ` · ${ago(h.foundAt)}` : ''}</td>
                </tr>))}
              {!hiredShown.length && <tr><td colSpan={5}><Empty icon="trophy">{hires.length ? 'Nobody hired matches these filters.' : hiredMonth && allHires.length ? `No hires in ${hiredMonth} yet. Pick another month, or All months.` : 'No hires found yet. The portal is checking every company sheet in the background and shows them here as soon as it finds one.'}</Empty></td></tr>}
            </tbody>
          </table>
        </div>
      ) : (
      <div className="panel table-wrap">
        <table className="fit-table">
          <colgroup>{(allScope ? [25, 11, 24, 18, 12, 10] : [28, 26, 20, 13, 13]).map((w, i) => <col key={i} style={{ width: w + '%' }} />)}</colgroup>
          <thead><tr><th>Candidate</th>{allScope && <th>PSM</th>}<th>Company</th><th>Current round</th><th>Overall</th><th>Last update</th></tr></thead>
          <tbody>
            {shown.map((r, i) => (
              <tr key={r.appId || r.mobile + i} className="click" onClick={() => openHistory(r.mobile)}>
                <td><Person name={r.name} sub={<>{r.mobile}{!r.present && <> · <span style={{ color: 'var(--warn-ink)' }}>no longer in sheet</span></>}</>} /></td>
                {allScope && <td>{r.owner || <span className="muted">Unassigned</span>}</td>}
                <td><b style={{ fontWeight: 600 }}>{r.company || '—'}</b><div className="small muted">{r.role}</div></td>
                <td>{r.stage ? <span className="trans"><span>{r.stage}</span><Pill label={r.status} kind={r.outcome} /></span> : <span className="muted">—</span>}
                  {r.prep?.required && <div className="small" style={{ color: 'var(--warn-ink)', marginTop: 3 }}>Prepare for {r.nextStage || 'next round'}</div>}</td>
                <td><Pill label={overallOf(r)} kind={PILL_KIND[overallOf(r)]} /></td>
                <td className="small">{r.lastUpdated ? <span title={fmtDateTime(r.lastUpdated)}>{ago(r.lastUpdated)}</span> : <span className="muted">—</span>}</td>
              </tr>
            ))}
            {!shown.length && <tr><td colSpan={6}><Empty icon="search">No candidates match these filters.</Empty></td></tr>}
          </tbody>
        </table>
      </div>
      )}
    </>
  );
}

// ====================================================================== Company-wise
export function CompanyTracking({ data, allScope, go }: Common & { go: Go }) {
  const rows: any[] = data.companies;
  if (!rows.length) return <section className="panel"><Empty icon="building">None of {allScope ? 'the' : 'your'} candidates appear in a monitored company sheet yet.</Empty></section>;
  return (
    <div className="grid three">
      {rows.map((c) => (
        <section key={c.company + c.role + c.jobId} className="card co-card" onClick={() => go('candidates', { company: c.company })} title="Show candidates">
          <div className="co-head">
            <span className="co-logo" style={{ background: colorFor(c.company) }}>{initials(c.company)}</span>
            <div style={{ minWidth: 0 }}><b>{c.company}</b><small>{c.role || '—'}</small></div>
            <span className="spacer" /><span className="tag">{c.candidates} candidate{c.candidates === 1 ? '' : 's'}</span>
          </div>
          <StackBar parts={companyParts(c)} legend={false} tall />
          <div className="co-stats">
            <div><b>{c.inProgress}</b>In progress</div><div><b>{c.onHold}</b>On hold</div>
            <div><b style={{ color: 'var(--good-ink)' }}>{c.selected}</b>Selected</div><div><b style={{ color: 'var(--bad-ink)' }}>{c.rejected}</b>Rejected</div>
          </div>
          <div className="co-foot"><span>{c.handlingPsm ? `Handled by ${c.handlingPsm}` : 'Handled by ISE'}</span><span>Updated {ago(c.lastUpdated)}</span></div>
        </section>
      ))}
    </div>
  );
}

// ====================================================================== Preparation
export function PrepTable({ rows, openHistory, allScope, bare }: { rows: any[]; openHistory: (m: string) => void; allScope: boolean; bare?: boolean }) {
  if (!rows.length) return bare ? <Empty icon="check">Nobody needs preparation right now.</Empty> : <section className="panel"><Empty icon="check">Nobody needs preparation right now.</Empty></section>;
  const table = (
    <div className="table-wrap">
      <table>
        <thead><tr><th>Candidate</th>{allScope && <th>PSM</th>}<th>Company</th><th>Cleared</th><th>Next round</th><th>Action</th><th>Updated</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.appId} className="click" onClick={() => openHistory(r.mobile)}>
              <td><Person name={r.name} sub={r.mobile} /></td>{allScope && <td>{r.owner}</td>}
              <td><b style={{ fontWeight: 600 }}>{r.company}</b><div className="small muted">{r.role}</div></td>
              <td><span className="trans">{r.stage} <Pill label={r.status} kind={r.outcome} /></span></td>
              <td><span className="tag">{r.nextStage || 'Next round'}</span></td>
              <td className="small">{r.prep.action}</td><td className="small"><span title={fmtDateTime(r.lastUpdated)}>{ago(r.lastUpdated)}</span></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
  return bare ? table : <section className="panel">{table}</section>;
}
