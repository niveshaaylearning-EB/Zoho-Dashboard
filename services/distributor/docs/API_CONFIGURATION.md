# API and integration configuration

All secrets are environment variables: `backend/.env` for local runs, the root `.env` for Docker Compose. Start from `.env.example`.
Settings → Data sources and Discovery Control → Integrations show which integrations are configured. The application never fakes an unconfigured source: a job that needs one logs an error event and creates nothing.

## Google Places API (New): discovery

1. In Google Cloud Console, create or choose a project and enable billing.
2. Enable **Places API (New)**. Text Search uses `places.googleapis.com/v1/places:searchText`.
3. Create an API key. Restrict it to *Places API (New)* and to your server's egress IP.
4. Set `GOOGLE_PLACES_API_KEY`.
5. Budget controls:
   - `PLACES_DAILY_REQUEST_LIMIT` (default 500): a job pauses with a warning when it reaches the limit.
   - `PLACES_COST_PER_REQUEST_USD` (default 0.035): used only for cost estimates. The field mask includes website and phone, which bills at the Text Search Enterprise SKU. Confirm against current Google pricing and your free-tier credits.
6. Cache terms. Place IDs are stored indefinitely. Other Places-derived content (address, phone, business status) is stored with an expiry of `PLACES_CACHE_DAYS` (default 30). The daily `purge_expired_places` job deletes that content unless another source (usually the firm's website) corroborated it. **Have counsel confirm the cache window against your Google Maps Platform agreement.** Show Google attribution wherever Places content is displayed outside this tool.

Coverage estimate: each query returns up to 20 results per page and up to 3 pages. With 10 keywords × 8 metros × 3 pages, a full pass is about 240 requests, roughly USD 8 at the default rate.

## Search API: website discovery

Default provider `SEARCH_PROVIDER=brave`:
- Get a key at https://api.search.brave.com (choose a plan that permits storing results). Set `BRAVE_SEARCH_API_KEY`.

Alternative `SEARCH_PROVIDER=google_cse`:
- Google has closed the Custom Search JSON API to new customers. Use it only if your project already has access.
- Set `GOOGLE_CSE_API_KEY` and `GOOGLE_CSE_CX`. The engine should search the entire web, region India.

Search results are only leads to websites. A result becomes a prospect only after the crawler finds distributor evidence on the firm's own site: an ARN, or mutual fund, PMS or AIF offerings. Directory and aggregator domains (JustDial, IndiaMART, LinkedIn and others) are logged and never crawled.

## Claude (classification)

- Set `ANTHROPIC_API_KEY`. Defaults: `LLM_MODEL=claude-opus-5-5`, `LLM_EFFORT=low` (classification does not need deep reasoning), and `LLM_DAILY_BUDGET_USD=5`.
- `LLM_INPUT_COST_PER_MTOK` and `LLM_OUTPUT_COST_PER_MTOK` (4 / 20) are used for budget accounting. Update them if you change the model.
- Uses structured output (`messages.parse`) with a Pydantic schema. Product claims without a verbatim supporting quote are discarded. If a request is refused or fails, or the daily budget is spent, the job falls back to the rules classifier and marks the record `classification_method = rules`.
- At roughly 6k input tokens per prospect, 5,000 prospects need about 30M input tokens. Check the cost before a full run, or set a cheaper `LLM_MODEL` deliberately.

## LinkedIn people via Apify

Finds the relevant people at a firm (owners, sales and partnership heads, investment and product heads, wealth and relationship managers). Compliance design: [SOURCES_AND_COMPLIANCE.md](SOURCES_AND_COMPLIANCE.md#linkedin-people-via-apify).

- Set `APIFY_API_TOKEN` (Apify console → Settings → API & Integrations). The account is billed per run and per result.
- `APIFY_MONTHLY_BUDGET_USD` (default 5): no run starts once this month's Apify spend, as Apify reports it, plus the most the run can cost would pass this (or the Apify account's own monthly limit, if lower).
- `APIFY_PEOPLE_PER_FIRM` (default 8): the default number of people per firm. A search can ask for 1 to 25.
- Actors: `APIFY_COMPANY_SEARCH_ACTOR` (default `harvestapi~linkedin-company-search`) and `APIFY_EMPLOYEES_ACTOR` (default `harvestapi~linkedin-company-employees`, short profiles). Neither logs in to LinkedIn.
- `LINKEDIN_LLM_EFFORT` (default `medium`): Claude's effort for the page match and the people grading. Uses `ANTHROPIC_API_KEY` and `LLM_MODEL`, and counts against the shared AI budget. Without Claude, title rules are used.
- Cost: finding a firm's page costs at most about $0.012. People cost at most $0.02 plus $0.003 each (8 people: at most $0.044). Each run's hard cap is the larger of that and Apify's $0.05 minimum. Actual charges are read back from each run.

Where it runs: the prospect's **People** tab (one firm), and Discovery Control → **Find people on LinkedIn (batch)** for the best-scored firms in the chosen priorities, with a spend limit for the batch.

## AMFI ARN data

There is no credential to configure. Use **Imports → AMFI distributor data**:
1. Open https://www.amfiindia.com/locate-distributor in a browser.
2. Search a city or PIN code, then click the site's own download button.
3. Upload the file. Run **Preview** first to check the column mapping. If a column is not recognized, map it with JSON, e.g. `{"arn": "ARN Code"}`.
4. For AMFI's published list of suspended or terminated ARNs, upload it with mode **Suspended / terminated list**.

Optional licensed feed: if Niveshaay contracts an ARN data provider, set `ARN_FEED_URL` and `ARN_FEED_TOKEN`.
- Expected request: `GET {ARN_FEED_URL}?arn=ARN-12345` with `Authorization: Bearer <token>`.
- Expected JSON: `{arn, name, status, valid_from, valid_till, city, state}`.
- Adapt `services/arn_verification.py::feed_lookup` to the vendor's actual schema.

## Email deliverability (optional)

Set `EMAIL_VERIFIER_API_KEY`. The client is ZeroBounce-compatible (`api.zerobounce.net/v2/validate`), and `EMAIL_VERIFIER_DAILY_LIMIT` caps daily checks. A check runs only when "Email deliverability check" is ticked on a Verify Contacts job. Only a `valid` result sets **Deliverability Checked**. Catch-all and unknown results leave the evidence-based status unchanged.

## Zoho CRM (optional)

1. Create a Self Client at https://api-console.zoho.in.
2. Generate a refresh token with scope `ZohoCRM.modules.leads.CREATE,ZohoCRM.modules.leads.UPDATE`.
3. Set `ZOHO_CLIENT_ID`, `ZOHO_CLIENT_SECRET` and `ZOHO_REFRESH_TOKEN`. `ZOHO_API_DOMAIN` defaults to the India data centre.

A manager pushes one approved, non-suppressed prospect at a time ("Push to Zoho" on the prospect page). This uses Leads upsert keyed on Company and Email, and each push is audit-logged.

## Website crawler identity

Set `CRAWLER_USER_AGENT` to include a monitored contact address, so site owners can reach Niveshaay. `CRAWLER_MIN_DELAY_SECONDS` (default 5) and `CRAWLER_MAX_PAGES_PER_SITE` (default 6) should stay conservative.
