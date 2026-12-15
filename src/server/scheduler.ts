/**
 * Background sheet checker inside the server process (the paid Render instance is always on):
 *  - every SYNC_INTERVAL_SECONDS (60): quick check (reads only changed sheets)
 *  - once a day after FULL_SYNC_HOUR_IST (7): full check of every company (safety net)
 * The database lease makes this safe with several instances or an external cron calling /api/cron/sync too.
 */
import { formatTimestamp } from '@/core';
import { env } from './env';
import { S, getSetting } from './settings';
import { scanHires } from './hired-scan';
import { runSync } from './sync';

const g = globalThis as unknown as { __psmScheduler?: NodeJS.Timeout; __psmRunning?: boolean };

export async function tick() {
  if (g.__psmRunning) return;
  g.__psmRunning = true;
  try {
    const now = formatTimestamp();                    // IST "yyyy-MM-dd HH:mm:ss"
    const lastFull = await getSetting(S.LAST_FULL_AT);
    const fullDue = Number(now.slice(11, 13)) >= env.fullSyncHourIst && lastFull.slice(0, 10) !== now.slice(0, 10);
    const r = await runSync({ mode: fullDue ? 'full' : 'quick' });
    const changes = r.companies.reduce((s, c) => s + c.changes, 0);
    if (r.companies.length || r.onboarded.length || r.setupErrors.length) {
      console.log(`[sync] ${fullDue ? 'full' : 'quick'} ${r.status}: read ${r.companies.length}, unchanged ${r.unchanged}, changes ${changes}` +
        (r.onboarded.length ? `, new companies: ${r.onboarded.length}` : '') + (r.setupErrors.length ? `, setup errors: ${r.setupErrors.join('; ')}` : ''));
    }
    try { // keep the My-companies numbers up to date
      const { withAccountFallback } = await import('./fallback-source'); const { sheetSource } = await import('./sheets');
      await (await import('./pipeline')).refreshPipelines(await withAccountFallback(sheetSource()));
    } catch { /* best effort */ }
    const h = await scanHires();
    if (h.scanned) console.log(`[hires] scanned ${h.scanned} company sheet(s), ${h.reads} reads, new hires ${h.found}, ${h.remaining} left`);
  } catch (e: any) {
    console.error('[sync] check failed:', e?.message ?? e);
  } finally {
    g.__psmRunning = false;
  }
}

export function startScheduler() {
  if (g.__psmScheduler || !env.syncWorker) return;
  g.__psmScheduler = setInterval(tick, env.syncIntervalSeconds * 1000);
  setTimeout(tick, 5000);
  console.log(`[sync] background checker on: every ${env.syncIntervalSeconds}s, full check daily after ${env.fullSyncHourIst}:00 IST`);
}
