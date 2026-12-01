/**
 * Sign-in with Google + server-side sessions.
 *  1. The login page gets a Google ID token from Google Identity Services.
 *  2. The server verifies it with Google (signature, audience = our client ID, verified email, allowed domain).
 *  3. Only emails an admin added (active) get in; BOOTSTRAP_ADMIN_EMAILS become ADMIN on first sign-in.
 *  4. Session = HMAC-signed, httpOnly cookie holding only the email + expiry. Every request re-loads the user
 *     from the database, so removing someone's access takes effect immediately.
 * Demo sign-in (pick a sample user) exists ONLY in demo mode (in-memory database, no DATABASE_URL).
 */
import crypto from 'node:crypto';
import type { Caller } from '@/core';
import { isDemo, q } from './db';
import { env } from './env';
import { HttpError } from './errors';

export const SESSION_COOKIE = 'psm_session';
export const SESSION_DAYS = 7;

const b64 = (s: string) => Buffer.from(s).toString('base64url');
const hmac = (data: string) => crypto.createHmac('sha256', env.sessionSecret).update(data).digest('base64url');

export function signSession(email: string, now = Date.now()): string {
  const payload = b64(JSON.stringify({ e: email, exp: now + SESSION_DAYS * 86400_000 }));
  return `${payload}.${hmac(payload)}`;
}

export function verifySession(token: string | undefined, now = Date.now()): string | null {
  if (!token || token.length > 2000) return null;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;
  const expected = hmac(payload);
  const a = Buffer.from(sig), b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const p = JSON.parse(Buffer.from(payload, 'base64url').toString());
    return typeof p.e === 'string' && typeof p.exp === 'number' && p.exp > now ? p.e : null;
  } catch {
    return null;
  }
}

/** The signed-in, still-active user — or null. */
export async function currentUser(token: string | undefined): Promise<Caller | null> {
  const email = verifySession(token);
  if (!email) return null;
  const r = await q(`select email, name, role from psm_tracker.users where email = $1 and active = true`, [email]);
  const u = r.rows[0];
  return u ? { email: u.email, name: u.name, role: u.role } : null;
}

async function admit(email: string, name: string): Promise<Caller> {
  const e = email.toLowerCase();
  if (env.allowedDomains.length && !env.allowedDomains.includes(e.split('@')[1] ?? '')) {
    throw new HttpError(403, `Sign in with your work account (${env.allowedDomains.join(' or ')}).`);
  }
  let u = (await q(`select email, name, role, active from psm_tracker.users where email = $1`, [e])).rows[0];
  if (!u && env.bootstrapAdmins.includes(e)) {
    // Use the MENTOR name from the assignment sheet when known (e.g. "Rakesh"), so the pool import matches this admin.
    const mentor = Object.entries(env.demoMentorEmails).find(([, em]) => em === e)?.[0];
    const display = mentor ? mentor.replace(/\b\w/g, (c) => c.toUpperCase()) : name || e;
    await q(`insert into psm_tracker.users (email, name, role, active, created_by) values ($1, $2, 'ADMIN', true, 'bootstrap')`, [e, display]);
    u = { email: e, name: display, role: 'ADMIN', active: true };
  }
  if (!u || !u.active) {
    throw new HttpError(403, `${e} does not have access yet. Ask an admin to add you in the PSM Dashboard (Admin → Users).`);
  }
  await q(`update psm_tracker.users set last_login_at = now() where email = $1`, [e]);
  return { email: u.email, name: u.name, role: u.role };
}

/** Verifies a Google ID token and signs the user in. */
export async function signInWithGoogle(credential: string): Promise<{ caller: Caller; token: string }> {
  if (!env.googleClientId) throw new HttpError(500, 'Google sign-in is not configured (GOOGLE_CLIENT_ID).');
  if (!credential || typeof credential !== 'string') throw new HttpError(400, 'Missing Google credential.');
  const { google } = await import('googleapis');
  const client = new google.auth.OAuth2(env.googleClientId);
  let payload: any;
  try {
    const ticket = await client.verifyIdToken({ idToken: credential, audience: env.googleClientId });
    payload = ticket.getPayload();
  } catch {
    throw new HttpError(401, 'Google sign-in could not be verified. Please try again.');
  }
  if (!payload?.email || payload.email_verified !== true) throw new HttpError(401, 'Your Google email address is not verified.');
  const caller = await admit(String(payload.email), String(payload.name ?? ''));
  return { caller, token: signSession(caller.email) };
}

/** Demo mode only: sign in as one of the sample users. */
export async function demoSignIn(email: string): Promise<{ caller: Caller; token: string }> {
  if (!isDemo() || !env.demoAllowed) throw new HttpError(404, 'Not found.');
  const caller = await admit(String(email ?? ''), '');
  return { caller, token: signSession(caller.email) };
}
