/**
 * Candidate details from the assignment sheet ("> 8LPA Assessed Pool" layout, made-up students): old assessment check,
 * resume, Bucket A/B/C, the four skill blocks read by position, and mentor-editable tags.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCandidateDetails } from '../src/server/candidate-details';
import { world } from './helpers';

const HEADER = ['UID', 'DSA Offline', 'Old Assessment Checks', 'Gender', 'YOG', 'Name', 'Email Address', 'StudentNumber', 'Resume',
  'Bucket A     TR 1 Score', ' Bucket A       TR 1 Status', 'TR1 recording', 'Bucket  A     TR 2 Score', ' Bucket A       TR 2 Status', 'TR2 recording',
  'Bucket B     TR 1 Score', ' Bucket B       TR 1 Status', 'TR1 recording', 'Bucket  B     TR 2 Score', ' Bucket B      TR 2 Status', 'TR2 recording',
  'C Bucket TR 1 Score', 'C Bucket TR 1 Status', 'TR1 recording',
  'Overall Score (out of 100)', 'Verdict Band', 'Clearance Status ', 'Frontend Levels ', 'Competency (FE) TR1 Recording',
  'Overall Score (out of 100)', 'Verdict Band', 'Clearance Status ', 'Dsa Levels ', 'Competency (DSA) TR1 Recording',
  'Overall Score (out of 100)', 'Verdict Band', 'Clearance Status ', 'Software Levels ', 'Competency (SE) TR1 Recording',
  'Overall Score (out of 100)', 'Verdict Band', 'Clearance Status ', 'Backend Levels ', 'Competency (BE) TR1 Recording',
  'TechStack', 'MENTOR', 'Priority Tag'];
const col = (name: string, nth = 0) => HEADER.map((h, i) => [h, i] as const).filter(([h]) => h === name)[nth][1];

function student(over: Record<string, string>) {
  const r = HEADER.map(() => '');
  for (const [k, v] of Object.entries(over)) {
    const [name, nth] = k.split('#');
    r[col(name, nth ? Number(nth) : 0)] = v;
  }
  return r;
}
const SHEET = [['Assessed pool'], HEADER,
  student({ UID: 'u-1', 'Old Assessment Checks': 'Bucket - A', YOG: '2027', Name: 'Asha', StudentNumber: '9111111111', Resume: 'https://drive.example/resume-asha',
    'Bucket A     TR 1 Score': '78', ' Bucket A       TR 1 Status': 'Cleared', 'TR1 recording#0': 'https://rec.example/a1', 'Bucket  A     TR 2 Score': '70', ' Bucket A       TR 2 Status': 'Not Cleared',
    'C Bucket TR 1 Status': 'Cleared',
    'Verdict Band#1': 'Strong', 'Clearance Status #1': 'Cleared', 'Dsa Levels ': 'L3', 'Overall Score (out of 100)#1': '82', 'Competency (DSA) TR1 Recording': 'https://rec.example/dsa',
    'Verdict Band#0': 'Average', 'Clearance Status #0': 'Not Cleared', 'Frontend Levels ': 'L1',
    TechStack: 'Python, SQL', MENTOR: 'PSM 1', 'Priority Tag': 'p1' }),
  student({ UID: 'u-2', Name: 'Bala', StudentNumber: '9222222222', MENTOR: 'PSM 2', 'Priority Tag': '#N/A' }),
  student({ UID: 'u-3', Name: 'Chitra', StudentNumber: '9333333333', 'Old Assessment Checks': 'Bucket - C', MENTOR: '' }),
];
const SHEET_ID = 'details_sheet_0000000000000000000000000';

test('the reader: old assessment, resume, buckets, and each skill block by position', () => {
  const m = parseCandidateDetails(SHEET, 1);
  assert.equal(m.size, 3);
  const a = m.get('9111111111')!;
  assert.equal(a.priorityTag, 'p1');
  assert.equal(a.details.oldAssessment, 'Bucket - A');
  assert.equal(a.details.resume, 'https://drive.example/resume-asha');
  assert.equal(a.details.techStack, 'Python, SQL');
  assert.equal(a.details.buckets!.A.tr1.score, '78');
  assert.equal(a.details.buckets!.A.tr1.status, 'Cleared');
  assert.equal(a.details.buckets!.A.tr1.recording, 'https://rec.example/a1');
  assert.equal(a.details.buckets!.A.tr2.status, 'Not Cleared');
  assert.equal(a.details.buckets!.C.tr1.status, 'Cleared');
  assert.equal(a.details.buckets!.B, undefined, 'empty buckets are left out');
  // the sheet repeats "Verdict Band / Clearance Status": DSA gets its own block, Frontend its own
  assert.deepEqual(a.details.skills!.dsa, { overall: '82', verdict: 'Strong', clearance: 'Cleared', level: 'L3', recording: 'https://rec.example/dsa' });
  assert.deepEqual(a.details.skills!.frontend, { verdict: 'Average', clearance: 'Not Cleared', level: 'L1' });
  assert.equal(a.details.skills!.backend, undefined);
  assert.equal(m.get('9222222222')!.priorityTag, '', '#N/A is not a tag');
  assert.equal(parseCandidateDetails(SHEET, 1, 'psm 2').size, 1, 'only that mentor when asked');
});

test('import loads details and seeds tags; the mentor edits tags; a re-import refreshes details but keeps tags', async () => {
  const w = await world();
  w.src.add(SHEET_ID, [{ title: '> 8LPA Assessed Pool', values: SHEET }]);
  await w.sql(`insert into psm_tracker.settings (key, value) values ('assignment_sheet_id', $1), ('assignment_sheet_tab', '> 8LPA Assessed Pool')`, [SHEET_ID]);
  const imp = await w.api('admin@example.com', 'POST', 'admin/import/assignments', {});
  assert.equal(imp.status, 200, JSON.stringify(imp.body));
  assert.equal((imp.body as any).detailsUpdated, 2, "Chitra has no mentor, so she is not in the portal");

  const pool = await w.api('psm1@example.com', 'GET', 'pool');
  const asha = (pool.body as any).candidates.find((c: any) => c.name === 'Asha');
  assert.deepEqual(asha.tags, ['p1'], 'seeded from the sheet');
  assert.equal(asha.hasDetails, true);

  const one = await w.api('psm1@example.com', 'GET', 'pool/' + asha.id);
  assert.equal(one.status, 200);
  const cand = (one.body as any).candidate;
  assert.equal(cand.details.oldAssessment, 'Bucket - A');
  assert.equal(cand.details.skills.dsa.verdict, 'Strong');
  assert.ok(cand.detailsAt);
  // another PSM cannot open it; an admin can
  assert.equal((await w.api('psm2@example.com', 'GET', 'pool/' + asha.id)).status, 403);
  assert.equal((await w.api('admin@example.com', 'GET', 'pool/' + asha.id)).status, 200);

  // the owner edits tags: anything, de-duplicated, trimmed
  const t = await w.api('psm1@example.com', 'PATCH', 'pool/' + asha.id, { action: 'tags', tags: ['p1', ' strong DSA ', 'P1', 'call on Monday', ''] });
  assert.deepEqual((t.body as any).tags, ['p1', 'strong DSA', 'call on Monday']);
  assert.equal((await w.api('psm2@example.com', 'PATCH', 'pool/' + asha.id, { action: 'tags', tags: ['x'] })).status, 403);
  assert.equal((await w.api('psm1@example.com', 'PATCH', 'pool/' + asha.id, { action: 'tags', tags: 'nope' })).status, 400);
  const log = await w.api('psm1@example.com', 'GET', `pool/${asha.id}/audit`);
  assert.ok((log.body as any).audit.some((a: any) => a.action === 'TAGS'));

  // the sheet changes (new DSA verdict, new Priority Tag); re-import
  const next = JSON.parse(JSON.stringify(SHEET));
  next[2][col('Verdict Band', 1)] = 'Excellent';
  next[2][col('Priority Tag')] = 'p0';
  w.src.edit(SHEET_ID, '> 8LPA Assessed Pool', next);
  const again = await w.api('admin@example.com', 'POST', 'admin/import/assignments', {});
  assert.equal((again.body as any).detailsUpdated, 1);
  const after = await w.api('psm1@example.com', 'GET', 'pool/' + asha.id);
  assert.equal((after.body as any).candidate.details.skills.dsa.verdict, 'Excellent');
  assert.deepEqual((after.body as any).candidate.tags, ['p1', 'strong DSA', 'call on Monday'], "the mentor's tags are never overwritten");
  // Bala's "#N/A" tag never became a tag
  const bala = (await w.api('psm2@example.com', 'GET', 'pool')).body as any;
  assert.deepEqual(bala.candidates.find((c: any) => c.name === 'Bala').tags, []);
});

test('the company-history window finds details by mobile; another PSM is refused; a candidate in no pool says so', async () => {
  const w = await world();
  w.src.add(SHEET_ID, [{ title: 'Pool', values: SHEET }]);
  await w.sql(`insert into psm_tracker.settings (key, value) values ('assignment_sheet_id', $1), ('assignment_sheet_tab', 'Pool')`, [SHEET_ID]);
  await w.api('admin@example.com', 'POST', 'admin/import/assignments', {});
  const mine = await w.api('psm1@example.com', 'GET', 'pool/mobile/9111111111');
  assert.equal(mine.status, 200);
  assert.equal((mine.body as any).candidate.name, 'Asha');
  assert.equal((mine.body as any).candidate.details.skills.dsa.clearance, 'Cleared');
  assert.equal((await w.api('psm2@example.com', 'GET', 'pool/mobile/9111111111')).status, 403);
  assert.equal((await w.api('psm1@example.com', 'GET', 'pool/mobile/9000000000')).status, 404);
  assert.equal((await w.api('psm1@example.com', 'GET', 'pool/mobile/abc')).status, 400);
});

test('filter data: "cleared" means Cleared, Shortlisted or any Hire; "not" means Not Cleared or Rejected; the pool list carries it', async () => {
  const { outcomeOf, facetsOf } = await import('../src/server/pool');
  for (const [s, o] of [['Cleared', 'cleared'], ['Shortlisted', 'cleared'], ['Strong Hire', 'cleared'], ['Medium Hire', 'cleared'], ['Low Hire', 'cleared'],
    ['Not Cleared', 'not'], ['Rejected', 'not'], ['Reject', 'not'], ['', ''], ['Pending', '']] as const) assert.equal(outcomeOf(s), o, s);
  const parsed = parseCandidateDetails(SHEET, 1).get('9111111111')!.details;
  const f = facetsOf(parsed);
  assert.equal(f.old, 'Bucket - A');
  assert.equal(f.A.tr1, 'cleared');
  assert.equal(f.A.tr2, 'not');
  assert.equal(f.C.tr1, 'cleared');
  assert.equal(f.B.tr1, '');
  assert.deepEqual([f.dsaClearance, f.dsaVerdict, f.dsaLevel, f.resume], ['Cleared', 'Strong', 'L3', true]);

  const w = await world();
  w.src.add(SHEET_ID, [{ title: 'Pool', values: SHEET }]);
  await w.sql(`insert into psm_tracker.settings (key, value) values ('assignment_sheet_id', $1), ('assignment_sheet_tab', 'Pool')`, [SHEET_ID]);
  await w.api('admin@example.com', 'POST', 'admin/import/assignments', {});
  const list = ((await w.api('psm1@example.com', 'GET', 'pool')).body as any).candidates;
  const asha = list.find((c: any) => c.name === 'Asha');
  assert.equal(asha.facets.dsaClearance, 'Cleared');
  assert.equal(asha.facets.A.tr1, 'cleared');
  assert.ok(!('details' in asha), 'the full details are not sent with the list');
  const bala = ((await w.api('psm2@example.com', 'GET', 'pool')).body as any).candidates.find((c: any) => c.name === 'Bala');
  assert.equal(bala.facets.old, '');
  const manual = await w.api('psm1@example.com', 'POST', 'pool', { name: 'Manual Person', mobile: '9555555555' });
  assert.equal(manual.status, 200);
  const manualRow = ((await w.api('psm1@example.com', 'GET', 'pool')).body as any).candidates.find((c: any) => c.name === 'Manual Person');
  assert.equal(manualRow.facets, null, 'a candidate added by hand has no assessment data');
});
