# PSM Dashboard

A live web portal for Placement Success Managers.

- **Every PSM signs in with their own Google work account.** Only accounts an admin has approved can get in.
- **Each PSM sees and manages only their own candidate pool.**
- **When an ISE updates a company sheet**, the candidate's owning PSM sees the change on their dashboard within about a minute or two. Ownership is matched by mobile number, whichever PSM handles that company.

```
 Company sheets ─┐   (read-only, service account)
 Main Spreadsheet ┼──▶  background checker (every 60 s) ──▶  Postgres (Supabase, schema psm_tracker)
 Assignment sheet ┘     reads only sheets Drive reports as changed            │
                                                                            ▼
 PSM / Admin  ──Sign in with Google──▶  Next.js app (Render)  ◀── dashboard asks "anything new?" every 15 s
```

| | |
|---|---|
| App | Next.js 14 + TypeScript, server API with every access rule checked on the server |
| Login | Google Identity Services. The ID token is verified on the server, then an `httpOnly` signed session cookie is issued. The user is re-checked on every request, so removing access takes effect immediately. |
| Data | Postgres in its own `psm_tracker` schema, with row-level security on. Each company's changes are saved in one transaction. |
| Sheet engine | The rules engine from the Apps Script version, ported unchanged (`src/core/engine.generated.js`), plus 72 app-level tests |
| Live | Quick check every 60 s (Drive metadata first; only edited sheets are read). The browser checks every 15 s and shows a pop-up and a browser notification. A full check of every company runs daily as a safety net. |

## Try it now (demo mode, no credentials)

```bash
npm install
npm run demo            # http://localhost:3100
```

With no `DATABASE_URL`, the app runs on an in-memory database with sample users, pools and company sheets.

- **Signing in:** click a sample user on the login page (no Google account needed).
- **Seeing a change arrive:** use **Simulate an ISE update** in the yellow bar. The portal picks the change up within a minute, or immediately with **Check now**.
- **A new company:** the fourth simulated update adds a company to the Main Spreadsheet. It is set up and monitored automatically.

### Demo on your real sheets (no credentials)
If the Main Spreadsheet, the assignment sheet and the company sheets are shared as **"Anyone with the link → Viewer"**, the portal can read them without a service account:

```bash
SHEET_SOURCE=link DEMO_MAIN_SHEET=<main sheet link> DEMO_ASSIGNMENT_SHEET=<assignment sheet link> DEMO_MENTOR_EMAILS="Rakesh=<rakesh's email>" npm run demo
```

What happens:
- **Users:** one demo user is created per mentor in the assignment sheet, and every mentor's pool is imported.
- **Companies:** they are discovered from the Main Spreadsheet, set up and checked every minute, as in production.
- **Detecting edits:** without credentials, the portal fetches each sheet once per check and compares its content.
- **Private sheets:** a sheet that isn't link-shared is reported in **Companies & sync**. Fix its link there, or in the Main Spreadsheet.

Use this for demo data only. Link-shared sheets are readable by anyone who has the link, so real student data should go through the service account.

Demo mode is refused in production builds unless `ALLOW_DEMO=on`. A real deploy that forgot `DATABASE_URL` therefore lets nobody in, instead of showing demo logins.

## Tests

```bash
npm test                # 72 tests: sync engine on the database + every API rule + edge cases + Phase 2 tasks
npm run typecheck
```

Covered:
- Day 1/4/5 detection, no duplicates across re-runs, pool-only tracking, ownership by mobile.
- Quick checks read only changed sheets; failure isolation; the sync lease.
- A new company is auto-imported, set up and notified in one check.
- Access control: 401 and 403 responses, CSRF header, instant revocation, PSM data isolation, `viewAs` honoured for admins only.
- Pool rules: add, edit, remove, restore, claim, no double ownership, mobile lock, transfer moves the history, audit log.
- Admin: users, last-admin protection, adding a company by link, assignment import, mapping preview.
- The real sheet layout end to end, with made-up people:
  - two companies in one file, picked by tab;
  - a private link is reported, then corrected in the Main Spreadsheet and followed, with no duplicate company;
  - "TR1 Selected, then 4 days of checks, then MR Rejected" gives exactly one notification per change, and the TR1 stage is kept;
  - an admin's link change is kept, not reverted by the next Main-sheet import;
  - the link reader.
- Edge cases (`test/edge.test.ts`): mobile formats, status text variations, cleared/restored statuses, duplicate rows, deleted and re-added rows, layout changes, pool add/transfer/remove/restore, unshared sheets and renamed tabs, Main Spreadsheet quirks, concurrent checks, API access edges, the link reader.

## Phase 2 — shortlisting tasks (PSM task sheet)
- Admin → **Settings & imports**: paste the "Edge Team PC || PSM Task Coordination" link (tab blank = first tab).
- An ISE adds a company row and picks a PSM in **Task Done by (PSM)** → that PSM gets one notification (HubSpot, internal sheet, JD, remarks, deadline, openings, profiles required). Re-picking another PSM notifies the new one. Names must match users' names, like MENTOR names.
- Rows are matched by **Job ID**, so sorting/inserting rows is safe. Rows already delivered when the sheet is first connected do not notify.
- **Shortlisting tasks** page: open / due within 12 h / overdue / delivered. The PSM fills Input, Output, Shortlisting Logic, Delivered and clicks **Update the sheet**; they can edit and update again any time. Text that starts with `= + - @` is written as text, never as a formula.
- Without write access (link mode, or Viewer only) the update is saved as **waiting to write** and written automatically on the next check once access exists.

## What each role can do

| PSM | Admin (everything a PSM can, plus) |
|---|---|
| Overview, notifications (read/unread), candidates, company-wise view, preparation list | View the whole team or "view as" any PSM |
| **My pool**: add, edit, remove or restore candidates. Every change is logged with who, when and before → after. | **Users & access**: approve, remove or restore access, make someone an admin. The last admin can't be removed. |
| Full company-by-company history of each candidate | **Pools**: all pools, unassigned candidates, transfer a candidate (their history moves with them) |
| **Check now**: runs a check immediately (at most once every 30 s) | **Companies & sync**: add a company by pasting its sheet link (set up automatically); edit mappings, preview, run, see failures |
| | **Settings & imports**: the Main Spreadsheet and assignment sheet, import pools, the service-account email to share sheets with |

Pool rules (enforced on the server):
- A mobile number belongs to **one** pool only.
- Adding someone from another PSM's pool is refused, with "ask an admin to transfer".
- An unassigned candidate can be claimed.
- A mobile number is locked once company activity has been tracked under it.

## Production setup

### 1. Database (Supabase)
Use the existing Supabase project; everything goes into the separate `psm_tracker` schema.
```bash
# .env.local: DIRECT_URL = the direct/session connection string (port 5432)
npm run db:migrate            # creates the schema, tables, RLS
npm run db:migrate -- --status
```
The app itself uses `DATABASE_URL` = the **transaction pooler** (port 6543).

### 2. "Sign in with Google" (OAuth client ID)
1. In Google Cloud Console, go to **APIs & Services → OAuth consent screen**. Set User type: **Internal** (only your Workspace accounts) and fill in the app name.
2. Go to **Credentials → Create credentials → OAuth client ID** and choose **Web application**.
3. **Authorized JavaScript origins:** `https://<your-service>.onrender.com` (and `http://localhost:3100` for local testing). No redirect URI is needed.
4. Copy the client ID into `GOOGLE_CLIENT_ID`. No client secret is needed: the server verifies Google's signed ID token.

### 3. Service account (reads the sheets)
Reuse the placements app's service account (`GCP_SERVICE_ACCOUNT_CLIENT_EMAIL` / `GCP_SERVICE_ACCOUNT_PRIVATE_KEY`).
1. In its Google Cloud project, enable the **Google Sheets API** and the **Google Drive API**.
2. Share each company sheet, the Main Spreadsheet and the assignment sheet with the service-account email as **Viewer**. The email is shown in **Settings & imports**.
3. Reads use read-only scopes (`spreadsheets.readonly`, `drive.metadata.readonly`). The only write is Phase 2's task sheet (below).
4. Share the **PSM task sheet** ("Edge Team PC || PSM Task Coordination") with the same email as **Editor**. The portal writes exactly 4 cells on a task's row: Input, Output, Shortlisting Logic, Task Delivered Date & Time.

### 4. Hosting (Render)
1. Put this folder in a GitHub repository.
2. In Render, go to **New → Blueprint** and pick the repository. `render.yaml` creates a Docker web service on the **Starter** plan; it has to be a plan that doesn't sleep, so the background checker keeps running.
3. Fill in the secret environment variables (see `.env.example`). `SESSION_SECRET` and `CRON_SECRET` are generated automatically.
4. Set `BOOTSTRAP_ADMIN_EMAILS` to your own work email. Optionally set `ALLOWED_EMAIL_DOMAINS` to your company domain(s).
5. Health check: `GET /api/health` (it also reports whether the database is reachable).

### 5. First sign-in
1. Sign in with Google using the bootstrap email. You are now the admin.
2. **Users & access:** add each PSM's work email, with the **Name exactly as in the mentor column** of the assignment sheet.
3. **Settings & imports:** paste the Main Spreadsheet link and its tab name, and the assignment-sheet link.
4. Click **Import now** to create the pools. You can test with one mentor first, e.g. "Rakesh".
5. Companies from the Main Spreadsheet appear and are set up automatically within a minute. Check **Companies & sync** for any company that needs a manual mapping.

## Operations

| | |
|---|---|
| Logs | Render → Logs. Each check that found something prints a line such as `[sync] quick COMPLETED: read 1, unchanged 41, changes 2`. |
| A company failed | **Companies & sync** shows the reason (sheet not shared, column renamed, …). Fix it; it is retried automatically when the sheet is edited, or press **Run**. |
| Wrong sheet or tab | Correct the link in the Main Spreadsheet, and the portal follows it on its next check. Or paste the new link in the company's **Edit** form; an admin's link is never overwritten by the Main Spreadsheet. Either way the company is set up again, and statuses already notified are not notified again. |
| Instant check | **Check now** (any user) or **Check changed sheets now** (admin). |
| External scheduler (optional) | `POST /api/cron/sync` with `Authorization: Bearer $CRON_SECRET` and body `{"mode":"quick"}` or `{"mode":"full"}`. Set `SYNC_WORKER=off` if only the external scheduler should run checks. |
| Several instances | Safe: a database lease ensures only one check runs at a time. |
| Rules & header names | Tables `psm_tracker.stage_rules` and `psm_tracker.header_aliases` are seeded with defaults and can be edited in SQL. |

### How "live" works, and its limits
Google doesn't push sheet edits to other applications. Every 60 seconds the server asks Google Drive which company sheets changed, and reads only those. Drive usually reports an edit within a minute, so an ISE's update typically reaches the PSM's dashboard in **1–2 minutes**. The open dashboard checks every 15 seconds and shows a pop-up, plus a browser notification if allowed. The daily full check catches anything Drive reported late.

## Credentials to provide

| Variable | Where it comes from |
|---|---|
| `DATABASE_URL`, `DIRECT_URL` | Supabase → Project settings → Database (pooler 6543 / direct 5432) |
| `GOOGLE_CLIENT_ID` | Step 2 above |
| `GCP_SERVICE_ACCOUNT_CLIENT_EMAIL`, `GCP_SERVICE_ACCOUNT_PRIVATE_KEY` | The existing service account (placements app) |
| `BOOTSTRAP_ADMIN_EMAILS` | Your work email |
| `ALLOWED_EMAIL_DOMAINS` (optional) | Your company domain(s) |
| Render | A Starter web service; this repository on GitHub |

## Project layout

```
src/core/          engine (pure, ported from the Apps Script version) + typed entry point
src/server/        db, auth, api router, sync, pool, admin, dashboard, sheets (Google / in-memory), scheduler, demo
src/app/           pages (/, /login) and the single API route /api/[...path]
src/components/    UI: App shell, views, pool management, admin screens, history
db/migrations/     SQL (schema psm_tracker)
test/              node:test suites (in-memory Postgres + in-memory sheets)
```
