/**
 * Server-side configuration. Values are read lazily so importing never throws (next build has no secrets).
 * Same variable names as the team's other app, so the same service account and database work unchanged.
 */
const read = (name: string) => (process.env[name] ?? '').trim();
const list = (name: string) => read(name).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);

export const env = {
  /** Supabase transaction-pooler URL (required). */
  get databaseUrl() { return read('DATABASE_URL'); },
  /** Direct connection, used only by `npm run db:migrate`. */
  get directUrl() { return read('DIRECT_URL') || read('DATABASE_URL'); },

  get googleClientId() { return read('GOOGLE_CLIENT_ID'); },
  get serviceAccountEmail() { return read('GCP_SERVICE_ACCOUNT_CLIENT_EMAIL'); },
  get serviceAccountKey() { return read('GCP_SERVICE_ACCOUNT_PRIVATE_KEY').replace(/^["']|["']$/g, '').replace(/\\n/g, '\n'); },
  /**
   * Where the sheets are read from: 'google' (service account) or 'link' (sheets shared as "Anyone with the
   * link → Viewer", no credentials). Default: the service account when configured, otherwise 'link'.
   */
  get sheetSource(): 'google' | 'link' | '' { const v = read('SHEET_SOURCE').toLowerCase(); return v === 'link' || v === 'google' ? v : ''; },
  /** OAuth client secret — only for connecting an admin's Google account to update the PSM task sheet. */
  get googleClientSecret() { return read('GOOGLE_CLIENT_SECRET'); },
  get googleConfigured() { return !!(read('GCP_SERVICE_ACCOUNT_CLIENT_EMAIL') && read('GCP_SERVICE_ACCOUNT_PRIVATE_KEY')); },

  /** AI keys for generating prep documents (comma-separated for several): Gemini first, Mistral as backup. */
  get geminiApiKey() { return read('GEMINI_API_KEY'); },
  get geminiModel() { return read('GEMINI_MODEL') || 'gemini-flash-latest'; },
  get mistralApiKey() { return read('MISTRAL_API_KEY'); },
  get mistralModel() { return read('MISTRAL_MODEL') || 'mistral-large-latest'; },

  /** HMAC key for session cookies (32+ random characters). */
  get sessionSecret() {
    const s = read('SESSION_SECRET');
    if (s.length >= 32) return s;
    throw new Error('SESSION_SECRET must be set (32+ random characters).');
  },
  /** Emails that become ADMIN on their first Google sign-in (bootstrap only). */
  get bootstrapAdmins() { return list('BOOTSTRAP_ADMIN_EMAILS'); },
  /** Optional: only these email domains may sign in at all (e.g. nxtwave.co.in,nxtwave.in). */
  get allowedDomains() { return list('ALLOWED_EMAIL_DOMAINS'); },
  /** Shared secret for POST /api/cron/sync (external scheduler). */
  get cronSecret() { return read('CRON_SECRET'); },
  /** Shared secret for POST /api/hooks/sheet-changed (the Apps Script in the PSM sheet). */
  get hookSecret() { return read('SHEET_HOOK_SECRET'); },
  /** 'off' disables the in-process background checker (e.g. when only an external cron is used). */
  get syncWorker() { return read('SYNC_WORKER') !== 'off'; },
  get syncIntervalSeconds() { return Math.max(30, Number(read('SYNC_INTERVAL_SECONDS')) || 60); },
  get fullSyncHourIst() { const v = read('FULL_SYNC_HOUR_IST'); const h = v === '' ? NaN : Number(v); return Number.isInteger(h) && h >= 0 && h < 24 ? h : 7; },
  get isProduction() { return process.env.NODE_ENV === 'production'; },
};
