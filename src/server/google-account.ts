/**
 * A Google account an admin connects once (Admin → Settings) so the portal can update the PSM task sheet
 * as that person — no service account needed for writing.
 *
 *  - The admin approves in a Google pop-up (authorization-code flow, redirect "postmessage"); the server swaps
 *    the code for a refresh token using GOOGLE_CLIENT_SECRET. No password is ever seen or stored.
 *  - The refresh token is stored encrypted (AES-256-GCM, key derived from SESSION_SECRET) in the settings table.
 *  - Scope: spreadsheets (+ openid email to know whose account it is). The code only ever writes the
 *    4 PSM cells of the task sheet (src/server/tasks.ts); it reads that sheet to find the row by Job ID.
 */
import crypto from 'node:crypto';
import { formatTimestamp, type Values } from '@/core';
import { env } from './env';
import { badRequest } from './errors';
import { S, getSetting, setSetting } from './settings';
import { SheetAccessError, columnLetter, type CellWrite, type Tab } from './sheets';

export interface TypedWrite { row: number; col: number; kind: 'text' | 'date' | 'time'; value: string | number; pattern?: string }

export const WRITER_SCOPES = ['openid', 'email', 'https://www.googleapis.com/auth/spreadsheets'];

interface Stored { email: string; refreshToken: string; connectedAt: string; connectedBy: string }

function key() { return crypto.createHash('sha256').update('google-writer|' + env.sessionSecret).digest(); }
function encrypt(text: string) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), data].map((b) => b.toString('base64')).join('.');
}
function decrypt(blob: string) {
  const [iv, tag, data] = blob.split('.').map((s) => Buffer.from(s, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', key(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(data), d.final()]).toString('utf8');
}

async function load(): Promise<Stored | null> {
  const blob = await getSetting(S.GOOGLE_WRITER);
  if (!blob) return null;
  try { return JSON.parse(decrypt(blob)); } catch { return null; } // SESSION_SECRET changed → reconnect
}

export async function writerAccount(): Promise<{ connected: boolean; email: string; connectedAt: string; connectedBy: string; available: boolean }> {
  const s = await load();
  return { connected: !!s, email: s?.email ?? '', connectedAt: s?.connectedAt ?? '', connectedBy: s?.connectedBy ?? '', available: !!(env.googleClientId && env.googleClientSecret) };
}

async function oauthClient() {
  const { google } = await import('googleapis');
  return { google, client: new google.auth.OAuth2(env.googleClientId, env.googleClientSecret, 'postmessage') };
}

/** Admin pop-up returned an authorization code: swap it for a refresh token and keep it (encrypted). */
export async function connectWriter(code: string, by: string) {
  if (!env.googleClientId || !env.googleClientSecret) throw badRequest('GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be set on the server first.');
  if (!code || typeof code !== 'string') throw badRequest('Missing authorization code.');
  const { client } = await oauthClient();
  let tokens: any;
  try { ({ tokens } = await client.getToken(code)); } catch (e: any) { throw badRequest('Google did not accept the sign-in: ' + (e?.response?.data?.error_description || e?.message || e)); }
  if (!String(tokens.scope ?? '').includes('auth/spreadsheets')) throw badRequest('Please tick the Google Sheets permission in the Google window, then connect again.');
  if (!tokens.refresh_token) {
    throw badRequest('Google did not return a long-lived key. Remove "PSM-Dashboard" at myaccount.google.com/permissions, then connect again.');
  }
  const ticket = await client.verifyIdToken({ idToken: tokens.id_token, audience: env.googleClientId });
  const email = String(ticket.getPayload()?.email ?? '').toLowerCase();
  const stored: Stored = { email, refreshToken: tokens.refresh_token, connectedAt: formatTimestamp(), connectedBy: by };
  await setSetting(S.GOOGLE_WRITER, encrypt(JSON.stringify(stored)));
  return writerAccount();
}

export async function disconnectWriter() {
  const s = await load();
  await setSetting(S.GOOGLE_WRITER, '');
  if (s) { try { const { client } = await oauthClient(); await client.revokeToken(s.refreshToken); } catch { /* already revoked */ } }
  return writerAccount();
}

const quoteTab = (t: string) => `'${t.replace(/'/g, "''")}'`;

/** Reads (fresh, formatted like the sheet shows) and writes cells as the connected account. */
export class AccountSheetWriter {
  constructor(readonly accountEmail: string, private refreshToken: string) {}
  private api?: Promise<any>;
  private sheets() {
    this.api ??= (async () => {
      const { google, client } = await oauthClient();
      client.setCredentials({ refresh_token: this.refreshToken });
      return google.sheets({ version: 'v4', auth: client });
    })();
    return this.api;
  }
  private async call<T>(id: string, what: string, fn: () => Promise<T>): Promise<T> {
    try { return await fn(); } catch (e: any) {
      const code = Number(e?.code ?? e?.response?.status);
      const msg = String(e?.response?.data?.error?.message ?? e?.response?.data?.error_description ?? e?.message ?? e);
      if (/invalid_grant/i.test(msg)) throw new SheetAccessError(`The connected Google account (${this.accountEmail}) needs to be connected again (Admin → Settings).`);
      if (/has not been used|is disabled|SERVICE_DISABLED/i.test(msg)) throw new SheetAccessError('Turn on the Google Sheets API in the Google Cloud project of the sign-in client, then try again.');
      if (code === 403 || code === 404) throw new SheetAccessError(`${this.accountEmail} cannot ${what} spreadsheet ${id} — it needs Editor access on it.`);
      throw new SheetAccessError(`Google ${what} failed for ${id}: ${msg}`);
    }
  }
  async tabs(id: string): Promise<Tab[]> {
    const s = await this.sheets();
    const r: any = await this.call(id, 'open', () => s.spreadsheets.get({ spreadsheetId: id, fields: 'sheets.properties(sheetId,title)' }));
    return (r.data.sheets ?? []).map((x: any) => ({ title: String(x.properties.title), sheetId: String(x.properties.sheetId) }));
  }
  async values(id: string, tab: string): Promise<Values> {
    const s = await this.sheets();
    const r: any = await this.call(id, 'read', () => s.spreadsheets.values.get({ spreadsheetId: id, range: quoteTab(tab), valueRenderOption: 'FORMATTED_VALUE' }));
    return (r.data.values ?? []) as Values;
  }
  /** Adds an empty tab; returns its sheet id (gid). Existing tabs are never touched. */
  async addTab(id: string, title: string): Promise<string> {
    const s = await this.sheets();
    const r: any = await this.call(id, 'add a tab to', () => s.spreadsheets.batchUpdate({ spreadsheetId: id, requestBody: { requests: [{ addSheet: { properties: { title } } }] } }));
    return String(r.data.replies?.[0]?.addSheet?.properties?.sheetId ?? '');
  }
  /**
   * Writes cells with a type: plain text (kept literally, never a formula), or a real date / time number with the sheet's
   * own display pattern. Only the value (and number format of date/time cells) is touched; dropdown rules stay.
   */
  async writeTyped(id: string, tab: string, cells: TypedWrite[]) {
    const s = await this.sheets();
    const sheetId = Number((await this.tabs(id)).find((t) => t.title === tab)?.sheetId);
    if (!Number.isFinite(sheetId)) throw new SheetAccessError(`Tab "${tab}" not found in ${id}.`);
    const requests = cells.map((c) => ({
      updateCells: {
        range: { sheetId, startRowIndex: c.row - 1, endRowIndex: c.row, startColumnIndex: c.col - 1, endColumnIndex: c.col },
        rows: [{ values: [c.kind === 'text'
          ? { userEnteredValue: c.value === '' ? {} : { stringValue: String(c.value) } }
          : { userEnteredValue: { numberValue: Number(c.value) }, userEnteredFormat: { numberFormat: { type: c.kind === 'date' ? 'DATE' : 'TIME', pattern: c.pattern ?? (c.kind === 'date' ? 'dd-mm-yyyy' : 'h:mm AM/PM') } } }] }],
        fields: c.kind === 'text' ? 'userEnteredValue' : 'userEnteredValue,userEnteredFormat.numberFormat',
      },
    }));
    await this.call(id, 'write to', () => s.spreadsheets.batchUpdate({ spreadsheetId: id, requestBody: { requests } }));
  }
  /** Makes sure the tab has at least `rows` rows (adds empty rows at the bottom; nothing else changes). */
  async ensureRows(id: string, tab: string, rows: number) {
    const s = await this.sheets();
    const r: any = await this.call(id, 'open', () => s.spreadsheets.get({ spreadsheetId: id, fields: 'sheets.properties(sheetId,title,gridProperties(rowCount))' }));
    const p = (r.data.sheets ?? []).map((x: any) => x.properties).find((x: any) => x.title === tab);
    if (!p) throw new SheetAccessError(`Tab "${tab}" not found in ${id}.`);
    const have = Number(p.gridProperties?.rowCount ?? 0);
    if (have >= rows) return;
    await this.call(id, 'write to', () => s.spreadsheets.batchUpdate({ spreadsheetId: id, requestBody: { requests: [{ appendDimension: { sheetId: p.sheetId, dimension: 'ROWS', length: rows - have + 20 } }] } }));
  }
  async writeCells(id: string, tab: string, cells: CellWrite[]) {
    const s = await this.sheets();
    await this.call(id, 'write to', () => s.spreadsheets.values.batchUpdate({
      spreadsheetId: id,
      requestBody: { valueInputOption: 'USER_ENTERED', data: cells.map((c) => ({ range: `${quoteTab(tab)}!${columnLetter(c.col)}${c.row}`, values: [[c.value]] })) },
    }));
  }
}

export async function accountWriter(): Promise<AccountSheetWriter | null> {
  if (!env.googleClientId || !env.googleClientSecret) return null;
  const s = await load();
  return s ? new AccountSheetWriter(s.email, s.refreshToken) : null;
}

/** Tests only: store a fake connection through the real encryption. */
export const __test_encrypt = encrypt;
