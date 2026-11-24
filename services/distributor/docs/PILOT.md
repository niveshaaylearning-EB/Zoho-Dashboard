# Phase 4 pilot: runbook and status

## Status

**Not yet run.** The build environment has no Google Places or search API key, no Anthropic key, and no AMFI export downloaded by a person. Running a pilot without those inputs would mean inventing data, which the brief forbids. No prospects exist in any project database. The only records ever created were labelled `TEST … (UI check)` rows in throwaway databases, used to check the UI, and those databases have been deleted.

What *has* been verified without live sources:
- The full pipeline, discovery → ingest → dedup → enrichment → verification → classification → scoring → report, runs end to end against a fake Places client in the automated tests. Pause and resume continue from checkpoints without refetching pages.
- The pilot script's report path runs on a scratch database (`scripts/run_pilot.py --skip-discovery`). With no discovery source configured, the script refuses to run.

## Inputs required

1. `GOOGLE_PLACES_API_KEY` and/or `BRAVE_SEARCH_API_KEY` (see API_CONFIGURATION.md).
2. Optional: `ANTHROPIC_API_KEY`. Without it the rules classifier is used, and the report says so.
3. Recommended: AMFI exports for at least two metros, downloaded by a person and imported via **Imports**. Without them, ARN statuses will stay at "Pending Verification".

## Steps

```bash
cd backend
# 1. Import AMFI exports in the UI first (Imports → AMFI distributor data), e.g. Pune and Ahmedabad.
# 2. Run the pilot (~100 prospects; about 24 Places requests ≈ USD 1, plus crawl time of about 30-60 s per site):
.venv/Scripts/python -m scripts.run_pilot --target 100
# 3. Open docs/pilot/pilot_report_<timestamp>.md and the export in backend/storage/exports.
```

The pilot discovers prospects in proportion to the metro targets (min 3 per metro), using 3 keywords and 1 results page per query. It then runs website enrichment, ARN verification, contact verification, classification, duplicate detection and scoring on exactly those prospects.

## Validation checklist (fill in after the run)

| Check | How | Result |
|---|---|---|
| Source accuracy | A reviewer opens the source URLs in the report's 25-row review sheet and ticks name, city, contact and category | |
| ARN verification | Compare 10 "Verified Active" records with amfiindia.com by hand | |
| Contact provenance | Every Publicly Listed contact has a source URL that shows the value | |
| Duplicate detection | Inspect pending duplicate pairs; count false positives and false negatives | |
| Export quality | Open the Excel export: 25 columns, Source Evidence sheet, timestamps | |
| API costs | Pilot report "API usage and cost" table vs. Google/Brave billing consoles | |

Go to Phase 5 (controlled batches per metro, using the Discovery Control target field and quotas) only after this checklist passes. If the yield per metro suggests the 5,000 target is not reachable within the source rules, record the shortfall in the scale-up plan instead of loosening the evidence requirements.
