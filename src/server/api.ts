/**
 * Every API endpoint in one router (called by src/app/api/[...path]/route.ts, and directly by the tests).
 * Security:
 *  - every route except health/auth needs a valid session; admin routes check the role on the server
 *  - every non-GET request must carry the header X-PSM-Request: 1 (a browser cannot send it cross-site
 *    without CORS approval) → CSRF protection on top of SameSite cookies
 *  - /api/cron/sync uses a shared secret instead of a session
 */
import { SheetAccessError } from './sheets';
import crypto from 'node:crypto';
import type { Caller } from '@/core';
import { formatTimestamp } from '@/core';
import * as admin from './admin';
import { SESSION_COOKIE, SESSION_DAYS, currentUser, signInWithGoogle } from './auth';
import { getDashboard, getHistory, getUpdates, markRead } from './dashboard';
import { q } from './db';
import { env } from './env';
import { HttpError, badRequest, forbidden, notFound } from './errors';
import * as pool from './pool';
import { S, getSetting, setSetting } from './settings';
import { previewMapping, runSync, syncPsmSheet } from './sync';
import * as tasks from './tasks';
import * as prep from './prep';
import * as drill from './drilldowns';
import * as dayplan from './dayplan';
import * as crp from './crp';
import * as pipeline from './pipeline';
import * as drillview from './drillview';
import * as collect from './collect';
import { applicationsPage } from './applications';

export interface ApiRequest {
  method: string;
  path: string[];
  query: URLSearchParams;
  body: any;
  cookie?: string;
  header: (name: string) => string | null;
}
export interface ApiResponse { status: number; body: unknown; setCookie?: string }

const ok = (body: unknown, setCookie?: string): ApiResponse => ({ status: 200, body, setCookie });

function cookie(value: string, maxAge: number) {
  return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${env.isProduction ? '; Secure' : ''}`;
}

function safeEqual(a: string, b: string) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

const CHECK_GAP_MS = 30_000;

export async function handleApi(req: ApiRequest): Promise<ApiResponse> {
  try {
    return await route(req);
  } catch (e: any) {
    if (e instanceof HttpError) return { status: e.status, body: { error: e.message } };
    if (/^Access denied/.test(e?.message ?? '')) return { status: 403, body: { error: e.message } };
    if (e instanceof SheetAccessError) return { status: 502, body: { error: e.message } };
    console.error('[api]', req.method, req.path.join('/'), e);
    return { status: 500, body: { error: 'Something went wrong on the server. Please try again.' } };
  }
}

async function route(req: ApiRequest): Promise<ApiResponse> {
  const [a, b, c, d] = req.path;
  const m = req.method.toUpperCase();
  const body = req.body ?? {};

  if (m !== 'GET' && !(a === 'cron' || a === 'hooks') && req.header('x-psm-request') !== '1') throw forbidden('Missing request header.');

  // ---------------------------------------------------------------- public
  if (a === 'health' && m === 'GET') {
    let db = 'ok';
    try { await q('select 1 as x'); } catch { db = 'unavailable'; }
    return ok({ status: 'ok', db, time: formatTimestamp() });
  }
  if (a === 'auth') {
    if (b === 'config' && m === 'GET') {
      const problem = !env.databaseUrl ? 'The server is not configured: DATABASE_URL is missing.' : '';
      return ok({ googleClientId: env.googleClientId, problem });
    }
    if (b === 'google' && m === 'POST') {
      const { caller, token } = await signInWithGoogle(body.credential);
      return ok({ user: caller }, cookie(token, SESSION_DAYS * 86400));
    }
    if (b === 'logout' && m === 'POST') return ok({ ok: true }, cookie('', 0));
    throw notFound();
  }
  if (a === 'cron' && b === 'sync' && m === 'POST') {
    const auth = req.header('authorization') ?? '';
    if (!env.cronSecret || !safeEqual(auth, `Bearer ${env.cronSecret}`)) return { status: 401, body: { error: 'Unauthorized' } };
    const r = await runSync({ mode: body.mode === 'full' ? 'full' : 'quick' });
    // a little of the hire scan on every call (the timer has a short time limit)
    const h = await (await import('./hired-scan')).scanHires({ maxReads: 10, budgetMs: 12_000 }).catch(() => null);
    // keep the My-companies numbers up to date (changed sheets only, a few per call)
    const rp = await (async () => { const { withAccountFallback } = await import('./fallback-source'); const { sheetSource } = await import('./sheets'); return (await import('./pipeline')).refreshPipelines(await withAccountFallback(sheetSource()), { budgetMs: 6_000, max: 2 }); })().catch(() => null);
    return ok({ status: r.status, read: r.companies.length, unchanged: r.unchanged, hireSheetsScanned: h?.scanned ?? 0, pipelinesRead: rp?.read ?? 0 });
  }

  if (a === 'hooks' && b === 'sheet-changed' && m === 'POST') {
    const auth = req.header('authorization') ?? '';
    if (!env.hookSecret || !safeEqual(auth, `Bearer ${env.hookSecret}`)) return { status: 401, body: { error: 'Unauthorized' } };
    const r = await syncPsmSheet();
    return ok({ ran: r.ran });
  }

  // ---------------------------------------------------------------- signed in
  const me: Caller | null = await currentUser(req.cookie);
  if (!me) return { status: 401, body: { error: 'Please sign in.' } };

  if (a === 'me' && m === 'GET') {
    return ok({ user: me });
  }
  if (a === 'dashboard' && m === 'GET') return ok(await getDashboard(me, req.query.get('viewAs')));
  if (a === 'updates' && m === 'GET') return ok(await getUpdates(me, req.query.get('since') ?? '', req.query.get('viewAs')));
  if (a === 'history' && m === 'GET') return ok(await getHistory(me, req.query.get('mobile') ?? ''));
  if (a === 'notifications' && b === 'read' && m === 'POST') {
    return ok({ marked: await markRead(me, body.ids === 'ALL' ? 'ALL' : body.ids) });
  }

  if (a === 'applications' && !b && m === 'GET') return ok(await applicationsPage(me, { viewAs: req.query.get('viewAs'), month: req.query.get('month') }));
  if (a === 'mycompanies' && m === 'GET') return ok(await pipeline.myCompanies(me, req.query.get('viewAs')));
  if (a === 'crp' && b && c === 'pipeline' && m === 'GET') return ok(await pipeline.companyPipeline(decodeURIComponent(b), { force: req.query.get('fresh') === '1', stale: req.query.get('saved') === '1' }));
  if (a === 'crp' && m === 'GET') {
    if (!b) return ok(await crp.crpList());
    return ok(await crp.crpDetail(decodeURIComponent(b)));
  }
  if (a === 'dayplan') {
    if (!b && m === 'GET') return ok(await dayplan.getDayPlan(me, { viewAs: req.query.get('viewAs') }));
    if (b === 'entries' && !c && m === 'POST') return ok(await dayplan.addEntry(me, body));
    if (b === 'entries' && c && d === 'update' && m === 'POST') return ok(await dayplan.updateEntry(me, decodeURIComponent(c), body));
    if (b === 'entries' && c && d === 'delete' && m === 'POST') return ok(await dayplan.deleteEntry(me, decodeURIComponent(c)));
    if (b === 'done' && m === 'POST') return ok(await dayplan.finishDay(me, body));
    if (b === 'retry' && m === 'POST') return ok(await dayplan.retryDay(me));
    throw notFound();
  }
  if (a === 'drilldowns') {
    if (!b && m === 'GET') return ok(await drillview.drillCompanies());
    if (b === 'collect') {
      if (!c && m === 'GET') return ok(await collect.collectList(me, req.query.get('viewAs')));
      if (c && d === 'draft' && m === 'POST') return ok(await collect.draftFromTranscript(me, decodeURIComponent(c), body));
      if (c && d === 'create' && m === 'POST') return ok(await collect.createDrilldownTab(me, decodeURIComponent(c), body));
      throw notFound();
    }
    const key = decodeURIComponent(b ?? '');
    if (key && c === 'jds' && m === 'GET') return ok(await drillview.drillCompanyJds(key));
    if (key && !c && m === 'GET') return ok(await drillview.drillCompany(key));
    if (key && c === 'analyse' && m === 'POST') return ok(await drillview.analyseDrilldowns(key, body));
    throw notFound();
  }
  if (a === 'prepdocs' && b && c === 'googledoc' && m === 'POST') return ok(await drill.publishPrepDoc(me, decodeURIComponent(b)));
  if (a === 'prepdocs' && b && !c && m === 'DELETE') return ok(await drill.deletePrepDoc(me, decodeURIComponent(b)));
  if (a === 'prepdocs' && m === 'GET') return ok(b ? await drill.getPrepDoc(decodeURIComponent(b)) : await drill.listPrepDocs());
  if (a === 'prep') {
    if (!b && m === 'GET') return ok(await prep.listPrep(me, { viewAs: req.query.get('viewAs'), total: req.query.get('total') === '1' }));
    const key = decodeURIComponent(b ?? '');
    if (!key || key.length > 100) throw badRequest('Invalid row.');
    if (!c && m === 'GET') return ok(await prep.getPrep(me, key));
    if (c === 'submit' && m === 'POST') return ok(await prep.submitPrep(me, key, body && typeof body === 'object' ? body : {}));
    if (c === 'retry' && m === 'POST') return ok(await prep.retryPrepWrite(me, key));
    if (c === 'drilldowns' && m === 'GET') return ok(await drill.drillOptions(me, key));
    if (c === 'generate' && m === 'POST') return ok(await drill.generatePrepDoc(me, key, body));
    throw notFound();
  }
  if (a === 'rsa') {
    if (!b && m === 'GET') return ok(await prep.listRsa());
    const key = decodeURIComponent(b ?? '');
    if (!key || key.length > 100) throw badRequest('Invalid row.');
    if (c === 'submit' && m === 'POST') return ok(await prep.submitRsa(me, key, body && typeof body === 'object' ? body : {}));
    throw notFound();
  }

  if (a === 'tasks') {
    if (!b && m === 'GET') return ok(await tasks.listTasks(me, req.query.get('viewAs')));
    const key = decodeURIComponent(b ?? '');
    if (!key || key.length > 200) throw badRequest('Invalid task.');
    if (!c && m === 'GET') return ok(await tasks.getTask(me, key));
    if (c === 'applicants' && m === 'GET') return ok(await tasks.taskApplicants(me, key));
    if (c === 'submit' && m === 'POST') return ok(await tasks.submitTask(me, key, body));
    if (c === 'done' && m === 'POST') return ok(await tasks.markTaskDone(me, key));
    if (c === 'retry' && m === 'POST') return ok(await tasks.retryWrite(me, key));
    if (c === 'subsheet' && m === 'POST') return ok(await tasks.createSubsheet(me, key));
    throw notFound();
  }

  if (a === 'pool') {
    if (!b && m === 'GET') return ok({ candidates: await pool.listPool(me, req.query.get('scope') ?? 'mine') });
    if (!b && m === 'POST') return ok({ candidate: await pool.addCandidate(me, body) });
    if (b === 'mobile' && c && m === 'GET') return ok({ candidate: await pool.candidateDetailsByMobile(me, decodeURIComponent(c)) });
    const id = Number(b);
    if (!Number.isInteger(id) || id <= 0) throw badRequest('Invalid candidate.');
    if (c === 'audit' && m === 'GET') return ok({ audit: await pool.candidateAudit(me, id) });
    if (!c && m === 'GET') return ok({ candidate: await pool.candidateDetails(me, id) });
    if (!c && m === 'PATCH') {
      if (body.action === 'resume') return ok(await pool.setResume(me, id, body.url));
      if (body.action === 'tags') return ok(await pool.setTags(me, id, body.tags));
      if (body.action === 'remove') return ok({ candidate: await pool.removeCandidate(me, id) });
      if (body.action === 'transfer') return ok({ candidate: await pool.transferCandidate(me, id, String(body.psmEmail ?? '')) });
      return ok({ candidate: await pool.updateCandidate(me, id, body) });
    }
    throw notFound();
  }

  if (a === 'sync' && b === 'check' && m === 'POST') {
    // Any signed-in user may ask for a check now; at most one every 30 s across all users.
    const last = await getSetting(S.LAST_CHECK_REQUEST);
    if (last && Date.now() - Number(last) < CHECK_GAP_MS) return ok({ status: 'RECENT', lastSyncAt: await getSetting(S.LAST_POLL_AT) });
    await setSetting(S.LAST_CHECK_REQUEST, String(Date.now()));
    const r = await runSync({ mode: 'quick' });
    return ok({
      status: r.status, read: r.companies.length, changes: r.companies.reduce((s, x) => s + x.changes, 0),
      onboarded: r.onboarded, lastSyncAt: await getSetting(S.LAST_POLL_AT),
    });
  }


  // ---------------------------------------------------------------- admin
  if (a === 'admin') {
    admin.requireAdmin(me);
    if (b === 'users') {
      if (!c && m === 'GET') return ok({ users: await admin.listUsers(me) });
      if (!c && m === 'POST') return ok({ user: await admin.addUser(me, body) });
      if (c && m === 'PATCH') return ok({ user: await admin.updateUser(me, decodeURIComponent(c), body) });
    }
    if (b === 'companies') {
      if (!c && m === 'GET') return ok({ companies: await admin.listCompanies(me) });
      if (!c && m === 'POST') return ok(await admin.addCompany(me, body));
      if (c && d === 'preview' && m === 'GET') return ok({ preview: await previewMapping(c) });
      if (c && !d && m === 'PATCH') return ok(await admin.updateCompany(me, c, body));
    }
    if (b === 'prep-prompt') {
      if (m === 'GET') return ok(await drill.getPrompt());
      if (m === 'PUT') return ok(await drill.savePrompt(me, body.prompt));
    }
    if (b === 'hires') {
      const scan = await import('./hired-scan');
      if (m === 'GET') return ok(await scan.hireScanStatus());
      if (m === 'POST') return ok({ ...(await scan.scanHires({ maxReads: 40, budgetMs: 50_000 })), status: await scan.hireScanStatus() });
    }
    if (b === 'company-watch' && m === 'GET') return ok(await admin.companyWatch(me));
    if (b === 'sync' && m === 'POST') {
      const r = await runSync({ mode: body.mode === 'full' ? 'full' : 'quick', companyId: body.companyId || undefined });
      return ok(r);
    }
    if (b === 'settings') {
      if (m === 'GET') return ok(await admin.getAdminSettings(me));
      if (m === 'PUT') return ok(await admin.saveAdminSettings(me, body));
    }
    if (b === 'sheet-tabs' && m === 'GET') return ok(await admin.listSheetTabs(me, req.query.get('link') ?? ''));
    if (b === 'sheet-preview' && m === 'GET') {
      return ok(await admin.previewSheetTab(me, req.query.get('kind') ?? '', req.query.get('link') ?? '', req.query.get('tab') ?? ''));
    }
    if (b === 'import' && c === 'assignments' && d === 'preview' && m === 'GET') {
      return ok(await admin.previewAssignmentTab(me, req.query.get('link') ?? '', req.query.get('tab') ?? ''));
    }
    if (b === 'import' && c === 'assignments' && m === 'POST') return ok(await admin.runAssignmentImport(me, String(body.onlyMentor ?? '')));
    if (b === 'import' && c === 'main' && m === 'POST') return ok(await admin.runMainImport(me));
    if (b === 'audit' && m === 'GET') return ok({ audit: await admin.poolAudit(me) });
    if (b === 'google-account') {
      const ga = await import('./google-account');
      if (m === 'GET') return ok(await ga.writerAccount());
      if (m === 'POST') {
        const r = await ga.connectWriter(String(body.code ?? ''), me.email);
        await (await import('./tasks')).syncTasks(undefined, true).catch(() => null); // write anything that was waiting
        await (await import('./prep')).syncPrep(undefined, true).catch(() => null);
        return ok(r);
      }
      if (m === 'DELETE') return ok(await ga.disconnectWriter());
    }
  }
  throw notFound();
}
