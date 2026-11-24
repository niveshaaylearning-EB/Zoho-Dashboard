import { and, desc, eq, inArray, isNotNull, ne, or, sql } from "drizzle-orm";
import { db, expoEvents, expoEventSources, expoEventUpdates, expoSeries, expoAiAnalyses } from "@crm/db";
import { canonicalizeUrl, datesOverlap, domainOf, isoDateOrNull, nameSimilarity, normalizeName, seriesKey, todayIst } from "./util.js";
import { PROMPT_VERSION, scoreEvent, writeReport, type ExtractedEvent, type ScoringResult } from "./ai.js";
import { priorityFor, type ExpoConfig } from "./settings.js";
import { notifyForEvent } from "./alerts.js";

/**
 * Verification (blueprint §7), duplicate detection and event identity (§8), upsert with change
 * history, and scoring (§9–10). Facts always keep their source; unknown stays null.
 */
type EventRow = typeof expoEvents.$inferSelect;

export interface RunCtx {
  runId: string | null;
  cfg: ExpoConfig;
  addCost: (inr: number) => void;
  log: (msg: string) => void;
  counts: { newEvents: number; updated: number; duplicates: number };
  scoringsLeft: number;
}

// ---------- Source classification ----------
const PLATFORMS = ["eventbrite", "10times", "allevents", "townscript", "konfhub", "meetup.com", "insider.in", "bookmyshow", "hubilo", "airmeet", "explara", "eventsinindia", "conferencealerts", "tradeindia", "exhibitionglobe", "eventseye", "tradefairdates", "expotobi", "biztradeshows", "conferenceindex", "allconferencealert"];
const NEWS = ["economictimes", "moneycontrol", "business-standard", "livemint", "financialexpress", "thehindubusinessline", "cafemutual", "tribuneindia", "ndtv", "indiatimes", "fortuneindia", "forbesindia", "yourstory", "inc42", "entrackr", "medianama", "newsonair", "outlookbusiness", "zeebiz", "cnbctv18", "businesstoday", "thehindu", "hindustantimes", "timesofindia"];

export function classifySource(url: string, ev: ExtractedEvent | null): { sourceType: string; credibility: number; official: boolean } {
  const domain = domainOf(url) ?? "";
  // Listing sites and news are never "official", whatever the page or the AI says about itself.
  const listing = PLATFORMS.some((p) => domain.includes(p));
  const news = NEWS.some((n) => domain.includes(n));
  const officialDomains = [ev?.official_event_url, ev?.registration_url].map(domainOf).filter(Boolean);
  const official = !listing && !news && (!!ev?.this_page_is_official_event_page || officialDomains.includes(domain));
  if (official) return { sourceType: "official", credibility: 90, official: true };
  if (ev?.registration_url && canonicalizeUrl(ev.registration_url) === canonicalizeUrl(url)) return { sourceType: "registration", credibility: 85, official: true };
  if (listing) return { sourceType: "platform", credibility: 70, official: false };
  if (news) return { sourceType: "news", credibility: 60, official: false };
  return { sourceType: "other", credibility: 45, official: false };
}

// ---------- Verification ----------
export function verificationStatus(ev: { eventStatus: string; startDate: string | null; city: string | null; venue: string | null; confidence: Record<string, number> }, sources: { credibility: number; officialFlag: boolean }[]): string {
  if (ev.eventStatus === "cancelled") return "CANCELLED";
  if (ev.eventStatus === "postponed") return "POSTPONED";
  const official = sources.some((s) => s.officialFlag);
  const credible = sources.filter((s) => s.credibility >= 60).length;
  const hasPlace = !!(ev.city || ev.venue);
  if (official && ev.startDate && hasPlace && (ev.confidence.overall ?? 0) >= 0.7) {
    return (ev.confidence.date ?? 0) >= 0.8 ? "DATE_CONFIRMED" : "VERIFIED";
  }
  if ((official || credible >= 2 || (credible >= 1 && (ev.confidence.overall ?? 0) >= 0.6)) && (ev.startDate || hasPlace)) return "PARTIALLY_VERIFIED";
  return "UNVERIFIED";
}

// ---------- Duplicate detection ----------
export type MatchResult = { kind: "match"; event: EventRow } | { kind: "possible"; event: EventRow } | { kind: "new"; seriesOf: EventRow | null };

export async function findMatch(ev: ExtractedEvent): Promise<MatchResult> {
  const officialCanon = canonicalizeUrl(ev.official_event_url);
  const regCanon = canonicalizeUrl(ev.registration_url);
  const start = isoDateOrNull(ev.start_date);
  const end = isoDateOrNull(ev.end_date);

  // 1–2. Same official or registration URL — but not an annual edition at the same URL.
  const urls = [officialCanon, regCanon].filter((u): u is string => !!u);
  if (urls.length) {
    const byUrl = await db.select().from(expoEvents).where(or(inArray(expoEvents.canonicalUrl, urls), inArray(expoEvents.registrationUrl, [ev.registration_url ?? "", ev.official_event_url ?? ""].filter(Boolean)))).limit(5);
    for (const e of byUrl) {
      if (!start || !e.startDate || datesOverlap(start, end, e.startDate, e.endDate, 45)) return { kind: "match", event: e };
    }
  }

  // 3–4. Name + dates + city, or organizer + name + date proximity, among same-series candidates.
  const key = seriesKey(ev.event_name);
  const firstWord = key.split(" ").find((w) => w.length > 3) ?? key.split(" ")[0] ?? "";
  const candidates = firstWord
    ? await db.select().from(expoEvents).where(sql`${expoEvents.normalizedName} like ${"%" + firstWord + "%"}`).orderBy(desc(expoEvents.startDate)).limit(50)
    : [];
  let possible: EventRow | null = null;
  let seriesOf: EventRow | null = null;
  for (const e of candidates) {
    const sim = nameSimilarity(ev.event_name, e.name);
    const sameCity = !ev.city || !e.city || normalizeName(ev.city) === normalizeName(e.city);
    const overlap = datesOverlap(start, end, e.startDate, e.endDate, 3);
    if (sim >= 0.8 && overlap && sameCity) return { kind: "match", event: e };
    const sameOrg = ev.organizer && e.organizer && nameSimilarity(ev.organizer, e.organizer) >= 0.7;
    if (sameOrg && sim >= 0.6 && datesOverlap(start, end, e.startDate, e.endDate, 10)) return { kind: "match", event: e };
    if (sim >= 0.7 && seriesKey(e.name) === key && start && e.startDate && !datesOverlap(start, end, e.startDate, e.endDate, 45)) {
      seriesOf ??= e; // a different edition of the same series
      continue;
    }
    // Ambiguous: similar name but a date is unknown on one side — keep separate, flag for review.
    if (sim >= 0.6 && (!start || !e.startDate) && sameCity) possible ??= e;
  }
  if (possible) return { kind: "possible", event: possible };
  return { kind: "new", seriesOf };
}

async function seriesIdFor(ev: ExtractedEvent, seriesOf: EventRow | null): Promise<string> {
  if (seriesOf?.seriesId) return seriesOf.seriesId;
  const key = seriesKey(ev.event_name);
  const [existing] = await db.select().from(expoSeries).where(eq(expoSeries.normalizedName, key)).limit(1);
  if (existing) return existing.id;
  const [created] = await db.insert(expoSeries).values({ name: ev.event_name.replace(/\b(19|20)\d{2}\b/g, "").trim() || ev.event_name, normalizedName: key, organizer: ev.organizer }).returning();
  if (seriesOf && !seriesOf.seriesId) await db.update(expoEvents).set({ seriesId: created.id }).where(eq(expoEvents.id, seriesOf.id));
  return created.id;
}

// ---------- Upsert with change history ----------
const TRACKED: { field: keyof EventRow; from: (e: ExtractedEvent) => unknown; changeType: string }[] = [
  { field: "startDate", from: (e) => isoDateOrNull(e.start_date), changeType: "date_change" },
  { field: "endDate", from: (e) => isoDateOrNull(e.end_date), changeType: "date_change" },
  { field: "city", from: (e) => e.city, changeType: "venue_change" },
  { field: "venue", from: (e) => e.venue, changeType: "venue_change" },
  { field: "organizer", from: (e) => e.organizer, changeType: "organizer" },
  { field: "registrationUrl", from: (e) => e.registration_url, changeType: "registration" },
  { field: "registrationDeadline", from: (e) => isoDateOrNull(e.registration_deadline), changeType: "registration" },
  { field: "exhibitorUrl", from: (e) => e.exhibitor_url, changeType: "commercial" },
  { field: "sponsorshipUrl", from: (e) => e.sponsorship_url, changeType: "commercial" },
  { field: "speakingUrl", from: (e) => e.speaking_opportunity_url, changeType: "commercial" },
  { field: "ticketPrice", from: (e) => e.ticket_price, changeType: "price" },
  { field: "exhibitionPrice", from: (e) => e.exhibition_price, changeType: "price" },
  { field: "sponsorshipPrice", from: (e) => e.sponsorship_price, changeType: "price" },
  { field: "eventStatus", from: (e) => (e.event_status === "unknown" ? null : e.event_status), changeType: "status" },
];

function factsFrom(ev: ExtractedEvent) {
  return {
    name: ev.event_name.trim(),
    normalizedName: normalizeName(ev.event_name),
    description: ev.event_description,
    categories: ev.event_category,
    startDate: isoDateOrNull(ev.start_date),
    endDate: isoDateOrNull(ev.end_date),
    dateTextOriginal: ev.date_text_original,
    city: ev.city,
    state: ev.state,
    venue: ev.venue,
    organizer: ev.organizer,
    officialUrl: ev.official_event_url,
    canonicalUrl: canonicalizeUrl(ev.official_event_url),
    registrationUrl: ev.registration_url,
    exhibitorUrl: ev.exhibitor_url,
    sponsorshipUrl: ev.sponsorship_url,
    speakingUrl: ev.speaking_opportunity_url,
    registrationDeadline: isoDateOrNull(ev.registration_deadline),
    audienceSegments: ev.audience_segments,
    expectedAttendance: ev.expected_attendance == null ? null : Math.round(ev.expected_attendance),
    ticketPrice: ev.ticket_price,
    exhibitionPrice: ev.exhibition_price,
    sponsorshipPrice: ev.sponsorship_price,
    currency: ev.currency,
    eventStatus: ev.event_status,
    confidence: {
      overall: clamp01(ev.confidence_overall),
      date: clamp01(ev.confidence_date),
      location: clamp01(ev.confidence_location),
      audience: clamp01(ev.confidence_audience),
    },
    fieldEvidence: groupEvidence(ev),
    missingFields: ev.missing_fields,
    conflicts: ev.conflicts,
  };
}
const clamp01 = (n: number) => Math.max(0, Math.min(1, Number.isFinite(n) ? n : 0));
function groupEvidence(ev: ExtractedEvent): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const e of ev.field_evidence) (out[e.field] ??= []).push(e.snippet.slice(0, 400));
  return out;
}

/** Saves one extracted event from one page. Returns the event id, or null when skipped. */
export async function upsertExtracted(ev: ExtractedEvent, pageUrl: string, ctx: RunCtx): Promise<string | null> {
  const facts = factsFrom(ev);
  if (!facts.name) return null;
  const today = todayIst();
  const lastDay = facts.endDate ?? facts.startDate;
  const source = classifySource(pageUrl, ev);
  const evidenceSnippet = ev.field_evidence.slice(0, 3).map((e) => `${e.field}: ${e.snippet}`).join(" | ").slice(0, 1000);
  const sourceRow = {
    url: pageUrl,
    canonicalUrl: canonicalizeUrl(pageUrl) ?? pageUrl,
    sourceType: source.sourceType,
    sourceName: domainOf(pageUrl),
    evidenceSnippet,
    officialFlag: source.official,
    credibility: source.credibility,
    runId: ctx.runId,
  };

  const match = await findMatch(ev);

  if (match.kind === "match") {
    const e = match.event;
    ctx.counts.duplicates++;
    const sources = await db.select().from(expoEventSources).where(eq(expoEventSources.eventId, e.id));
    const haveOfficial = sources.some((s) => s.officialFlag);
    const updates: Partial<EventRow> = {};
    const changes: (typeof expoEventUpdates.$inferInsert)[] = [];
    const conflicts = [...(e.conflicts ?? [])];
    for (const t of TRACKED) {
      const next = t.from(ev);
      const prev = e[t.field];
      if (next == null || next === "" || String(next) === String(prev ?? "")) continue;
      if (prev != null && prev !== "" && haveOfficial && !source.official) {
        // Don't let a weaker source overwrite an official fact — keep both, flag it.
        const msg = `${String(t.field)}: official source says "${prev}", ${source.sourceType} source says "${next}" (${pageUrl})`;
        if (!conflicts.includes(msg)) conflicts.push(msg);
        changes.push({ eventId: e.id, field: String(t.field), oldValue: String(prev), newValue: String(next), changeType: t.changeType, sourceUrl: pageUrl, needsReview: true });
        continue;
      }
      (updates as Record<string, unknown>)[t.field] = next;
      if (prev != null && prev !== "") {
        changes.push({ eventId: e.id, field: String(t.field), oldValue: String(prev), newValue: String(next), changeType: t.changeType, sourceUrl: pageUrl, needsReview: false });
      }
    }
    // Fill other blanks (never overwrite) from the new source.
    for (const k of ["description", "officialUrl", "canonicalUrl", "dateTextOriginal", "state", "expectedAttendance", "currency"] as const) {
      if (e[k] == null && facts[k] != null) (updates as Record<string, unknown>)[k] = facts[k];
    }
    const audience = [...new Set([...(e.audienceSegments ?? []), ...facts.audienceSegments])];
    const isNewSource = !sources.some((s) => s.canonicalUrl === sourceRow.canonicalUrl);
    if (isNewSource) {
      await db.insert(expoEventSources).values({ eventId: e.id, ...sourceRow });
      changes.push({ eventId: e.id, field: "source", oldValue: null, newValue: pageUrl, changeType: "new_source", sourceUrl: pageUrl, needsReview: false });
    }
    const allSources = isNewSource ? [...sources, { ...sourceRow, officialFlag: source.official }] : sources;
    const merged = { ...e, ...updates } as EventRow;
    const confidence = source.official || !haveOfficial ? { ...e.confidence, ...facts.confidence } : e.confidence;
    const verification = verificationStatus({ eventStatus: merged.eventStatus, startDate: merged.startDate, city: merged.city, venue: merged.venue, confidence }, allSources);
    await db
      .update(expoEvents)
      .set({
        ...updates,
        audienceSegments: audience,
        categories: [...new Set([...(e.categories ?? []), ...facts.categories])],
        conflicts,
        confidence,
        fieldEvidence: { ...facts.fieldEvidence, ...e.fieldEvidence },
        verificationStatus: verification,
        lastSeenAt: new Date(),
        ...(verification !== "UNVERIFIED" ? { lastVerifiedAt: new Date() } : {}),
        updatedAt: new Date(),
      })
      .where(eq(expoEvents.id, e.id));
    if (changes.length) await db.insert(expoEventUpdates).values(changes);
    const material = changes.some((c) => ["date_change", "venue_change", "status", "commercial"].includes(c.changeType) && !c.needsReview);
    if (Object.keys(updates).length || isNewSource) ctx.counts.updated++;
    if (material || !e.lastScoredAt) await scoreAndReport(e.id, ctx);
    await notifyForEvent(e.id, ctx.cfg, changes);
    return e.id;
  }

  // New event. Past or completed events aren't added (they can't be acted on).
  if ((lastDay && lastDay < today) || facts.eventStatus === "completed") {
    ctx.log(`skipped past event: ${facts.name} (${lastDay ?? "completed"})`);
    return null;
  }
  const seriesId = await seriesIdFor(ev, match.kind === "new" ? match.seriesOf : null);
  const verification = verificationStatus({ eventStatus: facts.eventStatus, startDate: facts.startDate, city: facts.city, venue: facts.venue, confidence: facts.confidence }, [{ credibility: source.credibility, officialFlag: source.official }]);
  const [created] = await db
    .insert(expoEvents)
    .values({
      ...facts,
      seriesId,
      verificationStatus: verification,
      lastVerifiedAt: verification !== "UNVERIFIED" ? new Date() : null,
      possibleDuplicateOf: match.kind === "possible" ? match.event.id : null,
    })
    .returning();
  await db.insert(expoEventSources).values({ eventId: created.id, ...sourceRow });
  ctx.counts.newEvents++;
  ctx.log(`new event: ${created.name}${match.kind === "possible" ? " (possible duplicate — flagged for review)" : ""}`);
  await scoreAndReport(created.id, ctx);
  await notifyForEvent(created.id, ctx.cfg, [], true);
  return created.id;
}

// ---------- Scoring ----------
function weighted(part: ScoringResult["equity"], weights: Record<string, number>) {
  const byKey = new Map(part.criteria.map((c) => [c.key, c]));
  let sum = 0;
  let wsum = 0;
  const breakdown: { key: string; weight: number; score: number; evidence: string; explicit: boolean }[] = [];
  for (const [key, w] of Object.entries(weights)) {
    const c = byKey.get(key);
    const score = Math.max(0, Math.min(100, c ? c.score : 50));
    sum += score * w;
    wsum += w;
    breakdown.push({ key, weight: w, score, evidence: c?.evidence ?? "No evidence returned", explicit: c?.explicit ?? false });
  }
  return { score: Math.round(wsum ? sum / wsum : 0), breakdown, rationale: part.rationale };
}

/** Scores an event (if the run still has scoring budget) and writes its brief when it ranks high. */
export async function scoreAndReport(eventId: string, ctx: RunCtx, force = false): Promise<void> {
  if (ctx.scoringsLeft <= 0 && !force) return;
  const [e] = await db.select().from(expoEvents).where(eq(expoEvents.id, eventId)).limit(1);
  if (!e || ["CANCELLED"].includes(e.verificationStatus)) return;
  const sources = await db.select().from(expoEventSources).where(eq(expoEventSources.eventId, eventId));
  ctx.scoringsLeft--;
  const facts = {
    name: e.name, description: e.description, categories: e.categories, start_date: e.startDate, end_date: e.endDate, city: e.city, venue: e.venue,
    organizer: e.organizer, audience_segments: e.audienceSegments, expected_attendance: e.expectedAttendance, ticket_price: e.ticketPrice,
    exhibition_price: e.exhibitionPrice, sponsorship_price: e.sponsorshipPrice, currency: e.currency, verification: e.verificationStatus,
    exhibitor_url: e.exhibitorUrl, sponsorship_url: e.sponsorshipUrl, speaking_url: e.speakingUrl, field_evidence: e.fieldEvidence,
  };
  const result = await scoreEvent(facts, sources.map((s) => ({ url: s.url, snippet: s.evidenceSnippet })), ctx.cfg, ctx.addCost);
  const equity = weighted(result.equity, ctx.cfg.weights.equity);
  const aif = weighted(result.aif, ctx.cfg.weights.aif);
  const distribution = weighted(result.distribution, ctx.cfg.weights.distribution);
  const confidence = clamp01(result.evidence_confidence);
  // Best relevant product score, reduced when evidence is thin or the event is unverified (§9).
  let overall = Math.max(equity.score, aif.score, distribution.score);
  if (confidence < 0.6) overall -= Math.round(ctx.cfg.lowConfidencePenalty * (1 - confidence / 0.6));
  if (e.verificationStatus === "UNVERIFIED") overall -= 10;
  overall = Math.max(0, Math.min(100, overall));
  const priority = priorityFor(overall, ctx.cfg);
  const scores = { equity, aif, distribution, overall, confidence, priority, audience: result.audience, audienceUnknowns: result.audience_unknowns };
  const recommendation = {
    products: result.products,
    participation: result.participation,
    verdict: confidence < 0.4 && overall >= ctx.cfg.bands.high ? "Consider" : result.verdict,
    nextAction: result.next_action,
    risks: result.risks,
    researchGaps: result.research_gaps,
    costConsiderations: result.cost_considerations,
    // High opportunity on weak evidence → research first, not a confirmed recommendation.
    needsResearch: confidence < 0.4,
  };
  await db
    .update(expoEvents)
    .set({
      scores,
      overallScore: overall,
      priority,
      recommendation,
      lastScoredAt: new Date(),
      pipelineStatus: e.pipelineStatus === "DISCOVERED" ? "ANALYZED" : e.pipelineStatus,
      updatedAt: new Date(),
    })
    .where(eq(expoEvents.id, eventId));
  await db.insert(expoAiAnalyses).values({ eventId, kind: "scoring", model: ctx.cfg.models.scoring, promptVersion: PROMPT_VERSION, output: result as unknown as Record<string, unknown> });
  if (overall >= ctx.cfg.bands.high) await generateReport(eventId, ctx.cfg, ctx.addCost);
}

/** Prompt D brief, including internal outcome history to ground the scenarios (§17, §20). */
export async function generateReport(eventId: string, cfg: ExpoConfig, addCost: (inr: number) => void) {
  const [e] = await db.select().from(expoEvents).where(eq(expoEvents.id, eventId)).limit(1);
  if (!e) return;
  const sources = await db.select({ url: expoEventSources.url, type: expoEventSources.sourceType, snippet: expoEventSources.evidenceSnippet }).from(expoEventSources).where(eq(expoEventSources.eventId, eventId));
  const history = await db
    .select({ name: expoEvents.name, categories: expoEvents.categories, outcome: expoEvents.outcome })
    .from(expoEvents)
    .where(and(isNotNull(expoEvents.outcome), ne(expoEvents.id, eventId)))
    .limit(20);
  const report = await writeReport({ ...e, sources, internal_outcomes_of_past_events: history, cost_assumptions: cfg.costAssumptions }, cfg, addCost);
  await db.update(expoEvents).set({ report: { ...report, generatedAt: new Date().toISOString() }, updatedAt: new Date() }).where(eq(expoEvents.id, eventId));
  await db.insert(expoAiAnalyses).values({ eventId, kind: "report", model: cfg.models.scoring, promptVersion: PROMPT_VERSION, output: report as unknown as Record<string, unknown> });
}
