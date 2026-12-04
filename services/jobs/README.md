# Career Command Centre

> **Inside the Niveshaay app (this copy).** This app is the **Jobs** card of the Niveshaay app and is
> **private to jay.chaudhari@niveshaay.com only**: the app's API refuses everyone else (other admins
> included) with 404, and this server checks the same e-mail again on every request
> (`src/lib/hub-auth.ts`). It is built with `basePath: "/jobs-app"`, started by the API
> (`apps/api/src/lib/jobsEngine.ts`) on 127.0.0.1, and its password login is switched off there.
> Build it with `npm ci && npm run build`, then restart the API. Do **not** also run it on its own
> (`npm run start`): only one process may open its database folder. The sections below describe the
> stand-alone app; sign-in, port 3000 and Vercel don't apply here.

A private, single-user job-search workspace. It finds openings from legitimate sources, scores each one against
your profile, separates advertised from estimated salary, tracks applications on a Kanban board, and writes
tailored resumes and cover letters.

It runs on your own computer (zero setup, embedded database) or on Vercel with a Postgres database such as Supabase.

> **What runs automatically without any key:**
>
> - the public job boards of 17 companies: Groww, Upstox, Kotak Mahindra Bank, Paytm and 13 international product
>   companies that hire in India or remotely;
> - three remote-job boards (Himalayas, We Work Remotely and Jobicy), kept to roles open to applicants in India.
>
> Adzuna, Jooble and Google Jobs need API keys, and RSS needs feed URLs (see [Where jobs come from](#where-jobs-come-from)).
> Jobs from LinkedIn, Naukri and the other portals are added by link, by paste, manually or by CSV.

---

## Contents

1. [Run it on your computer](#run-it-on-your-computer)
2. [First-time setup in the app](#first-time-setup-in-the-app)
3. [Where jobs come from](#where-jobs-come-from)
4. [International remote jobs](#international-remote-jobs)
5. [Scheduled scans](#scheduled-scans)
6. [Deploy to Vercel with Supabase](#deploy-to-vercel-with-supabase)
7. [Environment variables](#environment-variables)
8. [How matching and salary data work](#how-matching-and-salary-data-work)
9. [Security and privacy](#security-and-privacy)
10. [Development](#development)
11. [Status: done, pending, not yet verified](#status-done-pending-not-yet-verified)
12. [Troubleshooting](#troubleshooting)

---

## Run it on your computer

Needs **Node.js 20.9 or newer** (tested on 22).

```bash
npm install
npm run build
npm run start          # http://localhost:3000
```

Use `npm run dev` instead of `build` + `start` while changing code.

**On Windows, double-click `start-app.cmd` instead.** It builds the app if there is no build yet, then starts it on
http://localhost:3000, accepting connections only from this computer (plain `npm run start` also accepts them from
other devices on your network). Keep its window open while you use the app; closing the window stops it.

**Signing in.** The password is `APP_PASSWORD` in `.env.local`, which already exists, with random secrets generated
for this machine. Open it in a text editor to read or change the password. Never commit or share this file.

**Database.** With `DATABASE_URL` empty, the app uses an embedded Postgres (PGlite) stored in `PGLITE_DIR`. Keep that
folder **outside OneDrive, Dropbox or any synced folder**: sync tools can corrupt a live database. `.env.local`
points at `C:/Users/Admin/jobsearch-data/pglite`. The schema is created automatically on first start. Only one
process may open a PGlite folder at a time, so stop the app before running `npm run db:migrate` against it.

**Scheduled scans need the app running.** On your computer the built-in scheduler only runs while the app is
running, from `start-app.cmd` or `npm run start` (see [Scheduled scans](#scheduled-scans)).

## First-time setup in the app

1. **Settings → Profile**: check the experience, roles, skills and certifications. Scores are only as good as this.
2. **Settings → Preferences and Categories**: salary floor, cities, work modes, whether to include international
   remote jobs (on by default), and the A–F job categories. Category F (₹15 LPA+) only counts *advertised* salaries.
3. **Resume Studio**: upload your resumes (PDF or DOCX) and assign each one a track.
4. **Sources & Scans**: turn on the sources you have keys for, add RSS feeds, and check the automation status.
5. **Companies**: 17 companies are already monitored. Every other target company's page says what was checked on
   2 December 2026 and why the app cannot read its openings, with its careers link where one was found. To add a
   company, set a careers source (an ATS board, an Oracle career site or a careers page) and switch on monitoring.
   `npm run probe:ats` reports which target companies publish a public job board.
6. **Settings → Notifications**: choose channels and test each one.
7. Click **Scan Jobs Now**. If nothing is configured, the app says so instead of reporting an empty success.

## Where jobs come from

Every stored job keeps its real source URL. No listing, company or salary is ever generated.

| Source | Access | What it needs |
|---|---|---|
| Company job boards: Greenhouse, Lever, Ashby, SmartRecruiters | Automated (public posting APIs) | A board id per company. 16 companies are preset. |
| Oracle Recruiting Cloud career sites | Automated (the site's public job API) | The career-site URL, e.g. `…oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX`. Kotak Mahindra Bank is preset. |
| Company careers pages | Automated, only if the page publishes schema.org `JobPosting` data and robots.txt allows it | The careers URL |
| Himalayas, We Work Remotely, Jobicy | Automated (Himalayas' and Jobicy's public APIs, We Work Remotely's RSS feeds) | Nothing. Only remote roles open to applicants in India are kept; see [International remote jobs](#international-remote-jobs). |
| RSS / Atom job feeds | Automated | Feed URLs (Sources & Scans) |
| Adzuna (India) | Official API | `ADZUNA_APP_ID`, `ADZUNA_APP_KEY` (free developer key) |
| Jooble | Official API | `JOOBLE_API_KEY` (on request) |
| Google Jobs via SerpApi | Official API (paid) | `SERPAPI_API_KEY`. Surfaces postings that also appear on LinkedIn, Naukri, Indeed and others. |
| LinkedIn, Naukri, Indeed, Foundit, Glassdoor, TimesJobs, Apna, Instahyre, Cutshort, Wellfound, iimjobs, hirist | **Manual only.** They offer no permitted public job-search API, and their terms prohibit automated collection. | Paste the job link (**Import from link**), paste the description, add the job manually or import a CSV |

The app never bypasses logins, CAPTCHAs, robots.txt or anti-bot measures. **Import from link** makes a single request,
like opening the page in a browser. If the site blocks it or needs a sign-in, you paste the description instead and
the link is kept as the source. Every request uses a generic user agent, paced at one request per second per site.

### Which target companies can be monitored (checked 2 December 2026)

All 29 target companies were checked. Four are monitored automatically:

- **Groww** (Greenhouse `groww`) and **Upstox** (SmartRecruiters `upstox`).
- **Kotak Mahindra Bank**, through the public API of its Oracle Recruiting Cloud career site. The site lists
  thousands of roles, so each scan reads the newest 400 postings plus searches for a few of your target titles.
  Each scan downloads up to 100 full ads, so after a fresh start it takes a few scans to read every new role. The
  scan log says how many are still waiting. Kotak publishes some roles with no ad text at all; their job pages say
  "No description provided by the source".
- **Paytm Money**, whose roles are posted on Paytm's group board (Lever `paytm`). That board is monitored as the
  company "Paytm", so those roles show Paytm as the employer.

The other 25 cannot be read automatically:

| Reason | Companies |
|---|---|
| The openings sit on a system with no public job feed that loads its listings with JavaScript (RippleHire, PeopleStrong, PyjamaHR) | HDFC Bank, Axis Bank, Tata Capital, Aditya Birla Capital, KFin Technologies, Smallcase, PhonePe |
| robots.txt forbids automated access | ICICI Bank, Angel One, HDFC Securities, IndusInd Bank (Workline), Dhan (Keka) |
| The careers page publishes no machine-readable job data | Motilal Oswal, Zerodha, 5paisa, ICICI Securities, JM Financial, CAMS |
| The site refuses automated requests (HTTP 403) | Bajaj Finance, Nuvama |
| The site did not answer, or could not be reached | Yes Bank, Policybazaar, NSDL |
| No careers page at the usual addresses | 360 ONE, CDSL |

For these, open the careers link on the company's page in the app and import openings by link. Employers change
job systems, so it is worth re-checking now and then. Greenhouse `yes` was rejected on purpose: it belongs to a US
company, not Yes Bank.

## International remote jobs

These are remote roles at employers outside India that accept applicants living in India. They come from:

- the three remote-job boards: Himalayas, We Work Remotely and Jobicy;
- 13 international product companies monitored under Companies: Canonical, Supabase, GitLab, Twilio, Elastic,
  Freshworks, Stripe, Payoneer, Wise, Nium, Coinbase, OKX and Crypto.com. Their roles based in India are kept too.

**Which roles are kept.**

- **The rule:** a role is kept only if it is based in India, or remote and open to India. Open to India means the
  listing says worldwide or anywhere, names a region that includes India (APAC, Asia, South Asia), or lists India
  among its countries.
- **Dropped:** roles limited to other countries or regions, such as "USA only", "Remote – UK", EMEA and LATAM. This
  includes roles where only the title says so, such as "Customer Success Manager (Florida)".
- **We Work Remotely's own location line:** the board files some roles under *Anywhere in the World* although the ad
  starts with a line such as "Headquarters: Remote – USA". The app reads that line and drops those roles. A line
  that just says "Remote" keeps the board's region.
- **Other languages:** a title that asks for a language not in your profile, such as "German-speaking",
  "Customer Support – Arabic" or "Bilingual (Spanish)", counts as outside your target roles. Its score stays at 30 or
  below. Hindi and other Indian languages are not affected.

**Where they appear.** Discover Jobs shows them as *Remote (Worldwide)*, *Remote (APAC)* and so on. Use the
**International remote** quick filter or the **Region** filter to show or hide them.

**Switching them off.** Untick **Include international remote jobs open to applicants in India** in Settings →
Preferences. Scans then skip the three remote boards and drop remote roles abroad from the international
companies. Their roles in India still come in. Roles already found are not removed; the Region filter hides them.

**Pay in other currencies.**

- **Conversion:** pay advertised in another currency is converted to ₹ LPA at the European Central Bank reference
  rate (from the Frankfurter API, refreshed at most every 12 hours). The original figure and the rate are kept
  alongside, for example "USD 30,000–40,000/yr (≈₹92.50/USD, ECB 2026-12-01)".
- **Not converted:** hourly pay, a currency the ECB does not quote, or a failed rate lookup. The original text is
  shown and no ₹ figure is made up.
- **Not in benchmarks:** Salary Intelligence leaves international roles out, because its figures describe the
  Indian market.
- **No in-hand estimate:** none is shown for international roles, because Indian payroll and tax rules may not
  apply to pay from abroad.

**Before applying,** check how the role would employ and pay you. Remote roles abroad are often contracts, and the tax
treatment differs from a salaried job in India.

**Source terms.** Apply buttons use Himalayas' application link unchanged, and Jobicy listings link to Jobicy, as
their terms ask. Himalayas works without a key; `HIMALAYAS_API_KEY` only raises its rate limits.

## Scheduled scans

The default scan times are 08:00, 13:00 and 19:00 India time, editable in **Settings → Schedule**. **Scan Jobs Now**
works at any time. Every scan does the same thing:

1. **Fetch:** read every enabled, configured source.
2. **Normalise and de-duplicate:** by URL, by board id, and by company + title + city across sources.
3. **Score:** by rules, then by AI for the most promising jobs.
4. **Notify:** send alerts and due reminders. At most 10 job alerts go out per scan, best match first. If more jobs
   qualify, which typically happens on the first scans of a new source, one summary notification gives the number,
   names the best five and links to Discover Jobs sorted by score.

A scan records what it did in the Sources & Scans log:

- sources scanned, skipped and failed;
- jobs found, new and duplicate;
- jobs analysed.

**Boards that list roles without their ads.** SmartRecruiters boards and Oracle career sites need one extra request
per role for the full ad.

- **Which ads:** a scan downloads the full ad of every new role it is going to store, at one request per second.
- **Limits:** up to 40 ads per company per scan for SmartRecruiters and 100 for Oracle. Downloads also stop early if
  a slow site gets close to the company's time limit (90 seconds, or 240 for Oracle).
- **The rest wait:** remaining new roles are read on the next scans. A role is stored only once its ad has been read,
  so a waiting role can never be closed by mistake.
- **In the log:** it says how many are waiting, for example "236 more new role(s) will be read on the next scan".

How scans are triggered depends on where the app runs:

| Where it runs | Trigger |
|---|---|
| Your computer or any always-on server (`npm run start`) | The built-in scheduler checks every minute. If the app was stopped or asleep at a scan time, the missed scan runs once if the app is back within **2 hours**; after that it is skipped. A manual scan after a scan time counts as that scan. |
| Vercel | The three cron jobs in `vercel.json` call `/api/cron/scan` at 02:30, 07:30 and 13:30 UTC (08:00, 13:00, 19:00 IST). See below. |
| Elsewhere without a long-running process | Set `ENABLE_INTERNAL_SCHEDULER=false` and have any cron service call the endpoint below at each scan time. |

```bash
curl -H "Authorization: Bearer $CRON_SECRET" https://YOUR-APP/api/cron/scan
```

The endpoint refuses calls without the right `CRON_SECRET` (16+ characters). It does nothing if scheduled scans are
switched off in Settings. Follow-up and interview reminders are sent during every scan; `/api/cron/reminders` (same
header) sends them on their own.

**Vercel cron details** (from Vercel's documentation, checked December 2026):

- **Hobby plan:** each cron job runs once a day and may fire at any point within its hour (±59 minutes). Three daily
  jobs are allowed.
- **Pro plan:** cron jobs run on the minute.
- **Changing times:** cron times live in `vercel.json` in UTC, not in Settings. If you change scan times in Settings,
  edit `vercel.json` to match and redeploy.
- **Legacy status:** Vercel now calls Cron Jobs a legacy feature that will move to "Schedules". The `vercel.json`
  crons keep working until then.

## Deploy to Vercel with Supabase

The embedded database cannot persist on Vercel, so production needs `DATABASE_URL`. Without it, the app stops with
an error naming the missing variable.

1. **Create the database.** Create a Supabase project. Under **Connect**, copy the **Transaction pooler** connection
   string (port 6543); this is your `DATABASE_URL`. The app already disables prepared statements, which this pooler
   requires.
2. **Create the tables once**, from your computer (PowerShell shown):
   ```powershell
   $env:DATABASE_URL = "postgresql://…:6543/postgres"
   npm run db:migrate
   ```
   Then set `AUTO_MIGRATE=false` on Vercel so cold starts never race to migrate. Run `npm run db:migrate` again
   after any upgrade that adds files to `drizzle/`.
3. **Deploy the code.** Either push the project to a private Git repository and import it in Vercel, or run
   `npx vercel` and then `npx vercel --prod` from this folder.
4. **Set the environment variables** in Vercel → Project → Settings → Environment Variables:
   - `APP_PASSWORD`;
   - `SESSION_SECRET` (32+ random characters);
   - `CRON_SECRET` (16+ random characters);
   - `APP_URL` (your Vercel URL);
   - `DATABASE_URL`;
   - `AUTO_MIGRATE=false`;
   - plus whichever source, AI and notification keys you use.

   Generate secrets with:
   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
   ```
   Redeploy after changing variables.
5. **Check it.** Sign in and open **Sources & Scans**. After the first cron run, the Automation card shows
   "Last cron-triggered scan". Until a cron scan has run, it does not claim scans are working.

**Vercel limits that affect this app:**

- **Function time:** at most 300 s on Hobby (the app sets `maxDuration = 300`) and up to 800 s on Pro. A scan that
  queries several APIs and runs AI on many jobs can approach 300 s. If scans are cut off, lower **AI: max jobs per
  scan** (Settings → Scoring) and the queries per scan on each source. Progress is saved after each source, so a
  cut-off scan keeps what it already stored.
- **Uploads:** request bodies are capped at 4.5 MB. Resumes are well under that. A backup *restore* larger than
  4.5 MB fails there. Restore it from your computer instead: run the app locally with `DATABASE_URL` set to the
  production database, then use Settings → Data.
- **Downloads:** exports are streamed, so large backups download fine.

## Environment variables

`.env.example` lists every variable with comments. All of them are read on the server only and are never sent to
the browser.

| Group | Variables | Needed for |
|---|---|---|
| Login | `APP_PASSWORD`, `SESSION_SECRET` | Required |
| Links | `APP_URL` | Links inside email, Telegram and WhatsApp alerts |
| Database | `DATABASE_URL` (production), `PGLITE_DIR` (local), `DATABASE_POOL_MAX`, `AUTO_MIGRATE` | Storage |
| AI | `ANTHROPIC_API_KEY`, optional `ANTHROPIC_MODEL` (default `claude-opus-5-5`), `AI_CONCURRENCY` | AI matching, resume review, document generation |
| Sources | `ADZUNA_APP_ID`, `ADZUNA_APP_KEY`, `JOOBLE_API_KEY`, `SERPAPI_API_KEY`; optional `JOOBLE_API_HOST`, `LEVER_API_BASE`, `SOURCE_TIMEOUT_MS`, `CRAWLER_USER_AGENT`, `CAREERPAGE_MAX_LINKS` | Key-based sources |
| Company boards (optional) | `SMARTRECRUITERS_MAX_PAGES` (default 10 pages of 100), `SMARTRECRUITERS_MAX_DETAILS` (40 full ads per scan); for Oracle career sites `ORACLE_MAX_RECENT` (400), `ORACLE_KEYWORDS_PER_SCAN` (4), `ORACLE_MAX_DETAILS` (100 full ads per scan) | How much of a large board each scan reads |
| International remote (optional) | `HIMALAYAS_API_KEY`, `FX_API_BASE` | Higher Himalayas rate limits; a different exchange-rate service (default Frankfurter, ECB rates) |
| Scheduling | `CRON_SECRET`, `ENABLE_INTERNAL_SCHEDULER` | Cron endpoints; turning off the built-in scheduler |
| Email | `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `NOTIFY_EMAIL_TO` | Email alerts. Gmail works with an app password. |
| Telegram | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | Telegram alerts |
| WhatsApp | `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_WHATSAPP_FROM`, `WHATSAPP_TO` | WhatsApp alerts through Twilio |

**Settings → Integrations** shows which of these are set, never their values.

## How matching and salary data work

**Scoring.**

- **Rules:** every job gets a rule-based score from 0 to 100. The default weights are experience 25, skills 25,
  industry 15, responsibilities 15, salary 10 and location 10; change them in Settings → Scoring.
- **AI:** with `ANTHROPIC_API_KEY` set, the most promising jobs are re-scored by Claude (rule score ≥ 40, at most 40
  per scan; both adjustable). Claude also returns the missing skills, any experience gap, a salary assessment, an
  apply / consider / skip recommendation, the resume track to use, and an interview probability.
- **Interview probability:** this is labelled as an AI estimate everywhere. It is a rough guide for prioritising, not
  a prediction.
- **AI problems:** if AI fails or declines a job, that job keeps its rule score and the scan continues. A rejected
  key or an outage stops AI for the rest of that scan.
- **The title sets a ceiling:** a long ad can mention many of your skills even for an unrelated job, so the title
  decides how high the score can go.
  - **Up to 30:** a title outside your target roles: software and engineering, security, product management, audit,
    or a language you don't list.
  - **Up to 45 (Low):** a title that only loosely matches, sharing one incidental word such as "marketing" or
    "management".
  - **Up to 69 (Moderate):** a title that partly matches.
  - **Good or Excellent:** only titles that closely match your target roles.

  The same ceilings apply to AI scores and when you change the weights.
- **Labels:** 85–100 Excellent · 70–84 Good · 50–69 Moderate · below 50 Low.
- **Experience gaps:** jobs that need much more experience are flagged, never silently recommended.
- **Roles below your level:** a job is marked *overqualified*, scores lower on experience and is recommended as
  "consider" rather than "apply" in two cases.
  - Its stated maximum is more than a year below your experience.
  - It has a junior title (executive, associate, analyst, officer, specialist; intern, trainee) and no stated
    maximum. The title then implies the level's usual range, up to 4 years, or 2 for entry level, unless the ad itself
    asks for more.

**Salary.**

- **Three kinds:** each job's salary is *advertised*, *estimated* (a job board's own prediction, for example
  Adzuna's, and always labelled "est.") or *undisclosed*. Nothing is ever guessed.
- **What uses advertised pay only:** high-salary alerts, Category F and the "meets your minimum" counts.
- **In-hand calculator:** uses `TAX_ASSUMPTIONS` in `src/lib/parse/salary.ts`. These are the new-regime slabs for
  **FY 2025-26** and need checking against the current year's rules before you rely on the figures.

**Documents.** Generated resumes and cover letters may only use facts from your profile and resume text. Review
every document before sending it.

## Security and privacy

- **Login:**
  - single user, protected by `APP_PASSWORD`;
  - sessions are signed (HS256) cookies, `httpOnly`, `sameSite=lax`, `secure` in production, valid for 30 days;
  - every page, server action and API route checks the session;
  - cron endpoints accept only `CRON_SECRET`.
- **Keys:** API keys and secrets live only in server environment variables; none appears in browser code.
- **Your data stays in your database.** Resume files are stored in the database.
- **Backups:** a backup file contains everything, including resumes, so store it like any personal document.
  `.gitignore` excludes `.env*` (except `.env.example`), local database folders and backup files.
- **CSV exports:** job text comes from outside sources, so cells that start with `=`, `+`, `-` or `@` are escaped
  and open in Excel as text, never as formulas.

## Development

```bash
npm run dev          # development server
npm test             # vitest: 118 tests in 11 files
npm run typecheck    # tsc --noEmit
npm run lint         # eslint
npm run db:generate  # create a migration after editing src/db/schema.ts
npm run db:migrate   # apply migrations (DATABASE_URL, or PGlite at PGLITE_DIR with the app stopped)
npm run probe:ats    # report which target companies publish a public ATS board (read-only)
```

**Stack:**

- Next.js 16 (App Router; `proxy.ts` handles auth redirects);
- React 19, Tailwind, shadcn/ui on Base UI;
- Drizzle ORM on Postgres or PGlite;
- the Anthropic SDK;
- node-cron for the built-in scheduler, started from `instrumentation.ts`.

**What the tests cover.** Every test file uses its own throwaway database. All network services are stubbed, so the
tests never contact a real API.

- **Parsing:** salary, experience, location and dates.
- **Rule scoring,** including calibration: an investment platform's own boilerplate must not make its procurement
  or audit roles look like matches; the title ceilings keep technical, security, product, audit and
  other-language roles at 30 or below; junior roles are flagged as below your experience.
- **The database pipeline:** ingest, de-duplication, closing jobs that disappear, backup/restore round-trips, and
  company records created only for employers of jobs that are kept.
- **The full scan:** a stubbed company board, source statuses, the failure path and its notification, and the full ad
  read for every role stored from a board that lists roles without one.
- **The scheduler:** catch-up and de-duplication.
- **Every connector's request and response mapping:** Adzuna, Jooble, SerpApi, RSS/Atom, Himalayas, We Work
  Remotely (including its location line), Jobicy, Lever (including ads served only as HTML), Oracle career sites and
  SmartRecruiters paging.
- **Full-ad downloads:** per-scan limits, the time limit, roles left for the next scan, and the source test that
  reads only the list.
- **International remote jobs:**
  - reading regions such as worldwide, APAC and country lists;
  - keeping only roles open to India, including for the international companies;
  - currency conversion;
  - a full scan with the switch on and off.
- **The built-in company list:** a new install, and a one-time upgrade of an older one that fills only empty
  fields and never brings back a company you deleted.
- **Notification delivery and reminders,** and the limit of 10 job alerts per scan plus one summary.
- **The AI path through the real SDK:** structured output, refusal, rejected key, streaming.
- **Server actions as the UI forms call them,** and the CSV/backup exports.

## Status: done, pending, not yet verified

**Done and tested:**

- **Screens:**
  - all 12 screens: Overview, Discover Jobs, Recommended, Saved, Application Tracker, Resume Studio,
    Company Intelligence, Salary Intelligence, Notifications, Analytics, Sources & Scans and Settings;
  - each renders against a fresh database, and unknown ids return 404.
- **Discovery and scanning:**
  - **connectors:** company boards (Greenhouse, Lever, Ashby, SmartRecruiters, Oracle Recruiting Cloud), schema.org
    careers pages, RSS/Atom, Adzuna, Jooble, SerpApi, and the remote-job boards Himalayas, We Work Remotely and
    Jobicy;
  - **international remote jobs:** roles kept only when open to applicants in India, foreign pay converted at ECB
    rates, a Region filter, and a switch in Settings;
  - **manual import:** by link, by paste, manual add and CSV;
  - **scan runs:** de-duplication, closing jobs that disappear from a board, a per-scan log, and per-source
    status, including honest "not configured" states;
  - **live check:** the company-board scan was run against the real Groww and Upstox boards. Of 10 live
    postings it stored the 2 relevant ones (Relationship Manager, Portfolio Specialist – Wealth); procurement,
    audit, underwriting and content roles were filtered out.
  - **live check of all monitored sources (2 December 2026):** full scans read all 17 monitored company boards and
    the three remote boards. The first scan exposed the problems below, which are now fixed. The jobs those scans
    had stored were removed and read again.
    - **Wise:** its board timed out while downloading ads for roles that would have been dropped anyway.
    - **Missing ads:** roles beyond the download limit, or with titles outside your field, were stored without
      their ads. Lever ads published only as HTML were read as empty.
    - **We Work Remotely:** roles filed under "Anywhere in the World" were kept even when the ad itself limited them
      to the US.
    - **Scores:** unrelated technical and product roles at fintech employers scored as high as Good, and
      entry-level roles such as "Customer Support Associate" scored up to 95. All stored jobs were re-scored after
      the fix.
    - **Alerts:** one scan raised over 400.
    - **Companies:** records were created for employers whose jobs were then filtered out.

    The scans after the fixes:

    - **Boards:** every board was read. The only failure was one Nium request to Lever's API that timed out; the
      next scan tries again.
    - **Wise:** read in 6–12 seconds.
    - **We Work Remotely:** 1,115 listings not open to India were skipped.
    - **Alerts:** each scan sent at most 10 plus one summary.
    - **Kotak:** still working through its backlog of new roles, 100 per scan.
- **Matching and salary:**
  - **scoring:** rule scoring with editable weights, AI matching through Claude with a rule fallback, and
    categories A–F;
  - **salary:** advertised, estimated and undisclosed kept separate; salary bands; the in-hand calculator.
- **Applications and documents:**
  - **tracker:** a 12-stage Kanban with drag and drop, a list view and an interview calendar;
  - **reminders:** follow-ups and interviews;
  - **resume studio:** PDF/DOCX upload with text extraction, 5 resume tracks, AI review, tailored resume and
    cover-letter generation, and DOCX/MD/TXT download.
- **Notifications:** dashboard, email, Telegram and WhatsApp, each recording sent or failed per channel; at most 10
  job alerts per scan, plus one summary of the rest.
- **Data and operations:**
  - **data:** CSV exports, a full backup, and a restore that validates the file before replacing anything;
  - **scheduling:** the built-in scheduler with catch-up, the cron endpoints and `vercel.json`;
  - **security:** single-user login on every route.

**Needs your keys or accounts, so not yet verified against the live services:**

- **Job APIs:** Adzuna, Jooble and SerpApi.
- **AI:** Claude analysis and generation.
- **Notifications:** SMTP email, Telegram and Twilio WhatsApp.

All of these are implemented against the providers' documented APIs and tested with stubbed responses. Expect the
first live run to surface provider-side details: check the scan log and the channel test buttons.

**Not done or pending:**

- **Deployment:** a deployment to Vercel/Supabase has not been performed; follow the steps above.
- **Tax rules:** `TAX_ASSUMPTIONS` (FY 2025-26) need updating to the current financial year's rules.
- **Careers sources:** 25 of the 29 target companies cannot be read automatically (see
  [Which target companies can be monitored](#which-target-companies-can-be-monitored-checked-2-december-2026)). Their
  openings have to be imported by link. Re-check them now and then, since employers change job systems.

**Deliberate differences from the original brief:**

- **Login:** a single password with signed sessions instead of Supabase Auth, because this is a one-person app.
  Supabase still works as the database.
- **Local database:** an embedded database for local use, so nothing needs installing.
- **Extra screen:** "Sources & Scans" was added as its own screen.

## Troubleshooting

| Symptom | Fix |
|---|---|
| "Nothing was scanned" after Scan Jobs Now | No source is configured. Add an API key, monitor a company with a careers source, or add an RSS feed. |
| A source shows *not configured* | Its environment variables are missing; the card names them. Restart the app after editing `.env.local`. |
| Scheduled scans didn't run on your computer | The app must be running at scan time; missed scans run only if it's back within 2 hours. |
| The scan log says "N more new role(s) will be read on the next scan" | Normal for Kotak (Oracle) and the SmartRecruiters boards (Wise, Freshworks, Upstox): each scan downloads a limited number of full ads, and the number falls scan by scan. To read more per scan, raise `ORACLE_MAX_DETAILS` or `SMARTRECRUITERS_MAX_DETAILS`. |
| A company board fails with "Timed out fetching …" | The site was slow or unreachable. A failed read never closes stored jobs, and the next scan tries again. If it keeps failing, use **Test source** on the company's page. |
| A notification says "N more matching jobs found" | More jobs qualified for alerts in one scan than the 10 sent one by one. Open it to see them all in Discover Jobs, sorted by score. |
| A job page says "No description provided by the source" | The employer published the role without ad text; Kotak does this for some roles. Open the original posting. |
| Vercel cron didn't run | Check `CRON_SECRET` is set, that scheduled scans are on in Settings, and Vercel → Project → Cron Jobs. On Hobby a run can come up to 59 minutes late. |
| "DATABASE_URL is not set" on Vercel | Add `DATABASE_URL` (the Supabase pooler string) and redeploy. |
| Database errors after moving the data folder into OneDrive | Move `PGLITE_DIR` outside synced folders and restore from a backup. |
| Port 3000 in use | `npm run start -- -p 3100` |
