# Data sources, restrictions and compliance design

For internal review by Niveshaay compliance. This document is not legal advice. The items marked **Decision needed** require sign-off from compliance or counsel.

## Source-by-source status

| Source | Status | How it is used | Restriction / reason |
|---|---|---|---|
| AMFI Locate Distributor | **Assisted import only** | A person downloads the export the website itself offers and uploads it. The system matches, timestamps and records evidence. | The site serves results through undocumented internal endpoints with no published API or licence for automated access. Calling those endpoints or automating the site was deliberately **not** built: it would circumvent the site's intended access path, and the user request's own rules exclude it. Bulk ARN verification without a person in the loop therefore needs a licensed data feed (connector included, credentials required). |
| AMFI suspended/terminated ARN list | Assisted import | Upload with mode "Suspended / terminated list". Statuses become Suspended / Terminated, with history. | Same as above. |
| Licensed ARN feed | Connector ready, **not configured** | `ARN_FEED_URL` / `ARN_FEED_TOKEN` | Needs a commercial agreement with a data vendor. |
| Google Places API (New) | Implemented, **needs key** | Text search by keyword × metro | Google Maps Platform terms: place IDs may be stored. Other content is cached with an expiry and purged unless corroborated. **Decision needed:** confirm the cache window and whether storing Places-derived phone numbers in a CRM-style database is permitted under your agreement. If not, set `PLACES_CACHE_DAYS=1` so Places data is used only to locate websites. |
| Brave Search API / Google CSE | Implemented, **needs key** | Finds candidate firm websites | API access only, no SERP scraping. Google CSE is closed to new customers. |
| Company websites | Implemented, no key needed | Contact, about and services pages | robots.txt and crawl-delay are obeyed. Honest User-Agent with contact address, ≥5 s per host, ≤6 pages, no logins or forms, no CAPTCHA solving, no IP rotation. Only published details are extracted; emails are never guessed or pattern-generated. |
| Directories (JustDial, IndiaMART, Sulekha, etc.) | **Not crawled** | Search hits are counted in job events only | Their terms generally prohibit automated extraction. |
| LinkedIn | **No automation** | Team members record publicly visible business information they reviewed themselves, with the page URL, via CSV import (source "LinkedIn (manual research)") | The LinkedIn User Agreement prohibits scraping. Sales Navigator exports are licensed to the individual user. **Decision needed:** whether manual LinkedIn research may be stored at all. |
| Zoho CRM | Optional push | Manager-triggered, per approved prospect | — |

### About "human-like" browser automation

A request was made to use Playwright or Selenium made to "seem like a human" so the company IP is not blocked. This was **not implemented**. Making automation look human in order to avoid a site's blocking or rate limits defeats the controls those sites use. That is the same category of activity as bypassing CAPTCHAs and rate limits, which the project brief rules out. It would also put Niveshaay's IP reputation and its relationships with AMFI and Google at risk. The supported routes are:
- the assisted AMFI import
- licensed APIs
- a transparent, rate-limited crawler that respects robots.txt and is rarely blocked because it behaves well

## Verification model (what "verified" means)

The system keeps four separate dimensions and never merges them:

1. **Registration (ARN status)**: Verified Active, Verified Expired, Suspended / Terminated, Not Found, Not Applicable, Pending Verification. Only an AMFI import, a licensed feed, or a reviewer's recorded manual check (with evidence text and source URL) can set a "Verified" status. An ARN shown on a firm's website is stored only as a *claim*. A daily job marks registrations expired once their validity date passes.
2. **Business identity**: derived from independent corroboration (official registration, own domain, Maps listing, multiple sources, reviewer approval).
3. **Contact information**: Publicly Listed needs a source page. Format Validated means only that the format parses (plus an MX lookup for email). Deliverability Checked needs a provider result. Manually Confirmed needs a recorded human check. Automated checks never downgrade a manual confirmation.
4. **Outreach permission or legal basis**: a separate field (`outreach_basis`), set by people. It is never inferred.

An AMFI ARN confirms registration for mutual fund distribution only. It does **not** imply authorisation to distribute PMS or AIF products, and it does not imply eligibility for a referral arrangement with a SEBI-registered research analyst or investment adviser. Confirm those separately.

## Personal data handling (DPDP Act 2023 alignment)

- **Minimisation**: only business contact details published by the firm or by an official directory are collected. Residence phone numbers in AMFI exports are never imported. Contacts of individual (non-company) ARN holders are tagged `individual_professional` and sent to the Verification Queue before outreach.
- **Provenance**: every value has field-level evidence (source, URL, timestamp, excerpt). Exports include source columns and a Source Evidence sheet.
- **Suppression and opt-out**: a do-not-contact list keyed by email, phone, domain, ARN or prospect. Adding an entry flags matching prospects, blocks outreach statuses, and excludes them from exports, unless compliance explicitly includes them for audit.
- **Retention**: rejected records are deleted after 90 days and unengaged, never-contacted records after 730 days. Job logs are kept 180 days. All three are configurable.
- **Access control**: role-based (admin, compliance, manager, rm, viewer). RMs see edit controls only for their assigned prospects.
- **Audit**: logins (including failures), imports, edits, bulk edits, merges, verification decisions, exports and downloads, settings changes, suppression changes and CRM pushes are all logged.
- **Outreach**: the system sends no communications. Bulk outreach needs a recorded compliance approval (Settings → Compliance). With the default setting, a prospect must be approved in the Verification Queue before it can enter any outreach stage.

**Decision needed:** confirm the lawful basis for B2B outreach to individual distributors under the DPDP Act, and the wording of the privacy notice and opt-out path to use in first contact. Also confirm whether TRAI telemarketing rules (DND / commercial communication) apply to the planned call or WhatsApp outreach.

## What the 5,000 target means

The target counts **unique qualified prospects**, not verified records. The Overview page shows discovered totals against targets, with verification broken out separately. If the sources available under these constraints yield fewer than 5,000 valid prospects in a metro, the dashboard shows the shortfall. The scale-up plan should report it rather than relax the evidence rules.
