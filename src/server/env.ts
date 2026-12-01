/**
 * Server-side configuration. Values are read lazily so importing never throws (next build has no secrets).
 * Same variable names as the team's other app, so the same service account and database work unchanged.
 */
const read = (name: string) => (process.env[name] ?? '').trim();
const list = (name: string) => read(name).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);

export const env = {
  /** Supabase transaction-pooler URL. Empty → DEMO MODE (in-memory database with sample data). */
  get databaseUrl() { return read('DATABASE_URL'); },
  /** Direct connection, used only by `npm run db:migrate`. */
  get directUrl() { return read('DIRECT_URL') || read('DATABASE_URL'); },
  get demoMode() { return !read('DATABASE_URL'); },
  /**
   * Demo sign-in is only offered when there is no database AND either this is not a production build or
   * ALLOW_DEMO=on. A production deploy that forgot DATABASE_URL therefore fails closed (nobody can sign in).
   */
  get demoAllowed() { return !read('DATABASE_URL') && (process.env.NODE_ENV !== 'production' || read('ALLOW_DEMO') === 'on'); },

  get googleClientId() { return read('GOOGLE_CLIENT_ID'); },
  get serviceAccountEmail() { return read('GCP_SERVICE_ACCOUNT_CLIENT_EMAIL'); },
  get serviceAccountKey() { return read('GCP_SERVICE_ACCOUNT_PRIVATE_KEY').replace(/^["']|["']$/g, '').replace(/\\n/g, '\n'); },
  /**
   * Where the sheets are read from: 'google' (service account, default when configured) or 'link'
   * (sheets shared as "Anyone with the link", no credentials — for demo sheets only).
   */
  get sheetSource(): 'google' | 'link' | '' { const v = read('SHEET_SOURCE').toLowerCase(); return v === 'link' || v === 'google' ? v : ''; },
  /** Link mode + demo database: the Main Spreadsheet and assignment sheet to start from (links or IDs). */
  get demoMainSheet() { return read('DEMO_MAIN_SHEET'); },
  get demoAssignmentSheet() { return read('DEMO_ASSIGNMENT_SHEET'); },
  /** Phase 2 demo: the "PSM Task Coordination" sheet (link or ID). */
  get demoTaskSheet() { return read('DEMO_TASK_SHEET'); },
  /** Link mode + demo database: real emails for mentors, e.g. "Rakesh=someone@company.in,Kasif=…". */
  get demoMentorEmails() {
    const out: Record<string, string> = {};
    read('DEMO_MENTOR_EMAILS').split(',').forEach((p) => { const [n, e] = p.split('='); if (n?.trim() && e?.trim()) out[n.trim().toLowerCase()] = e.trim().toLowerCase(); });
    return out;
  },
  /** OAuth client secret — only for connecting an admin's Google account to update the PSM task sheet. */
  get googleClientSecret() { return read('GOOGLE_CLIENT_SECRET'); },
  get googleConfigured() { return !!(read('GCP_SERVICE_ACCOUNT_CLIENT_EMAIL') && read('GCP_SERVICE_ACCOUNT_PRIVATE_KEY')); },

  /** HMAC key for session cookies (32+ random characters). Demo mode uses a throwaway key. */
  get sessionSecret() {
    const s = read('SESSION_SECRET');
    if (s.length >= 32) return s;
    if (!read('DATABASE_URL')) return 'demo-mode-session-secret-not-for-production-use';
    throw new Error('SESSION_SECRET must be set (32+ random characters).');
  },
  /** Emails that become ADMIN on their first Google sign-in (bootstrap only). */
  get bootstrapAdmins() { return list('BOOTSTRAP_ADMIN_EMAILS'); },
  /** Optional: only these email domains may sign in at all (e.g. nxtwave.co.in,nxtwave.in). */
  get allowedDomains() { return list('ALLOWED_EMAIL_DOMAINS'); },
  /** Shared secret for POST /api/cron/sync (external scheduler). */
  get cronSecret() { return read('CRON_SECRET'); },
  /** 'off' disables the in-process background checker (e.g. when only an external cron is used). */
  get syncWorker() { return read('SYNC_WORKER') !== 'off'; },
  get syncIntervalSeconds() { return Math.max(30, Number(read('SYNC_INTERVAL_SECONDS')) || 60); },
  get fullSyncHourIst() { const v = read('FULL_SYNC_HOUR_IST'); const h = v === '' ? NaN : Number(v); return Number.isInteger(h) && h >= 0 && h < 24 ? h : 7; },
  get isProduction() { return process.env.NODE_ENV === 'production'; },
};
