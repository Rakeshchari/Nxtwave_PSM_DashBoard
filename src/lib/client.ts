'use client';
/** Browser helpers: API calls (with the CSRF header), date formatting. */

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch('/api/' + path.replace(/^\//, ''), {
    method,
    headers: { 'Content-Type': 'application/json', 'X-PSM-Request': '1' },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: 'same-origin',
    cache: 'no-store',
  });
  let data: any = null;
  try { data = await res.json(); } catch { /* empty */ }
  if (res.status === 401 && typeof window !== 'undefined' && !path.startsWith('auth/')) {
    window.location.href = '/login';
  }
  if (!res.ok) throw new ApiError(res.status, data?.error ?? `Request failed (${res.status})`);
  return data as T;
}

/** IST "yyyy-MM-dd HH:mm:ss" → Date. */
export function parseIst(ts?: string): Date | null {
  if (!ts) return null;
  const d = new Date(String(ts).replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(ts) ? '' : '+05:30'));
  return isNaN(d.getTime()) ? null : d;
}

export function fmtDate(ts?: string) {
  const d = parseIst(ts);
  return d ? d.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' }) : ts || '—';
}

export function fmtDateTime(ts?: string) {
  const d = parseIst(ts);
  return d ? d.toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : ts || '—';
}

export function ago(ts?: string) {
  const d = parseIst(ts);
  if (!d) return '';
  const mins = Math.max(0, Math.round((Date.now() - d.getTime()) / 60000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const h = Math.round(mins / 60);
  return h < 24 ? `${h} h ago` : fmtDateTime(ts);
}

/** Candidates imported before their number was known carry a placeholder in place of the mobile. */
export const noMobile = (m?: string) => !!m && m.startsWith('nomobile-');
export const showMobile = (m?: string) => (noMobile(m) ? 'No mobile yet' : m ?? '');
