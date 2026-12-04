# Niveshaay CRM — the CRM section of the Niveshaay dashboard

This folder is the Niveshaay CRM (Prospect Portal), run as the **CRM** section of the dashboard:

* **Sign-in and access are the dashboard's.** The dashboard's API (`apps/api`) starts this backend
  on 127.0.0.1 (`apps/api/src/lib/crmEngine.ts`) and forwards `/crm-app/api/*` to it only after its
  own login and CRM-section check (`apps/api/src/routes/crm.ts`), with a shared secret
  (`CRM_SECRET`, passed in as `TRUSTED_PROXY_SECRET`) and who the user is (`backend/hub_bridge.py`).
  The CRM's own e-mail OTP login is switched off; a CRM token is never accepted.
* **The team** is everyone with the CRM section on the dashboard's Access requests page, plus the
  admin. The dashboard keeps `dash_data.data_users` in step with it. The admin is `admin` (sees
  every lead), everyone else `rm` (own leads plus shared ones). WhatsApp numbers are used only once
  the person has confirmed theirs on the dashboard.
* **Screens** are the Vite build in `frontend/dist` (`npm run build`), served by the dashboard's API
  at `/crm-app/` and shown in a frame on the dashboard's `/crm` page; light/dark follows the
  dashboard's switch, and the colours and fonts are the Niveshaay brand's.
* **Data** is in the CRM's own PostgreSQL database (`DATABASE_URL` in `backend/.env`; on the server
  `CRM_ENV_DATABASE_URL`), schema `dash_data`, created on first start. It starts empty: nothing is
  shared with the AIF dashboard's database.
* **Products are Niveshaay's equity baskets** (Green Energy, TechStack, Trends Trilogy, IPO Basket,
  Consumer Trends, Make in India, Mid & Small Cap), not AIF categories; a lead can be interested in
  several (`category_interest`, comma-separated; `BASKETS` in `backend/prospect_db.py`).
* **Final actions, all kept in the CRM with the lead's history:** *Confirm* (the lead subscribed;
  listed on **Confirmed**; nothing is sent to the prospect or to any other system), *Not interested*,
  and *Transfer to AIF* (listed on **Transferred to AIF**; the AIF team — `AIF_TEAM_EMAIL`, default
  investment.management@niveshaay.com — is e-mailed the lead and its recent history, with the RM
  copied and as the reply-to). Not Interested and transferred leads can be revived.

The description below predates these changes where it mentions AIF categories, Confirm sending the
lead to the AIF dashboard, or the AIF onboarding notifications.

Local setup: `python -m venv .venv` and `.venv\Scripts\pip install -r requirements.txt` in
`backend`, `npm ci && npm run build` in `frontend`; the dashboard's `npm run dev` then starts it.

What follows is the CRM's own description; its "Who can sign in", "Local development" and
"Deployment" parts apply only when it runs on its own, outside the dashboard.

---

# Niveshaay CRM (Prospect Portal)

The prospective-leads CRM, as a separately hosted app. It shares the AIF dashboard's PostgreSQL
database (schema `dash_data`): the same users (`data_users`) and the same lead tables
(`prospective_clients`, `prospective_client_journey`, `prospective_access`), so the AIF dashboard's
admin-only Prospects page shows the same data.

## Who can sign in

| Role on `data_users` | Login |
|---|---|
| `admin`, `rm` | always |
| `user` (AIF team member) | only when an admin enables *Prospect Portal* for them on the AIF dashboard's **User Access** page (`data_users.is_prospect`) |
| PE-only / unknown | no |

Login is an e-mail OTP (ZeptoMail, SMTP fallback). Inside the CRM, visibility is by lead ownership:
admins see every lead; everyone else sees the leads they added or uploaded plus the leads other
owners shared with them (view only, via **Share my leads**). Handled By is always the team member's
full name derived from their e-mail (`yugal.rathi` -> "Yugal Rathi", see `backend/handlers.py`).

## What a lead carries

* **Lead type**: Small HNI / Ultra HNI / Family Office / Affluent
* **Category interested**: Category II / Category III / Both (the AIF categories Niveshaay runs)
* **Lead temperature**: Hot / Warm / Cold
* **Professional background**: free text (business / salaried, company, role) for whoever picks the lead up
* City / State from the India list, phone, e-mail, notes, and the journey (follow-up history)

## Pages

**Leads** — search, filters (temperature, type, category, status, handler, state, city), add a lead
(sections: Contact, Profile, Background), Excel / CSV upload (Name and Phone required; the other
columns are optional and mapped by header name), sharing, reminder numbers, export (admin).
Every row has the **final action**: **Confirm** or **Not interested**.

* **Confirm** = the lead subscribed. It is filed as a *New* entry in the AIF dashboard's current
  tranche and sent to the dashboard's **Onboarding** tab, and the prospect receives a plain welcome
  letter by mail and WhatsApp (`backend/onboarding.py`, no entity-type question or document list; the
  team sends those later from the Onboarding tab). The lead is then closed here with a green marker.
* **Not interested** keeps the lead in the CRM, greyed out, with no reminders. Adding a follow-up
  with another status reopens it.

**Lead journey** (click anywhere on a row) — two ways to add a follow-up:

* **Log a call** — a call the RM made on their own: outcome (Interested / Call Back / Not Reachable /
  Not Interested, which closes the lead), notes, optionally the **temperature now**, the **expected
  investment date** and a date-only "call back on" (shows as the next follow-up; nothing is sent to
  the prospect).
* **Schedule a meeting** — a 30-minute slot with a **meeting mode**: phone call, online (link), or in
  person (city, state, venue). Booking WhatsApps the prospect that the meeting is scheduled
  (`messages.client_schedule_confirmation`; tick-box to skip), both sides are reminded 30 minutes
  before, and once the slot has ended the panel (and a WhatsApp message, see below) asks the RM
  **how it went**: outcome, temperature now, expected investment date, notes. Until that outcome is
  recorded the meeting shows *Awaiting outcome*; afterwards it is no longer the pending follow-up.

Journey entries carry an `entry_kind` (meeting / call / outcome / note / close / revive) and an
outcome is linked to its meeting (`outcome_for`). The lead's status is the newest entry that has one,
so a booking or a plain note leaves the status as it was. Older statuses (NPC, Switch Off, Busy,
Closed, Other) still display but are no longer offered.

**Physical Meetings** — every in-person meeting (upcoming / past / all) with city, state, venue,
date, slot, lead and handler; filters and Excel export.

**Exports** — Export buttons on Leads (admin), Not Interested (admin), Physical Meetings, Analytics
and inside a lead panel (that lead with its journey). The server builds the file (`backend/exports.py`,
openpyxl): bold frozen header with filters, fitted columns, real dates, wrapped notes, colour on
status / temperature / overdue dates, plus an *Export info* sheet (when, who, which filters).

**Analytics** — new leads per month with month-on-month and year-on-year growth, the best month,
conversion rate, average / median / fastest / slowest time from lead to Confirmed, breakdowns by
temperature, type, category, status, handler and source, and the meetings booked in the next week.

## WhatsApp

Everything goes through the Evolution API (`EVOLUTION_API_URL`, `EVOLUTION_API_KEY`,
`EVOLUTION_INSTANCE`, shared with the AIF dashboard). Wording lives in `backend/messages.py`.

* **30-minute reminders** (`backend/reminders.py`): a check runs at every :00 and :30 India time. For
  each follow-up starting in the next 30 minutes the RM gets a briefing (lead, phone, mode, venue,
  status, background, last note) on the mobile saved on `data_users` and on any numbers saved under
  *Reminder numbers*, and the prospect gets a short courteous reminder. Both texts depend on the
  mode. Sent reminders are logged in `prospect_reminder_log`, so restarts never send twice.
  `PROSPECT_REMINDERS_ENABLED`, `PROSPECT_REMINDER_LEAD_MIN`, `PROSPECT_CLIENT_NOTIFY_ENABLED`.
* **"Meeting over, how did it go?"** (same check): once a booked slot has ended, the RM gets a short
  checklist on WhatsApp (`messages.rm_meeting_over`). Their reply in any wording is read by
  `lead_intake.py` (outcome words, hot / warm / cold, a date such as *15 Jan*, *mid Feb*, *in 2
  weeks*; the rest becomes the note for next time) and recorded as the meeting's outcome on the
  journey, with a confirmation back (`messages.outcome_recorded`). Prompts are logged in
  `prospect_outcome_prompts` and marked answered when the outcome is recorded here or in the portal.
* **Investment nudges** (same check, after 9 AM): 7 days and 2 days before a lead's expected
  investment date the RM gets `messages.rm_investment_reminder`; logged in
  `prospect_investment_reminder_log`.
* **Morning plan** (`backend/daily_plan.py`, first check at or after 9 AM, never after 2 PM): every RM
  with follow-ups today or overdue gets a short message listing the day (time, lead, mode) plus a PDF
  (fpdf2): today's follow-ups as cards in time order with mode, venue or link, phone, type / category /
  temperature / status and the last note; overdue follow-ups; investment dates expected in the next 7
  days. Once per RM per day (`prospect_daily_plan_log`). `GET /api/reminders/daily-plan.pdf` downloads
  one's own plan (*More -> Today's plan (PDF)*), `POST /api/reminders/daily-plan/test` sends it to
  one's own number right away. `POST /api/reminders/run` (admins) runs every check on demand.
* **Leads from WhatsApp** (`backend/lead_intake.py`): an RM texts the CRM's WhatsApp number from their
  own phone, in plain words or in the fixed format shown under *More -> Add lead from WhatsApp*:

  ```
  LEAD
  Name: Rahul Shah
  Phone: 9876543210
  Category: 3
  Type: Small HNI
  Temp: Hot
  City: Surat
  Background: runs a textile business
  Notes: met at the Surat event, wants the Cat III deck
  ```

  Only Name and Phone are required. The sender's number must match a team member (`data_users.mob`
  or a saved reminder number); the lead is created under that RM with the notes on its journey, and a
  confirmation is sent back. Register the Evolution webhook as
  `https://<this app>/api/webhooks/evolution?token=<EVOLUTION_WEBHOOK_SECRET>` for `MESSAGES_UPSERT`;
  set `EVOLUTION_INTAKE_NUMBER` so RMs are shown whom to text.

## Local development

```bash
npm run setup                      # root + frontend deps, Python venv
cp backend/.env.example backend/.env   # fill in DB_*, PROSPECT_JWT_SECRET, ZEPTOMAIL_*, EVOLUTION_*
npm start                          # API on :5003, frontend on :5174
```

## Deployment

One container (nginx + uvicorn via supervisor), same layout as the AIF dashboard: build the
`Dockerfile` at the repo root and set the backend env (every key in `backend/.env.example`) on the
host. The app listens on port 8080. Tables and columns are created / added on startup.
