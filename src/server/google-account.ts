/**
 * A Google account an admin connects once (Admin → Settings) so the portal can update the PSM task sheet
 * as that person — no service account needed for writing.
 *
 *  - The admin approves in a Google pop-up (authorization-code flow, redirect "postmessage"); the server swaps
 *    the code for a refresh token using GOOGLE_CLIENT_SECRET. No password is ever seen or stored.
 *  - The refresh token is stored encrypted (AES-256-GCM, key derived from SESSION_SECRET) in the settings table.
 *  - Scopes: spreadsheets, documents (reads the drill-down Docs; the only thing ever written there is a NEW tab with a
 *    candidate's drill-down, never an existing tab), drive.file (only files the
 *    portal itself creates: the prep documents) and openid email to know whose account it is.
 *    In sheets, only the cells a PSM submits are written.
 */
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { formatTimestamp, type Values } from '@/core';
import { env } from './env';
import { badRequest } from './errors';
import { S, getSetting, setSetting } from './settings';
import { SheetAccessError, columnLetter, type CellWrite, type Tab } from './sheets';

export interface TypedWrite { row: number; col: number; kind: 'text' | 'date' | 'time'; value: string | number; pattern?: string }

export const WRITER_SCOPES = ['openid', 'email', 'https://www.googleapis.com/auth/spreadsheets', 'https://www.googleapis.com/auth/documents', 'https://www.googleapis.com/auth/drive.file'];

interface Stored { email: string; refreshToken: string; connectedAt: string; connectedBy: string; docs?: boolean; docsEdit?: boolean; drive?: boolean }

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

export async function writerAccount(): Promise<{ connected: boolean; email: string; connectedAt: string; connectedBy: string; available: boolean; docs: boolean; docsEdit: boolean; drive: boolean }> {
  const s = await load();
  return { connected: !!s, email: s?.email ?? '', connectedAt: s?.connectedAt ?? '', connectedBy: s?.connectedBy ?? '', available: !!(env.googleClientId && env.googleClientSecret), docs: !!s?.docs, docsEdit: !!s?.docsEdit, drive: !!s?.drive };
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
  const stored: Stored = { email, refreshToken: tokens.refresh_token, connectedAt: formatTimestamp(), connectedBy: by, docs: String(tokens.scope ?? '').includes('auth/documents'), docsEdit: /auth\/documents(\s|$)/.test(String(tokens.scope ?? '')), drive: String(tokens.scope ?? '').includes('auth/drive.file') };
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
      if (/invalid_grant|expired or revoked/i.test(msg)) throw new SheetAccessError(`The connected Google account (${this.accountEmail}) needs to be connected again (Admin → Settings).`);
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
  /** A Google Doc with all its tabs as plain text (read only). */
  async document(id: string): Promise<{ title: string; tabs: { id: string; title: string; text: string }[] }> {
    const { google, client } = await oauthClient();
    client.setCredentials({ refresh_token: this.refreshToken });
    let data: any;
    try {
      ({ data } = await (google.docs({ version: 'v1', auth: client }).documents as any).get({ documentId: id, includeTabsContent: true }));
    } catch (e: any) {
      const code = Number(e?.code ?? e?.response?.status);
      const msg = String(e?.response?.data?.error?.message ?? e?.response?.data?.error_description ?? e?.message ?? e);
      if (/insufficient.*scope|SCOPE_INSUFFICIENT|invalid_grant|expired or revoked/i.test(msg)) throw new SheetAccessError(`Connect ${this.accountEmail} again (Admin → Settings & imports → Switch account) and allow Google Docs.`);
      if (/has not been used|is disabled|SERVICE_DISABLED/i.test(msg)) throw new SheetAccessError('Turn on the Google Docs API in the Google Cloud project of the sign-in client, then try again.');
      if (code === 403 || code === 404) throw new SheetAccessError(`${this.accountEmail} cannot open a drill-down document of this company. Share it with that account.`);
      throw new SheetAccessError(`Google Docs could not be read: ${msg}`);
    }
    return { title: String(data.title ?? 'Drill-downs'), tabs: docTabs(data) };
  }
  /**
   * Adds ONE new tab to an existing Google Doc and writes a drill-down into it. Existing tabs are never touched.
   * `lines`: "# Heading" lines become bold headings, "- x" lines become bullets, anything else is plain text.
   */
  async addDocTab(docId: string, title: string, lines: string[]): Promise<{ tabId: string; url: string }> {
    const { google, client } = await oauthClient();
    client.setCredentials({ refresh_token: this.refreshToken });
    const docs: any = google.docs({ version: 'v1', auth: client });
    const fail = (e: any): never => {
      const code = Number(e?.code ?? e?.response?.status);
      const msg = String(e?.response?.data?.error?.message ?? e?.response?.data?.error_description ?? e?.message ?? e);
      if (/insufficient.*scope|SCOPE_INSUFFICIENT|invalid_grant|expired or revoked/i.test(msg)) throw new SheetAccessError(`Connect ${this.accountEmail} again (Settings → Google account → Switch account) and allow editing Google Docs.`);
      if (/has not been used|is disabled|SERVICE_DISABLED/i.test(msg)) throw new SheetAccessError('Turn on the Google Docs API in the Google Cloud project of the sign-in client, then try again.');
      if (code === 403 || code === 404) throw new SheetAccessError(`NO_EDIT: ${this.accountEmail} cannot edit this document. Give that account Editor access to it.`);
      throw new SheetAccessError(`The tab could not be added: ${msg}`);
    };
    let tabId = '';
    try {
      const made = await docs.documents.batchUpdate({ documentId: docId, requestBody: { requests: [{ addDocumentTab: { tabProperties: { title: title.slice(0, 100) } } }] } });
      tabId = String(made.data.replies?.[0]?.addDocumentTab?.tabProperties?.tabId ?? '');
      if (!tabId) throw new Error('Google did not return the new tab.');
      const plan = docTabPlan(lines, tabId);
      if (plan.length) await docs.documents.batchUpdate({ documentId: docId, requestBody: { requests: plan } });
    } catch (e: any) { if (tabId) { throw new SheetAccessError(`The tab "${title}" was added but its text could not be written: ${String(e?.message ?? e).slice(0, 160)}`); } fail(e); }
    return { tabId, url: `https://docs.google.com/document/d/${docId}/edit?tab=${encodeURIComponent(tabId)}` };
  }
  /**
   * Creates a new Google Doc from a Word file in this account's Drive and lets anyone with the link read it.
   * If the organisation forbids public links, it is shared with the organisation instead.
   */
  async createSharedDoc(title: string, docx: Buffer): Promise<{ url: string; shared: 'anyone' | 'domain' | 'private' }> {
    const { google, client } = await oauthClient();
    client.setCredentials({ refresh_token: this.refreshToken });
    const drive = google.drive({ version: 'v3', auth: client });
    let file: any;
    try {
      ({ data: file } = await drive.files.create({ requestBody: { name: title, mimeType: 'application/vnd.google-apps.document' }, media: { mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', body: Readable.from(docx) }, fields: 'id,webViewLink' }));
    } catch (e: any) {
      const msg = String(e?.response?.data?.error?.message ?? e?.response?.data?.error_description ?? e?.message ?? e);
      if (/insufficient.*(scope|permission)|SCOPE_INSUFFICIENT|invalid_grant|expired or revoked/i.test(msg)) throw new SheetAccessError(`Connect ${this.accountEmail} again (Admin → Settings & imports → Switch account) and allow Google Drive.`);
      if (/has not been used|is disabled|SERVICE_DISABLED/i.test(msg)) throw new SheetAccessError('Turn on the Google Drive API in the Google Cloud project of the sign-in client, then try again.');
      throw new SheetAccessError(`The Google Doc could not be created: ${msg}`);
    }
    const url = String(file.webViewLink ?? `https://docs.google.com/document/d/${file.id}/edit`);
    const share = (requestBody: Record<string, string>) => drive.permissions.create({ fileId: String(file.id), requestBody }).then(() => true, () => false);
    if (await share({ type: 'anyone', role: 'reader' })) return { url, shared: 'anyone' };
    if (await share({ type: 'domain', role: 'reader', domain: this.accountEmail.split('@')[1] })) return { url, shared: 'domain' };
    return { url, shared: 'private' };
  }
  /** Moves a Google Doc this portal created to the Drive bin (it can be restored from there for 30 days). */
  async trashDoc(url: string): Promise<boolean> {
    const id = url.match(/\/d\/([\w-]+)/)?.[1];
    if (!id) return false;
    const { google, client } = await oauthClient();
    client.setCredentials({ refresh_token: this.refreshToken });
    try { await google.drive({ version: 'v3', auth: client }).files.update({ fileId: id, requestBody: { trashed: true } }); return true; } catch { return false; }
  }
  async writeCells(id: string, tab: string, cells: CellWrite[]) {
    const s = await this.sheets();
    await this.call(id, 'write to', () => s.spreadsheets.values.batchUpdate({
      spreadsheetId: id,
      requestBody: { valueInputOption: 'USER_ENTERED', data: cells.map((c) => ({ range: `${quoteTab(tab)}!${columnLetter(c.col)}${c.row}`, values: [[c.value]] })) },
    }));
  }
}

const blockText = (blocks: any[] = []): string => blocks.map((b) => {
  if (b.paragraph) return (b.paragraph.bullet ? '- ' : '') + (b.paragraph.elements ?? []).map((e: any) => e.textRun?.content ?? '').join('');
  if (b.table) return (b.table.tableRows ?? []).map((r: any) => (r.tableCells ?? []).map((c: any) => blockText(c.content).trim()).join(' | ')).join('\n') + '\n';
  return '';
}).join('');

/** Pure: Docs API requests that put the lines into the tab (one insert, then styles on the inserted ranges). */
export function docTabPlan(lines: string[], tabId: string): any[] {
  const parsed = lines.map((l) => (/^#\s+/.test(l) ? { kind: 'h', t: l.replace(/^#\s+/, '') } : /^-\s+/.test(l) ? { kind: 'b', t: l.replace(/^-\s+/, '') } : { kind: 'p', t: l }));
  const text = parsed.map((p) => p.t).join(String.fromCharCode(10)) + String.fromCharCode(10);
  const reqs: any[] = [{ insertText: { location: { index: 1, tabId }, text } }];
  let at = 1;
  for (const p of parsed) {
    const end = at + p.t.length;
    if (p.kind === 'h' && p.t) reqs.push({ updateTextStyle: { range: { startIndex: at, endIndex: end, tabId }, textStyle: { bold: true }, fields: 'bold' } });
    if (p.kind === 'b') reqs.push({ createParagraphBullets: { range: { startIndex: at, endIndex: end, tabId }, bulletPreset: 'BULLET_DISC_CIRCLE_SQUARE' } });
    at = end + 1;
  }
  return reqs;
}

/** All tabs of a Docs API response, child tabs included, in the order the Doc shows them. */
export function docTabs(data: any): { id: string; title: string; text: string }[] {
  const out: { id: string; title: string; text: string }[] = [];
  const walk = (tabs: any[] = [], parent = '') => tabs.forEach((t) => {
    const title = String(t.tabProperties?.title ?? 'Tab');
    out.push({ id: String(t.tabProperties?.tabId ?? out.length), title: parent ? `${parent} › ${title}` : title, text: blockText(t.documentTab?.body?.content) });
    walk(t.childTabs, title);
  });
  walk(data?.tabs);
  return out;
}

export async function accountWriter(): Promise<AccountSheetWriter | null> {
  if (!env.googleClientId || !env.googleClientSecret) return null;
  const s = await load();
  return s ? new AccountSheetWriter(s.email, s.refreshToken) : null;
}

/** Tests only: store a fake connection through the real encryption. */
export const __test_encrypt = encrypt;
