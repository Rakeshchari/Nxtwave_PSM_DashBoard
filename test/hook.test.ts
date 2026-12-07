/** Instant updates: the sheet webhook needs its secret, and runs only the PSM-sheet pass (task sheet + drill-down tab). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleApi } from '../src/server/api';
import { syncPsmSheet } from '../src/server/sync';
import { world } from './helpers';

const TASKS = 'hook_task_sheet_00000000000000000000000000';
const HEADER = ['Date', 'Job ID', 'Company Name', 'Internal Sheets', 'Task Done by (PSM)', 'Input (Unique Applications)', 'Output (Shortlisted)', 'Shortlisting Logic / Waterfall', 'Task Delivered Date & Time'];

const call = (auth?: string) => handleApi({ method: 'POST', path: ['hooks', 'sheet-changed'], query: new URLSearchParams(), body: {}, cookie: undefined,
  header: (n: string) => (n.toLowerCase() === 'authorization' ? auth : undefined) } as any);

test('webhook: refused without the secret, accepted with it', async () => {
  await world();
  process.env.SHEET_HOOK_SECRET = 'hook-secret-for-tests';
  assert.equal((await call()).status, 401);
  assert.equal((await call('Bearer wrong')).status, 401);
  assert.equal((await call('Bearer hook-secret-for-tests')).status, 200);
  delete process.env.SHEET_HOOK_SECRET;
  assert.equal((await call('Bearer hook-secret-for-tests')).status, 401); // no secret configured = closed
});

test('syncPsmSheet reads the task sheet and never touches the sheet data', async () => {
  const w = await world();
  await w.sql(`insert into psm_tracker.settings (key, value) values ('task_sheet_id', $1), ('task_last_row', '1')`, [TASKS]);
  const rows = [HEADER, ['30 Nov 2026', 'J1', 'Acme', '', 'PSM 1', '', '', '', '']];
  w.src.add(TASKS, [{ title: 'Sheet1', values: rows }]);
  const before = JSON.stringify(rows);
  const r = await syncPsmSheet(w.src);
  assert.equal(r.ran, true);
  assert.equal(JSON.stringify(rows), before);
});
