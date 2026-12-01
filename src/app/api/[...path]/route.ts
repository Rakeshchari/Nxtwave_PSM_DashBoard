/** Thin adapter: every /api/* request goes to the single router in src/server/api.ts. */
import { NextRequest, NextResponse } from 'next/server';
import { handleApi } from '@/server/api';
import { SESSION_COOKIE } from '@/server/auth';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
// Vercel: allow a full sheet check (called every minute by the external timer) up to 5 minutes.
export const maxDuration = 300;

async function handler(req: NextRequest, ctx: { params: { path: string[] } }) {
  let body: unknown = undefined;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const text = await req.text();
    if (text.length > 1_000_000) return NextResponse.json({ error: 'Request too large.' }, { status: 413 });
    try { body = text ? JSON.parse(text) : {}; } catch { return NextResponse.json({ error: 'Invalid JSON.' }, { status: 400 }); }
  }
  const res = await handleApi({
    method: req.method,
    path: ctx.params.path ?? [],
    query: req.nextUrl.searchParams,
    body,
    cookie: req.cookies.get(SESSION_COOKIE)?.value,
    header: (n) => req.headers.get(n),
  });
  const out = NextResponse.json(res.body, { status: res.status, headers: { 'Cache-Control': 'no-store' } });
  if (res.setCookie) out.headers.append('Set-Cookie', res.setCookie);
  return out;
}

export { handler as GET, handler as POST, handler as PATCH, handler as PUT, handler as DELETE };
