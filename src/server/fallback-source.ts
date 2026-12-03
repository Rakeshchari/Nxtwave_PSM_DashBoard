/**
 * Company sheets are often shared with the PSM team as VIEW access to a person, not as "Anyone with the link".
 * The share-link reader cannot open those; the connected Google account (Admin → Settings) can. This source tries the
 * normal reader first and falls back to the connected account, READ-ONLY (it never writes to a company sheet).
 *
 * The account path has no cheap "last modified" check, so it reports a time bucket (3 minutes) instead: the checker then
 * re-reads such a sheet about every 3 minutes, which keeps Google's read quota far away.
 */
import { formatTimestamp, type Values } from '@/core';
import { accountWriter, type AccountSheetWriter } from './google-account';
import { SheetAccessError, type CellWrite, type SheetSource, type Tab } from './sheets';

const BUCKET_MS = 3 * 60_000;
const notOpen = (e: unknown) => e instanceof SheetAccessError && /Cannot open|no tabs visible/i.test(e.message);

export class AccountFallbackSource implements SheetSource {
  private viaAccount = new Map<string, number>();
  constructor(private base: SheetSource, private acc: AccountSheetWriter) {}
  get accountEmail() { return this.base.accountEmail; }
  get canWrite() { return this.base.canWrite; }
  writeCells(id: string, tab: string, cells: CellWrite[]) { return this.base.writeCells(id, tab, cells); }

  /** Link reader first; when it can't open the file, the connected account (remembered for 10 minutes). */
  private async run<T>(id: string, viaBase: () => Promise<T>, viaAccount: () => Promise<T>): Promise<T> {
    const usingAccount = Date.now() - (this.viaAccount.get(id) ?? 0) < 10 * 60_000;
    if (!usingAccount) {
      try { return await viaBase(); } catch (e) { if (!notOpen(e)) throw e; }
    }
    try {
      const r = await viaAccount();
      this.viaAccount.set(id, Date.now());
      return r;
    } catch (e: any) {
      this.viaAccount.delete(id);
      if (e instanceof SheetAccessError && /needs to be connected again|Sheets API/.test(e.message)) throw e;
      throw new SheetAccessError(`Cannot open spreadsheet ${id}: it is not shared as "Anyone with the link", and the connected account (${this.acc.accountEmail}) cannot open it either.`);
    }
  }

  modifiedAt(id: string): Promise<string> {
    return this.run(id, () => this.base.modifiedAt(id), async () => {
      return formatTimestamp(new Date(Math.floor(Date.now() / BUCKET_MS) * BUCKET_MS));
    });
  }
  tabs(id: string): Promise<Tab[]> { return this.run(id, () => this.base.tabs(id), () => this.acc.tabs(id)); }
  values(id: string, tab: string): Promise<Values> { return this.run(id, () => this.base.values(id, tab), () => this.acc.values(id, tab)); }
  hyperlinks(id: string, tab: string): Promise<string[][]> { return this.run(id, () => this.base.hyperlinks(id, tab), async () => [] as string[][]); }
}

/** The normal source, plus the connected account as a read-only fallback when one is connected. */
export async function withAccountFallback(base: SheetSource): Promise<SheetSource> {
  if (base instanceof AccountFallbackSource) return base;
  const acc = await accountWriter().catch(() => null);
  return acc ? new AccountFallbackSource(base, acc) : base;
}
