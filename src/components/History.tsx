'use client';
import { useEffect, useState } from 'react';
import { api, fmtDate, fmtDateTime, showMobile } from '@/lib/client';
import { CandidateInfo } from './CandidateDetails';
import { Icon } from './icons';
import { Avatar, Modal, Pill, Skeleton, Transition } from './ui';

function describe(e: any) {
  switch (e.type) {
    case 'NEW_APPLICATION': return <>Shortlisted / first seen in the company sheet</>;
    case 'REMOVED_FROM_SHEET': return <>Removed from the company sheet</>;
    case 'REAPPEARED_IN_SHEET': return <>Back in the company sheet</>;
    case 'STATUS_RESTORED': return <><b>{e.stage}</b> re-entered as <Pill label={e.next} /> after being erased — no new notification</>;
    case 'STATUS_CLEARED': return <><b>{e.stage}</b> cleared in the sheet (was {e.prev})</>;
    default: return <><b>{e.stage}</b>&nbsp; <Transition prev={e.prev} next={e.next} /></>;
  }
}

const stepClass = (outcome: string) => outcome === 'Selected' ? 'done' : outcome === 'Rejected' ? 'bad' : outcome === 'OnHold' ? 'hold' : '';
const stepGlyph = (outcome: string, i: number) => outcome === 'Selected' ? <Icon name="check" size={14} /> : outcome === 'Rejected' ? <Icon name="x" size={14} /> : i + 1;

/** Full company-wise history of one candidate (server refuses if the caller does not own them). */
export function HistoryModal({ mobile, onClose }: { mobile: string; onClose: () => void }) {
  const [h, setH] = useState<any>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api('GET', `history?mobile=${encodeURIComponent(mobile)}`).then(setH).catch((e) => setError(e.message));
  }, [mobile]);

  return (
    <Modal onClose={onClose}>
      {error && <div className="alert bad"><Icon name="shield" size={18} />{error}</div>}
      {!h && !error && <div style={{ display: 'grid', gap: 12 }}><Skeleton h={48} w={280} /><Skeleton h={140} /><Skeleton h={140} /></div>}
      {h && (
        <>
          <div className="h-head">
            <Avatar name={h.candidate.name || h.candidate.mobile} lg />
            <div style={{ minWidth: 0 }}>
              <h2>{h.candidate.name || h.candidate.mobile}</h2>
              <div className="muted small">{[h.candidate.candidateId, showMobile(h.candidate.mobile), h.candidate.email].filter(Boolean).join(' · ')}</div>
            </div>
            <span className="spacer" style={{ marginLeft: 'auto' }} />
            <div style={{ textAlign: 'right', paddingRight: 36 }}>
              <div className="small muted">Owner (PSM)</div><b>{h.candidate.owner || 'Unassigned'}</b>
            </div>
          </div>
          {h.hired?.length > 0 && <div className="alert good"><Icon name="check" size={18} /><div><b>Hired</b> at {h.hired.map((x: any) => x.company + (x.role ? ` (${x.role})` : '')).join(', ')}</div></div>}
          <div className="cd-wrap"><CandidateInfo source={`pool/mobile/${encodeURIComponent(mobile)}`} compact /></div>
          {h.applied?.map((m: any) => (
            <section key={m.month} className="cd-section">
              <h4>{m.month} applications — {m.companies.length} of {m.total} companies</h4>
              <div className="tags">
                {m.companies.map((a: any, i: number) => (
                  <span key={i} className="tag" title={[a.role, a.appliedAt && `applied ${a.appliedAt}`].filter(Boolean).join(' · ')}>{a.company}{a.notShortlisted ? ' · not shortlisted' : ''}</span>
                ))}
              </div>
            </section>
          ))}
          <h2 style={{ fontSize: 14, margin: '22px 0 8px' }}>Company progress</h2>
          {!h.applications.length && <div className="empty"><Icon name="building" size={28} />No company activity yet. It appears here as soon as this candidate shows up in a monitored company sheet.</div>}
          {h.applications.map((a: any) => {
            const steps = a.progression?.length > 1
              ? a.progression.map((p: any, i: number) => ({ name: i === a.progression.length - 1 ? 'Now' : fmtDate(p.at), status: p.value, outcome: p.outcome || '' }))
              : a.stages.map((s: any) => ({ name: s.name, status: s.status, outcome: s.outcome === 'Pending' ? '' : s.outcome || '' }));
            const cur = steps.findIndex((s: any) => !s.outcome);
            return (
              <div className="app" key={a.appId}>
                <div className="app-head">
                  <div><b>{a.company}</b> <span className="muted">{a.role}</span>{a.jobId && <div className="small muted">Job {a.jobId}</div>}</div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    {!a.present && <span className="tag">no longer in the sheet</span>}{a.hired ? <Pill label="Hired" kind="Selected" /> : <Pill label={a.overall} />}
                  </div>
                </div>
                <div className="stepper">
                  {steps.map((s: any, i: number) => (
                    <div key={i} className={'step ' + stepClass(s.outcome) + (i === cur ? ' cur' : '')}>
                      <div className="dot">{stepGlyph(s.outcome, i)}</div>
                      <div className="sname">{s.name}</div>
                      <div className="sstat">{s.status && s.status !== 'Pending' ? s.status : 'Pending'}</div>
                    </div>
                  ))}
                </div>
                {a.prep?.required && <div className="action"><Icon name="book" size={14} /> {a.prep.action}{a.nextStage ? ` — next: ${a.nextStage}` : ''}</div>}
                <h2 style={{ fontSize: 13, margin: '16px 0 6px' }}>Change history</h2>
                <ul className="timeline">
                  {[...a.events].reverse().map((e: any, i: number) => (
                    <li key={i}><span className="t">{fmtDateTime(e.at)}{e.handlingPsm ? ` · handled by ${e.handlingPsm}` : ''}</span>{describe(e)}</li>
                  ))}
                </ul>
              </div>
            );
          })}
        </>
      )}
    </Modal>
  );
}
