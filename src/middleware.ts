/** Pages require a session cookie (verified properly on the server by every API call). */
import { NextRequest, NextResponse } from 'next/server';

export function middleware(req: NextRequest) {
  const hasSession = !!req.cookies.get('psm_session')?.value;
  if (!hasSession && req.nextUrl.pathname === '/') {
    return NextResponse.redirect(new URL('/login', req.url));
  }
  return NextResponse.next();
}

export const config = { matcher: ['/'] };
