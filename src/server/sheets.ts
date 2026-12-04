/**
 * Access to Google Sheets, behind one interface:
 *  - GoogleSheetSource: the service account. Reads with read-only scopes. `writeCells` (a separate client with
 *    the spreadsheets scope) is used ONLY for the PSM task sheet's 4 PSM columns (src/server/tasks.ts);
 *    company sheets are never written.
 *  - MemorySheetSource: in-memory sheets for the tests only
 *  - LinkSheetSource: link-shared sheets, read-only (cannot write)
 */
import { formatTimestamp, type Values } from '@/core';
import { env } from './env';

export interface Tab { title: string; sheetId: string }

export interface SheetSource {
  /** Drive "last modified" time as IST text; throws if the file can't be seen. */
  modifiedAt(spreadsheetId: string): Promise<string>;
  tabs(spreadsheetId: string): Promise<Tab[]>;
  values(spreadsheetId: string, tabTitle: string): Promise<Values>;
  /** Hyperlink URL behind each cell (for link cells that show text). */
  hyperlinks(spreadsheetId: string, tabTitle: string): Promise<string[][]>;
  /** The account the sheets must be shared with (shown in error messages). */
  readonly accountEmail: string;
  /** True when this source can write cells (service account or the in-memory test source). */
  readonly canWrite: boolean;
  /** Writes single cells (row/col are 1-based), values parsed as if typed by a user. */
  writeCells(spreadsheetId: string, tabTitle: string, cells: CellWrite[]): Promise<void>;
}

export interface CellWrite { row: number; col: number; value: string }

/** 1 → A, 27 → AA */
export function columnLetter(col: number): string {
  let s = '';
  for (let n = col; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

export class SheetAccessError extends Error {}

const quoteTab = (t: string) => `'${t.replace(/'/g, "''")}'`;

export class GoogleSheetSource implements SheetSource {
  readonly accountEmail = env.serviceAccountEmail;
  readonly canWrite = true;
  private clients: Promise<{ drive: any; sheets: any }>;
  private writer?: Promise<any>;

  constructor() {
    this.clients = (async () => {
      const { google } = await import('googleapis');
      const auth = new google.auth.JWT({
        email: env.serviceAccountEmail,
        key: env.serviceAccountKey,
        scopes: [
          'https://www.googleapis.com/auth/spreadsheets.readonly',
          'https://www.googleapis.com/auth/drive.metadata.readonly',
        ],
      });
      return { drive: google.drive({ version: 'v3', auth }), sheets: google.sheets({ version: 'v4', auth }) };
    })();
  }

  /** One retry on rate limits / transient errors; clear message for "not shared". */
  private async call<T>(what: string, id: string, fn: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await fn();
      } catch (e: any) {
        const code = Number(e?.code ?? e?.response?.status);
        if ((code === 429 || code >= 500) && attempt < 1) { await new Promise((r) => setTimeout(r, 2000)); continue; }
        if (code === 403 || code === 404) {
          throw new SheetAccessError(`Cannot open spreadsheet ${id} (${what}): it is not shared with ${this.accountEmail}, or it does not exist.`);
        }
        throw new SheetAccessError(`Google ${what} failed for ${id}: ${e?.message ?? e}`);
      }
    }
  }

  async modifiedAt(id: string) {
    const { drive } = await this.clients;
    const r: any = await this.call('Drive metadata', id, () => drive.files.get({ fileId: id, fields: 'modifiedTime', supportsAllDrives: true }));
    return formatTimestamp(new Date(r.data.modifiedTime));
  }

  async tabs(id: string) {
    const { sheets } = await this.clients;
    const r: any = await this.call('read', id, () => sheets.spreadsheets.get({ spreadsheetId: id, fields: 'sheets.properties(sheetId,title)' }));
    return (r.data.sheets ?? []).map((s: any) => ({ title: String(s.properties.title), sheetId: String(s.properties.sheetId) }));
  }

  async values(id: string, title: string) {
    const { sheets } = await this.clients;
    const r: any = await this.call('read', id, () => sheets.spreadsheets.values.get({
      spreadsheetId: id, range: quoteTab(title), valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'FORMATTED_STRING',
    }));
    return (r.data.values ?? []) as Values;
  }

  async hyperlinks(id: string, title: string) {
    const { sheets } = await this.clients;
    const r: any = await this.call('read', id, () => sheets.spreadsheets.get({
      spreadsheetId: id, ranges: [quoteTab(title)], fields: 'sheets.data.rowData.values.hyperlink',
    }));
    const rows = r.data.sheets?.[0]?.data?.[0]?.rowData ?? [];
    return rows.map((row: any) => (row.values ?? []).map((v: any) => String(v.hyperlink ?? '')));
  }

  async writeCells(id: string, title: string, cells: CellWrite[]) {
    if (!cells.length) return;
    this.writer ??= (async () => {
      const { google } = await import('googleapis');
      const auth = new google.auth.JWT({ email: env.serviceAccountEmail, key: env.serviceAccountKey, scopes: ['https://www.googleapis.com/auth/spreadsheets'] });
      return google.sheets({ version: 'v4', auth });
    })();
    const sheets = await this.writer;
    await this.call('write', id, () => sheets.spreadsheets.values.batchUpdate({
      spreadsheetId: id,
      requestBody: {
        valueInputOption: 'USER_ENTERED',
        data: cells.map((c) => ({ range: `${quoteTab(title)}!${columnLetter(c.col)}${c.row}`, values: [[c.value]] })),
      },
    })).catch((e: any) => {
      // Reading works with Viewer access; writing needs Editor.
      if (e instanceof SheetAccessError && /not shared/.test(e.message)) {
        throw new SheetAccessError(`Cannot write to spreadsheet ${id}: give ${this.accountEmail} Editor access on it.`);
      }
      throw e;
    });
  }
}

/** In-memory spreadsheets (tests only). `edit()` simulates an ISE editing a sheet. */
export class MemorySheetSource implements SheetSource {
  readonly accountEmail = 'test-service-account@example.com';
  canWrite = true;
  readOnly = new Set<string>(); // files the "service account" may read but not write (tests)
  writes: { id: string; tab: string; cells: CellWrite[] }[] = [];
  files = new Map<string, { modified: Date; tabs: { title: string; sheetId: string; values: Values; links?: string[][] }[] }>();
  hidden = new Set<string>();
  reads: Record<string, number> = {};
  clock: () => Date = () => new Date();

  add(id: string, tabs: { title: string; values: Values; links?: string[][] }[], modified?: Date) {
    this.files.set(id, { modified: modified ?? this.clock(), tabs: tabs.map((t, i) => ({ ...t, sheetId: String(i) })) });
  }
  edit(id: string, title: string, values: Values, at?: Date) {
    const f = this.file(id);
    const tab = f.tabs.find((t) => t.title === title);
    if (!tab) throw new Error('no tab ' + title);
    tab.values = values;
    f.modified = at ?? this.clock();
  }
  private file(id: string) {
    const f = this.files.get(id);
    if (!f || this.hidden.has(id)) throw new SheetAccessError(`Cannot open spreadsheet ${id}: it is not shared with ${this.accountEmail}, or it does not exist.`);
    return f;
  }
  async modifiedAt(id: string) { return formatTimestamp(this.file(id).modified); }
  async tabs(id: string) { return this.file(id).tabs.map((t) => ({ title: t.title, sheetId: t.sheetId })); }
  async values(id: string, title: string) {
    const tab = this.file(id).tabs.find((t) => t.title === title);
    if (!tab) throw new SheetAccessError(`Tab "${title}" not found`);
    this.reads[id] = (this.reads[id] ?? 0) + 1;
    return JSON.parse(JSON.stringify(tab.values));
  }
  async hyperlinks(id: string, title: string) {
    return this.file(id).tabs.find((t) => t.title === title)?.links ?? [];
  }
  async addTab(id: string, title: string): Promise<string> {
    const f = this.file(id);
    if (!this.canWrite || this.readOnly.has(id)) throw new SheetAccessError(`Cannot add a tab to spreadsheet ${id}: give ${this.accountEmail} Editor access on it.`);
    if (f.tabs.some((t) => t.title.toLowerCase() === title.toLowerCase())) throw new SheetAccessError(`A tab named "${title}" already exists.`);
    const sheetId = String(100 + f.tabs.length);
    f.tabs.push({ title, sheetId, values: [] });
    f.modified = this.clock();
    return sheetId;
  }
  async writeCells(id: string, title: string, cells: CellWrite[]) {
    const f = this.file(id);
    if (!this.canWrite || this.readOnly.has(id)) throw new SheetAccessError(`Cannot write to spreadsheet ${id}: give ${this.accountEmail} Editor access on it.`);
    const tab = f.tabs.find((t) => t.title === title);
    if (!tab) throw new SheetAccessError(`Tab "${title}" not found`);
    for (const c of cells) {
      while (tab.values.length < c.row) tab.values.push([]);
      const row = tab.values[c.row - 1];
      while (row.length < c.col) row.push('');
      row[c.col - 1] = c.value;
    }
    f.modified = this.clock();
    this.writes.push({ id, tab: title, cells });
  }
}

/** RFC 4180 CSV → rows (quoted cells, "" escapes, CRLF). */
export function parseCsv(text: string): Values {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

// One pass: an escaped backslash followed by "x41" must stay literal text (separate passes decoded it twice).
const unescapeJs = (s: string) => s.replace(/\\(x[0-9a-f]{2}|u[0-9a-f]{4}|[^])/gi,
  (_, e: string) => (e.length > 1 ? String.fromCharCode(parseInt(e.slice(1), 16)) : e));

/**
 * Sheets shared as "Anyone with the link can view", read through Google's public export — NO credentials.
 * Used when no service account is configured. Drive metadata is not available this way, so
 * an edit is detected by hashing the content: `modifiedAt` is the moment the content was first seen to change.
 * Each file is fetched at most once per `ttlMs` (one background check = one fetch per sheet).
 * Limits: no hyperlinks behind display text (plain URL cells work), and the sheets are readable by anyone
 * holding the link — prefer the service account for real student data.
 */
export class LinkSheetSource implements SheetSource {
  readonly accountEmail = 'anyone with the link (set sharing to "Anyone with the link → Viewer")';
  readonly canWrite = false;
  private cache = new Map<string, { at: number; tabs: Tab[]; values: Map<string, Values>; hash: string }>();
  private changed = new Map<string, { hash: string; at: Date }>();
  clock: () => Date = () => new Date();
  constructor(private ttlMs = 20_000, private fetcher: typeof fetch = fetch) {}

  private async get(url: string, id: string): Promise<string> {
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await this.fetcher(url, { redirect: 'follow', signal: AbortSignal.timeout(20_000) });
      } catch (e: any) {
        if (attempt < 1) continue;
        throw new SheetAccessError(`Google did not answer for ${id}: ${e?.message ?? e}`);
      }
      if ((res.status === 429 || res.status >= 500) && attempt < 1) { await new Promise((r) => setTimeout(r, 2000)); continue; }
      const type = res.headers.get('content-type') ?? '';
      // A private sheet answers 401/403/404, or redirects to the Google sign-in page (HTML instead of CSV).
      if (!res.ok || (url.includes('/export?') && type.includes('text/html')) || res.url.includes('accounts.google.com')) {
        throw new SheetAccessError(`Cannot open spreadsheet ${id}: it is not shared as "Anyone with the link can view", or it does not exist.`);
      }
      return res.text();
    }
  }

  private async load(id: string) {
    const hit = this.cache.get(id);
    if (hit && this.clock().getTime() - hit.at < this.ttlMs) return hit;
    const base = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(id)}`;
    const html = await this.get(`${base}/htmlview`, id);
    const tabs: Tab[] = [];
    for (const m of html.matchAll(/items\.push\(\{name: "((?:[^"\\]|\\.)*)",[^}]*?gid: "(\d+)"/g)) tabs.push({ title: unescapeJs(m[1]), sheetId: m[2] });
    if (!tabs.length) throw new SheetAccessError(`Cannot open spreadsheet ${id}: no tabs visible (is it shared as "Anyone with the link"?).`);
    const values = new Map<string, Values>();
    for (const t of tabs) values.set(t.title, parseCsv(await this.get(`${base}/export?format=csv&gid=${t.sheetId}`, id)));
    const { createHash } = await import('node:crypto');
    const hash = createHash('sha1').update(JSON.stringify([...values])).digest('hex');
    const entry = { at: this.clock().getTime(), tabs, values, hash };
    this.cache.set(id, entry);
    const seen = this.changed.get(id);
    if (!seen || seen.hash !== hash) this.changed.set(id, { hash, at: this.clock() });
    return entry;
  }

  async modifiedAt(id: string) { await this.load(id); return formatTimestamp(this.changed.get(id)!.at); }
  async tabs(id: string) { return (await this.load(id)).tabs.map((t) => ({ ...t })); }
  async values(id: string, title: string) {
    const v = (await this.load(id)).values.get(title);
    if (!v) throw new SheetAccessError(`Tab "${title}" not found`);
    return JSON.parse(JSON.stringify(v));
  }
  async hyperlinks() { return [] as string[][]; }
  async writeCells(id: string): Promise<void> {
    throw new SheetAccessError(`Cannot write to spreadsheet ${id}: link-shared sheets are read-only. Set up the service account (with Editor access on this sheet).`);
  }
  /** Drop the cached copy so the next read sees a change made elsewhere right away. */
  forget(id: string) { this.cache.delete(id); }
}

const g = globalThis as unknown as { __psmSheets?: SheetSource };

export function sheetSource(): SheetSource {
  if (!g.__psmSheets) {
    // Service account when configured (unless SHEET_SOURCE=link), otherwise the share-link reader.
    g.__psmSheets = env.googleConfigured && env.sheetSource !== 'link' ? new GoogleSheetSource() : new LinkSheetSource();
  }
  return g.__psmSheets;
}

export function setSheetSource(s: SheetSource) { g.__psmSheets = s; }
