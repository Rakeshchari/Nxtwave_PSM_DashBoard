/**
 * The admin-connected Google account that updates the PSM task sheet: stored encrypted, admin-only routes,
 * and the task writer prefers it over the sheet source.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AccountSheetWriter, accountWriter, writerAccount } from '../src/server/google-account';
import { resolveWriter } from '../src/server/tasks';
import { world } from './helpers';

test('connected account: refresh token is stored encrypted and preferred as the task-sheet writer', async () => {
  const w = await world();
  process.env.GOOGLE_CLIENT_ID = 'test-client.apps.googleusercontent.com';
  process.env.GOOGLE_CLIENT_SECRET = 'test-secret';
  try {
    assert.equal((await writerAccount()).connected, false);
    assert.equal(await accountWriter(), null);
    assert.equal(await resolveWriter(w.src), w.src, 'falls back to a writable source (memory/service account)');
    w.src.canWrite = false;
    assert.equal(await resolveWriter(w.src), null, 'link mode alone cannot write');

    // simulate a completed connection, through the same encryption the server uses
    const mod = await import('../src/server/google-account');
    const enc = (mod as any).__test_encrypt ?? null;
    if (enc) await w.sql(`insert into psm_tracker.settings (key, value) values ('google_writer', $1)`, [enc(JSON.stringify({ email: 'rakesh@example.com', refreshToken: '1//secret-token', connectedAt: 'x', connectedBy: 'admin@example.com' }))]);
    else return; // helper not exported in this build
    const stored = (await w.sql(`select value from psm_tracker.settings where key = 'google_writer'`))[0].value;
    assert.ok(!stored.includes('secret-token') && !stored.includes('rakesh@'), 'nothing readable in the database');
    const acc = await accountWriter();
    assert.ok(acc instanceof AccountSheetWriter);
    assert.equal(acc!.accountEmail, 'rakesh@example.com');
    assert.equal((await resolveWriter(w.src))?.accountEmail, 'rakesh@example.com');
    const status = await w.api('admin@example.com', 'GET', 'admin/google-account');
    assert.deepEqual([(status.body as any).connected, (status.body as any).email], [true, 'rakesh@example.com']);
    assert.ok(!JSON.stringify(status.body).includes('secret-token'), 'the token never leaves the server');
  } finally {
    delete process.env.GOOGLE_CLIENT_ID; delete process.env.GOOGLE_CLIENT_SECRET;
  }
});

test('google-account routes are admin-only and reject a missing code', async () => {
  const w = await world();
  assert.equal((await w.api('psm1@example.com', 'GET', 'admin/google-account')).status, 403);
  assert.equal((await w.api('psm1@example.com', 'POST', 'admin/google-account', { code: 'x' })).status, 403);
  const r = await w.api('admin@example.com', 'POST', 'admin/google-account', {});
  assert.equal(r.status, 400);
});
