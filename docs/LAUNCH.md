# RMS: Launch guide

How to put space17 RMS into production, keep it safe, and get it back if something goes wrong. Steps marked **Owner** need an account or a decision from the organisation; the rest are already built and tested.

## 1. What the owner needs to provide

| Item | Why | Where it goes |
|---|---|---|
| **Domain** (for example `rms.space17.org`) | The address people open, and the sender for email | Hosting provider and Resend |
| **Resend account** with that domain verified | Sends invitations, notifications and reminders | `RESEND_API_KEY`, `EMAIL_FROM` |
| **Production Supabase project** (Pro plan, in a region close to Nigeria such as `eu-west`) | Database, sign-in and file storage; Pro adds daily backups | `NEXT_PUBLIC_SUPABASE_*`, `SUPABASE_SECRET_KEY` |
| **Hosting** for the Next.js app (for example Vercel Pro) | Runs the app and the email job every few minutes | Environment settings |
| **Cloudflare Turnstile** site and secret key (free) | Stops bots on sign-in, password reset, join and access requests | `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`, and Supabase Auth settings |
| **Logo** | Done: the space17 logo stays. Each organisation can upload its own in Settings | |
| **Privacy adviser (NDPA)** | Confirms the privacy notice, processors, transfers and how long data is kept | Section 7 |
| **First superadmin email** | The person who invites organisations | Entered once after deployment |

Keys go only into the hosting provider's environment settings, never into chat, email or the code.

## 2. Settings

| Name | Example | Notes |
|---|---|---|
| `NEXT_PUBLIC_APP_URL` | `https://rms.space17.org` | Must start with `https://` in production; this turns on HSTS and secure cookies |
| `NEXT_PUBLIC_SUPABASE_URL` | `https://<project>.supabase.co` | |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | `sb_publishable_…` | Safe for browsers |
| `SUPABASE_SECRET_KEY` | `sb_secret_…` | **Server only.** Never prefix with `NEXT_PUBLIC_` |
| `RESEND_API_KEY` | `re_…` | Server only |
| `EMAIL_FROM` | `space17 RMS <no-reply@rms.space17.org>` | Domain must be verified in Resend |
| `CRON_SECRET` | 40+ random characters | The email job only answers when called with this |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | | Both set turns the check on |
| `NEXT_PUBLIC_VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | From `pnpm exec web-push generate-vapid-keys` | Both set turns on push notifications. Generate once and keep: new keys mean everyone turns notifications on again |

Generate `CRON_SECRET` with `openssl rand -base64 36`.

The installed app (home screen, dock or taskbar) needs nothing extra: it uses `/manifest.webmanifest`, `/sw.js` and the icons in `public/icons`. Redraw the icons with `node scripts/pwa-icons.mjs` if the mark changes.

## 3. Deploying

1. **Supabase project.** Create it, then link and push the schema from this repository:
   `pnpm supabase link --project-ref <ref>` and `pnpm supabase db push`.
2. **Supabase Auth settings** (dashboard → Authentication):
   - Site URL: the app address. Redirect URLs: `https://<domain>/auth/callback`.
   - Turn **off** public sign-ups (people join by invitation only). Turn on email confirmation.
   - MFA: TOTP on.
   - SMTP: Resend's SMTP details, so Supabase's own emails (password reset) come from your domain.
   - Bot protection: Turnstile, with the same secret key as the app.
   - Rate limits: keep the defaults or lower; sign-in attempts are also limited per address.
3. **Storage.** The `attachments` bucket is created by the migrations and stays private.
4. **Hosting.** Connect the repository, set the settings above, and deploy the `main` branch.
5. **Email and push job.** Schedule `GET https://<domain>/api/jobs/email` every 5 minutes with the header `Authorization: Bearer <CRON_SECRET>`. On Vercel Pro this is a cron in `vercel.json`; any scheduler that can send a header works.
6. **First superadmin.** On a trusted computer, put the production `NEXT_PUBLIC_SUPABASE_URL` and `SUPABASE_SECRET_KEY` in `.env.local` and run `pnpm create-superadmin`. It asks for the email and password and stores nothing in files. Remove the secret key from `.env.local` afterwards. The superadmin then signs in, sets up two-step verification and saves their recovery codes.
7. **Smoke test** on a real phone: invite an organisation, accept, set up two-step verification, create a request, approve it, record a payment, add an expense with a photo, send a report, issue a receipt, download a report PDF.

## 4. Security review (M6)

Checked on 29 November 2026. No open critical or high findings.

| Area | Result |
|---|---|
| Database access | Every table has Row Level Security; anonymous users can run no function and read no table; every privileged function has a fixed search path; private helpers are not exposed through the API. 607 database tests, including isolation between organisations |
| Sign-in | Two-step verification required for roles that change data; one-time **recovery codes** (hashed, rate-limited, every use audited, other sessions signed out); session cookies are HttpOnly and, in production, Secure |
| Bots | Cloudflare Turnstile on public forms (checked by Supabase Auth for sign-in and reset, and by the app for join and access requests), plus hidden honeypot fields |
| Browser | Content Security Policy, HSTS (production), no framing, no referrer off-site, camera only where needed |
| Files | Private bucket, short-lived signed links, contents checked against their type, uploaded spreadsheets checked for zip bombs before reading |
| Downloads | Built from what the person can already see; cells that look like formulas are written as text; every download is in the audit log |
| Dependencies | `pnpm audit --prod`: no known vulnerabilities |

Run the same checks again before launch with `pnpm supabase test db`, `pnpm test`, `pnpm test:e2e` and `pnpm audit --prod`.

## 5. Load test

`scripts/load/seed.sql` builds one organisation with **250 people in 10 departments and a year of activity** (8,532 expenses, 2,844 requests) through the app's own database functions, on the disposable test stack. `scripts/load/bench.sql` then times the database work behind each page, 20 runs each, as staff, a head, Finance and an admin.

The first run found pages taking 1 to 3 seconds for heads and admins, because access was checked one row at a time. After the fix (`20261129000600_faster_lists.sql`):

| Page (person) | Before, average | After, average |
|---|---|---|
| All expenses (head) | 2,888 ms | 9 ms |
| All requests (head) | 2,237 ms | 9 ms |
| Spending, 12 months (head) | 1,946 ms | under 20 ms |
| Dashboard counts (admin) | 889 ms | under 40 ms |
| Reports list (admin) | 274 ms | 14 ms |
| Everything else | | under 80 ms |

`scripts/load/equivalence.sql` confirms, for every one of the 250 people, that the faster lists show exactly the same requests, approvals and expenses as the original rules.

One report with 850 lines opens in about 0.5 seconds. That size comes from the test squeezing a year into two months; a typical month of around 100 lines takes about 60 ms.

To repeat: `node scripts/test-e2e.mjs --list` (resets the test stack), then
`docker exec -i supabase_db_space17-rms-test psql -U postgres < scripts/load/seed.sql` and the same for `bench.sql`.

## 6. Backups and restore

**Automatic:** Supabase Pro keeps daily backups for 7 days. Turn on Point-in-Time Recovery if the budget allows.

**Our own copy, weekly and before every release:**

```sh
BACKUP_DB_URL='postgresql://postgres.<ref>:<password>@<host>:5432/postgres' \
SUPABASE_URL='https://<ref>.supabase.co' SUPABASE_SECRET_KEY='sb_secret_…' \
node scripts/backup.mjs
```

This writes `backups/<time>/` with roles, schema, data, every stored file and a manifest of file fingerprints. It contains personal data: keep it encrypted (for example an encrypted disk image) and off shared drives. Keep four weekly copies.

**Restore** into a new, empty Supabase project:

```sh
RESTORE_DB_URL='postgresql://…new project…' SUPABASE_URL='https://<new-ref>.supabase.co' \
SUPABASE_SECRET_KEY='sb_secret_…' node scripts/restore.mjs backups/<time>
```

Then point the app's settings at the new project and redeploy.

**Drill, 29 November 2026:** the load-test database (250 people, 8,532 expenses, 21,350 audit entries) and three stored files were backed up from one local stack and restored into a brand-new empty one. Every table's row count matched, access rules worked on the restored copy (a head saw exactly their department's expenses), and all files were byte-for-byte identical. Repeat the drill every quarter, against a spare Supabase project.

## 7. Privacy (NDPA), for the adviser

To confirm before launch:

- **What is collected:** names, work emails, phone numbers (optional), bank details for repayments (shown only when revealed, and every reveal is logged), receipts and photos, request and expense records, audit history. Children are invited like everyone else and need an email.
- **Processors:** Supabase (database, sign-in, files), the hosting provider, Resend (email), and Cloudflare (bot check).
- **Transfers:** the regions of those services, outside Nigeria.
- **Retention:** how long to keep expenses, reports and audit history after a person leaves (finance records are commonly kept six years).
- **Notice:** done at `/privacy` (draft for the adviser to check). It is public, linked under every sign-in and join screen, on the Account page and in every email footer. Questions go to `PRIVACY_EMAIL` in `src/config/constants.ts`, which must be a working mailbox.
- **Rights:** how a person asks for a copy of their data or for corrections.

## 8. Pilot

One department runs a full month on the live system: requests, approvals, payments, expenses with receipts, the monthly report, Finance review and closing the month. Check that people can use it on their own phones, note any confusing words, and fix them before inviting all departments.
