import crypto from "node:crypto";
import { Router, type Request } from "express";
import { and, desc, eq, inArray, not } from "drizzle-orm";
import {
  db,
  communicationJobs,
  communicationRecipients,
  communicationTemplates,
  communicationEvents,
  zohoCampaigns,
  whatsappSendBatches,
  testRecipients,
} from "@crm/db";
import {
  createCommunicationJobSchema,
  updateCommunicationJobSchema,
  resolveRecipientsSchema,
  approveJobSchema,
  scheduleJobSchema,
  type ClientSelection,
  type ValidationResult,
  type JobStatus,
  type PortfolioCode,
} from "@crm/shared";
import { asyncHandler, HttpError } from "../lib/asyncHandler.js";
import { requireAuth, requirePermission } from "../middleware/auth.js";
import { resolveEligibleClients } from "../services/recipientService.js";
import { renderTemplate } from "../services/templateRenderer.js";
import { runDeterministicValidation, type RecipientContactCheck } from "../services/validationService.js";
import { runClaudeContentValidation } from "../ai/claudeValidator.js";
import { assertTransition, generateJobCode, logAudit } from "../services/jobService.js";
import { portfolioCodeToName } from "../lib/portfolioNames.js";
import { formatDateShort, formatDateLong, formatDateCompact, nowInTimezone } from "../lib/dateFormat.js";
import { buildContentUrl, verifyContentToken } from "../lib/signedUrl.js";
import { guardEmailAddressesFromObfuscation, escapeHtml } from "../lib/htmlSafety.js";
import { extractStockCardsFromPdfUrl } from "../services/stockCardExtractor.js";
import type { StockCard } from "@crm/shared";
import { createCampaign, scheduleCampaign, deleteCampaign } from "../integrations/zoho/campaignClient.js";
import { getCampaignRecipientsData, RECIPIENT_ACTIONS } from "../integrations/zoho/reportsClient.js";
import { getLeads } from "../integrations/zoho/leadsClient.js";
import { createListWithLeads } from "../integrations/zoho/listsClient.js";
import { whatsappAdapter } from "../integrations/whatsapp/whatsappAdapter.js";
import { enqueueWhatsAppBatch } from "../queue/whatsappQueue.js";
import { env } from "../config/env.js";
import { CANONICAL_ZOHO_LISTS, TEST_RECIPIENTS_ZOHO_LIST_KEY } from "../config/canonicalZohoLists.js";
import { loadContactBlocker } from "../services/suppressionService.js";
import { clearEmailOptOutsFromList, planBasketWhatsApp } from "../services/suppressionZoho.js";

// Read from env (see config/env.ts) rather than hardcoded in source — the actual value is
// never committed to git. Still deliberately not configurable via any in-app UI/API; gates only
// the REAL send-to-every-real-client action (schedule/send), never the test-recipients send.
const REAL_SEND_PASSWORD = env.REAL_SEND_CONFIRMATION_PASSWORD;

// Same rule as before: the exact password, any number of tries. Compared as equal-length digests
// in constant time, so the response time reveals nothing about the password.
function requireRealSendPassword(req: Request): void {
  const given = req.body?.password;
  const same =
    typeof given === "string" &&
    crypto.timingSafeEqual(
      crypto.createHash("sha256").update(given).digest(),
      crypto.createHash("sha256").update(REAL_SEND_PASSWORD).digest(),
    );
  if (!same) {
    throw new HttpError(403, "Incorrect password — sending to all real clients requires the password.");
  }
}

export const communicationsRouter = Router();

const FROZEN_STATUSES = ["APPROVED", "SCHEDULED", "SENDING", "SENT", "PARTIALLY_FAILED"];
// Only jobs still in these statuses can have their core fields (dates, channels, templates,
// client selection) changed — matches spec Section 8's "freeze after approval" rule.
const EDITABLE_STATUSES = ["DRAFT", "VALIDATING", "READY_FOR_APPROVAL"];
// These statuses are only ever reached via a real /send attempt (see JOB_STATUS_TRANSITIONS) —
// hard-blocked from deletion through the app, no exceptions. Anything here requires direct
// database intervention, never a code path in this app.
const NEVER_DELETABLE_STATUSES = ["SENDING", "SENT", "PARTIALLY_FAILED", "FAILED"];

type Job = typeof communicationJobs.$inferSelect;

async function getJobOr404(id: string): Promise<Job> {
  const [job] = await db.select().from(communicationJobs).where(eq(communicationJobs.id, id)).limit(1);
  if (!job) throw new HttpError(404, "Communication job not found");
  return job;
}

/**
 * Readable Zoho campaign name — e.g. "green_energy_rebalance_25082026" — instead of the raw
 * jobCode. Basket name + communication type + the job's send date (DDMMYYYY), all lowercased and
 * underscore-joined.
 */
function buildCampaignName(job: Job, suffix?: string): string {
  const slug = (s: string) =>
    s
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "");
  const parts = [slug(portfolioCodeToName(job.portfolioCode)), slug(job.communicationType), formatDateCompact(job.sendDate)];
  if (suffix) parts.push(slug(suffix));
  return parts.join("_");
}

/**
 * Same base name as buildCampaignName, but numbered (_2, _3, ...) if another job for the same
 * basket/type/date already has a real campaign in Zoho — the first one stays unnumbered.
 */
async function uniqueCampaignName(job: Job): Promise<string> {
  const base = buildCampaignName(job);
  const priorJobs = await db
    .select({ id: communicationJobs.id })
    .from(communicationJobs)
    .innerJoin(zohoCampaigns, and(eq(zohoCampaigns.jobId, communicationJobs.id), eq(zohoCampaigns.channel, "EMAIL")))
    .where(
      and(
        eq(communicationJobs.portfolioCode, job.portfolioCode),
        eq(communicationJobs.communicationType, job.communicationType),
        eq(communicationJobs.sendDate, job.sendDate),
        not(eq(communicationJobs.id, job.id)),
      ),
    );
  const count = priorJobs.length;
  return count === 0 ? base : `${base}_${count + 1}`;
}

function countBy<T>(items: T[], key: (item: T) => string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of items) {
    const k = key(item);
    counts[k] = (counts[k] ?? 0) + 1;
  }
  return counts;
}

async function fetchTemplates(job: Job) {
  const codes = [job.emailTemplateCode, job.whatsappTemplateCode].filter((c): c is string => Boolean(c));
  const rows = codes.length
    ? await db.select().from(communicationTemplates).where(inArray(communicationTemplates.templateCode, codes))
    : [];
  return {
    emailTemplate: rows.find((r) => r.templateCode === job.emailTemplateCode) ?? null,
    whatsappTemplate: rows.find((r) => r.templateCode === job.whatsappTemplateCode) ?? null,
  };
}

async function fetchRecipients(jobId: string) {
  return db.select().from(communicationRecipients).where(eq(communicationRecipients.jobId, jobId));
}

// Renders the "New Additions" cards typed into the structured form on the Content page into the
// exact HTML fragment the email templates expect at {{stock_cards_html}} — nobody has to author
// this markup by hand, which is also what kept re-breaking (an unbalanced tag in hand-written HTML
// took down every Day 2 Rebalance template's layout earlier). Every field is escaped since it's
// free text typed by whoever is running a live send, not content this codebase controls.
function renderStockCardsHtml(cards: StockCard[]): string {
  return cards
    .map(
      ({ badge, title, description }) => `
<tr>
 <td style="padding:16px 24px 0;" class="px">
   <table width="100%" role="presentation" cellspacing="0" cellpadding="0">
     <tbody><tr>
       <td style="padding:20px 22px; border:1px solid #E7E2D9; border-left:4px solid #6A5A9C; border-radius:10px;" class="stock-card" bgcolor="#FFFFFF">
         <span style="display:inline-block; font-family:'Poppins', Helvetica, Arial, sans-serif; font-size:10.5px; font-weight:700; letter-spacing:0.08em; text-transform:uppercase; padding:3px 10px; border-radius:100px; background-color:#EFEAF6; color:#6A5A9C;" class="stock-badge">${escapeHtml(badge)}</span>
         <p style="margin:12px 0 6px; font-family:'Poppins', Helvetica, Arial, sans-serif; font-size:16px; line-height:22px; color:#1A1A1A; font-weight:700;" class="stock-title">${escapeHtml(title)}</p>
         <p style="margin:0; font-family:'Poppins', 'Noto Sans', Helvetica, Arial, sans-serif; font-size:14px; line-height:21px; color:#4A4A4A;" class="stock-body">${escapeHtml(description)}</p>
       </td>
     </tr>
   </tbody></table>
 </td>
</tr>`,
    )
    .join("");
}

// The whole "Removals" block — heading, intro line and the same cards as New Additions — rendered
// server-side into {{removal_cards_html}} (placed right after {{stock_cards_html}} in every Day 2
// template), so a rebalance with no removals drops the section entirely instead of leaving an
// orphan heading. Heading/intro markup mirrors the templates' own "New Additions" heading.
function renderRemovalsSectionHtml(cards: StockCard[]): string {
  if (cards.length === 0) return "<!-- no removals in this rebalance -->";
  return `
<tr>
 <td class="px h1" style="padding: 28px 24px 4px">
   <p style="margin: 0; font-family: 'Poppins', Helvetica, Arial, sans-serif; font-size: 18px; line-height: 26px; color: rgb(15, 28, 15); font-weight: 700">Removals in Our Latest Rebalance</p>
 </td>
</tr>
<tr>
 <td class="px" style="padding: 0 24px 8px">
   <p style="margin: 0; font-family: 'Poppins', 'Noto Sans', Helvetica, Arial, sans-serif; font-size: 14px; line-height: 21px; color: rgb(58, 58, 58)">As part of the latest portfolio rebalance, we have exited:</p>
 </td>
</tr>${renderStockCardsHtml(cards)}`;
}

function buildVariables(job: Job, sample?: { firstName?: string | null; lastName?: string | null }) {
  const extra = (job.extraContent as Record<string, string | StockCard[]>) ?? {};
  const { stock_cards, removal_cards, ...plainExtra } = extra as {
    stock_cards?: StockCard[];
    removal_cards?: StockCard[];
  } & Record<string, string>;

  return {
    first_name: sample?.firstName ?? "Client",
    last_name: sample?.lastName ?? "",
    rebalance_date: job.communicationDate,
    rebalance_date_short: formatDateShort(job.communicationDate),
    rebalance_date_long: formatDateLong(job.communicationDate),
    portfolio_name: portfolioCodeToName(job.portfolioCode),
    // The structured card list (see stockCardSchema in @crm/shared) renders into the HTML the
    // template actually substitutes — computed here, never authored directly.
    ...(stock_cards && stock_cards.length > 0 ? { stock_cards_html: renderStockCardsHtml(stock_cards) } : {}),
    // Always set — no removals is a normal rebalance, so it renders an HTML comment rather than
    // leaving {{removal_cards_html}} unresolved (which validation would rightly block).
    removal_cards_html: renderRemovalsSectionHtml(removal_cards ?? []),
    // Remaining per-send extras (e.g. portfolio_report_url) override/extend the base set above —
    // see extraContent on communication_jobs in schema.ts.
    ...plainExtra,
  };
}

/** Renders and persists the job's email/WhatsApp content so preview, validate and approve all see the same copy. */
async function renderAndPersist(job: Job) {
  const { emailTemplate, whatsappTemplate } = await fetchTemplates(job);
  const recipients = await fetchRecipients(job.id);
  const sampleSnapshot = recipients[0]?.snapshot as { firstName?: string; lastName?: string } | undefined;
  const variables = buildVariables(job, sampleSnapshot);

  const emailRender = emailTemplate ? renderTemplate(emailTemplate.content, variables) : null;
  const subjectRender = emailTemplate?.subject ? renderTemplate(emailTemplate.subject, variables) : null;
  const whatsappRender = whatsappTemplate ? renderTemplate(whatsappTemplate.content, variables) : null;

  const [updated] = await db
    .update(communicationJobs)
    .set({
      renderedEmailSubject: subjectRender?.rendered ?? null,
      renderedEmailHtml: emailRender?.rendered ?? null,
      renderedWhatsappContent: whatsappRender?.rendered ?? null,
      updatedAt: new Date(),
    })
    .where(eq(communicationJobs.id, job.id))
    .returning();

  return { job: updated, emailTemplate, whatsappTemplate, recipients };
}

communicationsRouter.use(requireAuth);

communicationsRouter.get(
  "/",
  asyncHandler(async (_req, res) => {
    const jobs = await db.select().from(communicationJobs).orderBy(desc(communicationJobs.createdAt));
    res.json({ jobs });
  }),
);

// Registered before "/:id" so the literal path wins over the param route.
communicationsRouter.get(
  "/analytics",
  asyncHandler(async (_req, res) => {
    const [jobs, recipients, events, batches] = await Promise.all([
      db.select().from(communicationJobs),
      db.select().from(communicationRecipients),
      db.select().from(communicationEvents),
      db.select().from(whatsappSendBatches),
    ]);

    const byStatus = countBy(jobs, (j) => j.status);
    const byChannel: Record<string, number> = {};
    for (const j of jobs) {
      for (const c of j.channels as string[]) byChannel[c] = (byChannel[c] ?? 0) + 1;
    }

    const recipientCountByJob = new Map<string, number>();
    for (const r of recipients) recipientCountByJob.set(r.jobId, (recipientCountByJob.get(r.jobId) ?? 0) + 1);

    const portfolioMap = new Map<string, { jobCount: number; recipientCount: number }>();
    for (const j of jobs) {
      const entry = portfolioMap.get(j.portfolioCode) ?? { jobCount: 0, recipientCount: 0 };
      entry.jobCount += 1;
      entry.recipientCount += recipientCountByJob.get(j.id) ?? 0;
      portfolioMap.set(j.portfolioCode, entry);
    }

    const volumeByMonth: Record<string, number> = {};
    for (const j of jobs) {
      const month = j.sendDate?.slice(0, 7) ?? "unknown";
      volumeByMonth[month] = (volumeByMonth[month] ?? 0) + 1;
    }

    // The per-job /report endpoint re-inserts identical event rows on every view — dedupe by
    // content so repeated report views don't inflate engagement counts here.
    const seenEvents = new Set<string>();
    const dedupedEventTypes: string[] = [];
    for (const e of events) {
      const key = `${e.jobId}:${e.eventType}:${JSON.stringify(e.rawPayload)}`;
      if (seenEvents.has(key)) continue;
      seenEvents.add(key);
      dedupedEventTypes.push(e.eventType);
    }

    const whatsappTotals = batches.reduce(
      (acc, b) => {
        acc.triggered += (b.triggeredLeads as string[] | null)?.length ?? 0;
        acc.alreadyTriggered += (b.alreadyTriggered as string[] | null)?.length ?? 0;
        acc.ignored += (b.ignoredLeads as string[] | null)?.length ?? 0;
        return acc;
      },
      { triggered: 0, alreadyTriggered: 0, ignored: 0 },
    );

    const recentFailures = jobs
      .filter((j) => j.status === "FAILED" || j.status === "PARTIALLY_FAILED")
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
      .slice(0, 10)
      .map((j) => ({
        id: j.id,
        jobCode: j.jobCode,
        communicationType: j.communicationType,
        portfolioCode: j.portfolioCode,
        status: j.status,
        updatedAt: j.updatedAt,
      }));

    res.json({
      totals: {
        jobs: jobs.length,
        recipients: recipients.length,
        sentJobs: byStatus.SENT ?? 0,
        failedJobs: (byStatus.FAILED ?? 0) + (byStatus.PARTIALLY_FAILED ?? 0),
      },
      byStatus,
      byChannel,
      byPortfolio: Array.from(portfolioMap.entries())
        .map(([portfolioCode, v]) => ({ portfolioCode, ...v }))
        .sort((a, b) => b.jobCount - a.jobCount),
      volumeByMonth: Object.entries(volumeByMonth)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([month, count]) => ({ month, count })),
      recipientDelivery: {
        email: countBy(recipients, (r) => r.emailStatus ?? "PENDING"),
        whatsapp: countBy(recipients, (r) => r.whatsappStatus ?? "PENDING"),
      },
      emailEngagement: countBy(
        dedupedEventTypes.map((t) => ({ t })),
        (x) => x.t,
      ),
      whatsapp: {
        totalBatches: batches.length,
        byStatus: countBy(batches, (b) => b.status),
        ...whatsappTotals,
      },
      recentFailures,
    });
  }),
);

communicationsRouter.post(
  "/",
  requirePermission("create"),
  asyncHandler(async (req, res) => {
    const input = createCommunicationJobSchema.parse(req.body);
    const [job] = await db
      .insert(communicationJobs)
      .values({
        jobCode: generateJobCode(input.communicationType),
        communicationType: input.communicationType,
        portfolioCode: input.portfolioCode,
        communicationDate: input.communicationDate,
        sendDate: input.sendDate,
        sendTime: input.sendTime,
        timezone: input.timezone,
        sendNow: input.sendNow,
        channels: input.channels,
        emailTemplateCode: input.emailTemplateCode ?? null,
        whatsappTemplateCode: input.whatsappTemplateCode ?? null,
        extraContent: input.extraContent ?? {},
        clientSelection: input.clientSelection,
        status: "DRAFT",
        createdBy: req.user!.id,
      })
      .returning();

    await logAudit({
      userId: req.user!.id,
      action: "CREATE_JOB",
      entityType: "communication_job",
      entityId: job.id,
      details: { jobCode: job.jobCode },
    });
    res.status(201).json({ job });
  }),
);

communicationsRouter.get(
  "/:id",
  asyncHandler(async (req, res) => {
    const job = await getJobOr404(req.params.id);
    res.json({ job });
  }),
);

communicationsRouter.patch(
  "/:id",
  requirePermission("edit"),
  asyncHandler(async (req, res) => {
    const job = await getJobOr404(req.params.id);
    if (!EDITABLE_STATUSES.includes(job.status)) {
      throw new HttpError(
        409,
        `This job is ${job.status} and can no longer be edited — its content is frozen once approved (spec Section 8).`,
      );
    }
    const input = updateCommunicationJobSchema.parse(req.body);

    // Editing invalidates any prior validation/rendered content — force re-validation before
    // this can be approved again, rather than leaving a stale "passed" result visible.
    const [updated] = await db
      .update(communicationJobs)
      .set({
        ...input,
        status: "DRAFT",
        validationResult: null,
        renderedEmailSubject: null,
        renderedEmailHtml: null,
        renderedWhatsappContent: null,
        updatedAt: new Date(),
      })
      .where(eq(communicationJobs.id, job.id))
      .returning();

    await logAudit({
      userId: req.user!.id,
      action: "EDIT_JOB",
      entityType: "communication_job",
      entityId: job.id,
      details: { fieldsChanged: Object.keys(input) },
    });
    res.json({ job: updated });
  }),
);

communicationsRouter.delete(
  "/:id",
  requirePermission("edit"),
  asyncHandler(async (req, res) => {
    const job = await getJobOr404(req.params.id);

    if (NEVER_DELETABLE_STATUSES.includes(job.status)) {
      throw new HttpError(
        403,
        `This job is ${job.status} — once a job has been sent (or a send was attempted), it can never be ` +
          "deleted through the app. Only direct database intervention can remove it.",
      );
    }
    if (job.status === "SCHEDULED") {
      throw new HttpError(
        409,
        "This job is SCHEDULED with a real Zoho campaign — cancel it first (POST /:id/cancel, which also " +
          "removes the real campaign), then delete it.",
      );
    }

    await logAudit({
      userId: req.user!.id,
      action: "DELETE_JOB",
      entityType: "communication_job",
      entityId: job.id,
      details: { jobCode: job.jobCode, status: job.status },
    });
    // Hard delete — communication_recipients/zoho_campaigns/communication_events/
    // whatsapp_send_batches all cascade via their FK's onDelete: "cascade".
    await db.delete(communicationJobs).where(eq(communicationJobs.id, job.id));
    res.json({ ok: true });
  }),
);

communicationsRouter.post(
  "/:id/recipients",
  requirePermission("edit"),
  asyncHandler(async (req, res) => {
    const job = await getJobOr404(req.params.id);
    if (FROZEN_STATUSES.includes(job.status)) {
      throw new HttpError(409, "Recipients are frozen once a job is approved");
    }
    const body = resolveRecipientsSchema.parse(req.body ?? {});
    const selection = (body.clientSelection ?? job.clientSelection) as ClientSelection;

    const resolved = await resolveEligibleClients(job.portfolioCode, selection);
    // Suppression List: anyone opted out of every channel this job uses gets nothing — leave them out.
    const jobChannels = job.channels as string[];
    const blocker = await loadContactBlocker();
    const eligible = resolved.filter(({ client }) => {
      const noEmail = !jobChannels.includes("EMAIL") || blocker.blocksEmail(client.email, client.phone);
      const noWhatsApp = !jobChannels.includes("WHATSAPP") || blocker.blocksWhatsApp(client.email, client.phone);
      return !(noEmail && noWhatsApp);
    });
    const suppressedCount = resolved.length - eligible.length;

    await db.delete(communicationRecipients).where(eq(communicationRecipients.jobId, job.id));
    if (eligible.length > 0) {
      await db.insert(communicationRecipients).values(
        eligible.map(({ client }) => ({
          jobId: job.id,
          clientId: client.id,
          snapshot: {
            clientCode: client.clientCode,
            firstName: client.firstName,
            lastName: client.lastName,
            email: client.email,
            phone: client.phone,
          },
        })),
      );
    }
    await db
      .update(communicationJobs)
      .set({ clientSelection: selection, updatedAt: new Date() })
      .where(eq(communicationJobs.id, job.id));

    await logAudit({
      userId: req.user!.id,
      action: "RESOLVE_RECIPIENTS",
      entityType: "communication_job",
      entityId: job.id,
      details: { count: eligible.length, suppressed: suppressedCount },
    });
    res.json({ recipientCount: eligible.length, suppressedCount });
  }),
);

communicationsRouter.get(
  "/:id/recipients",
  requirePermission("view"),
  asyncHandler(async (req, res) => {
    const job = await getJobOr404(req.params.id);
    const recipients = await fetchRecipients(job.id);
    res.json({ recipients });
  }),
);

communicationsRouter.post(
  "/:id/preview",
  asyncHandler(async (req, res) => {
    const job = await getJobOr404(req.params.id);
    const { job: rendered, emailTemplate, whatsappTemplate, recipients } = await renderAndPersist(job);

    res.json({
      recipientCount: recipients.length,
      communicationDate: rendered.communicationDate,
      sendDate: rendered.sendDate,
      sendTime: rendered.sendTime,
      timezone: rendered.timezone,
      email: emailTemplate
        ? { templateCode: emailTemplate.templateCode, subject: rendered.renderedEmailSubject, html: rendered.renderedEmailHtml }
        : null,
      whatsapp: whatsappTemplate
        ? { templateCode: whatsappTemplate.templateCode, content: rendered.renderedWhatsappContent }
        : null,
    });
  }),
);

communicationsRouter.post(
  "/:id/extract-stock-cards",
  requirePermission("edit"),
  asyncHandler(async (req, res) => {
    const job = await getJobOr404(req.params.id);
    if (!EDITABLE_STATUSES.includes(job.status)) {
      throw new HttpError(409, `This job is ${job.status} and can no longer be edited — its content is frozen once approved.`);
    }
    const extra = (job.extraContent as Record<string, unknown>) ?? {};
    const portfolioReportUrl = extra.portfolio_report_url;
    if (typeof portfolioReportUrl !== "string" || !portfolioReportUrl) {
      throw new HttpError(400, "This job has no portfolio_report_url to read yet — paste the Drive link first.");
    }

    // No human reads the PDF here — Gemini reads the screenshotted pages directly and returns
    // SEBI-compliant, anonymized cards. The result still lands in the editable structured form
    // (never sent unreviewed): the deterministic validator and Claude's own separate content
    // check both still run before approval, same as every other job.
    let extracted;
    try {
      extracted = await extractStockCardsFromPdfUrl(portfolioReportUrl);
    } catch (err) {
      // Surface the real reason (e.g. no GEMINI_API_KEY configured, or the Drive link
      // couldn't be opened) instead of letting it fall through to a generic 500 — this is the
      // one place ops staff would actually see it, since nobody reads server logs live.
      throw new HttpError(502, err instanceof Error ? err.message : "Failed to read the PDF automatically.");
    }

    const [updated] = await db
      .update(communicationJobs)
      .set({
        extraContent: { ...extra, stock_cards: extracted.additions, removal_cards: extracted.removals },
        updatedAt: new Date(),
      })
      .where(eq(communicationJobs.id, job.id))
      .returning();

    await logAudit({
      userId: req.user!.id,
      action: "EXTRACT_STOCK_CARDS",
      entityType: "communication_job",
      entityId: job.id,
      details: { cardCount: extracted.additions.length, removalCount: extracted.removals.length },
    });

    res.json({ job: updated, cardCount: extracted.additions.length, removalCount: extracted.removals.length });
  }),
);

communicationsRouter.post(
  "/:id/validate",
  requirePermission("edit"),
  asyncHandler(async (req, res) => {
    const job = await getJobOr404(req.params.id);
    const { job: rendered, emailTemplate, whatsappTemplate, recipients } = await renderAndPersist(job);

    const recipientChecks: RecipientContactCheck[] = recipients.map((r) => {
      const snap = r.snapshot as { clientCode?: string; email?: string | null; phone?: string | null };
      return { id: r.id, label: snap.clientCode ?? r.clientId, email: snap.email, phone: snap.phone };
    });

    const deterministic = runDeterministicValidation({
      job: {
        portfolioCode: rendered.portfolioCode,
        communicationDate: rendered.communicationDate,
        sendDate: rendered.sendDate,
        channels: rendered.channels as string[],
      },
      emailTemplate,
      whatsappTemplate,
      renderedEmailHtml: rendered.renderedEmailHtml,
      renderedWhatsappContent: rendered.renderedWhatsappContent,
      recipients: recipientChecks,
    });
    {
      const blocker = await loadContactBlocker();
      const channels = rendered.channels as string[];
      const noEmail = channels.includes("EMAIL") ? recipientChecks.filter((r) => blocker.blocksEmail(r.email, r.phone)).length : 0;
      const noWhatsApp = channels.includes("WHATSAPP") ? recipientChecks.filter((r) => blocker.blocksWhatsApp(r.email, r.phone)).length : 0;
      const parts = [
        noEmail ? `${noEmail} won't get the email` : "",
        noWhatsApp ? `${noWhatsApp} won't get the WhatsApp` : "",
      ].filter(Boolean);
      if (parts.length) {
        deterministic.warnings.push({
          code: "SUPPRESSION_LIST",
          message: `Suppression List: ${parts.join(" and ")} — they asked not to be contacted that way.`,
        });
      }
    }

    // Claude's supplementary check (Section 14) — advisory only, never gates the state machine.
    let ai: ValidationResult | null = null;
    try {
      ai = await runClaudeContentValidation({
        communicationType: rendered.communicationType,
        portfolioName: portfolioCodeToName(rendered.portfolioCode),
        communicationDate: rendered.communicationDate,
        emailSubject: rendered.renderedEmailSubject,
        emailHtml: rendered.renderedEmailHtml,
        whatsappContent: rendered.renderedWhatsappContent,
      });
    } catch (err) {
      ai = { passed: true, errors: [], warnings: [{ code: "AI_CHECK_UNAVAILABLE", message: (err as Error).message }] };
    }

    const nextStatus: JobStatus = deterministic.passed ? "READY_FOR_APPROVAL" : "DRAFT";
    const fromStatus: JobStatus = job.status === "DRAFT" ? "VALIDATING" : job.status;
    assertTransition(fromStatus, nextStatus);

    const [updated] = await db
      .update(communicationJobs)
      .set({ status: nextStatus, validationResult: { deterministic, ai }, updatedAt: new Date() })
      .where(eq(communicationJobs.id, job.id))
      .returning();

    await logAudit({
      userId: req.user!.id,
      action: "VALIDATE_JOB",
      entityType: "communication_job",
      entityId: job.id,
      details: { passed: deterministic.passed },
    });

    res.json({ job: updated, deterministic, ai });
  }),
);

communicationsRouter.post(
  "/:id/approve",
  requirePermission("approve"),
  asyncHandler(async (req, res) => {
    const job = await getJobOr404(req.params.id);
    assertTransition(job.status, "APPROVED");

    const validationResult = job.validationResult as { deterministic?: ValidationResult } | null;
    if (!validationResult?.deterministic?.passed) {
      throw new HttpError(409, "Job must pass validation before it can be approved");
    }

    const body = approveJobSchema.parse(req.body ?? {});
    const [updated] = await db
      .update(communicationJobs)
      .set({ status: "APPROVED", approvedBy: req.user!.id, approvedAt: new Date(), updatedAt: new Date() })
      .where(eq(communicationJobs.id, job.id))
      .returning();

    await logAudit({
      userId: req.user!.id,
      action: "APPROVE_JOB",
      entityType: "communication_job",
      entityId: job.id,
      details: { note: body.note },
    });
    res.json({ job: updated });
  }),
);

communicationsRouter.post(
  "/:id/schedule",
  requirePermission("schedule"),
  asyncHandler(async (req, res) => {
    requireRealSendPassword(req);
    const job = await getJobOr404(req.params.id);
    assertTransition(job.status, "SCHEDULED");
    const body = scheduleJobSchema.parse(req.body ?? {});
    const channels = body.channels ?? (job.channels as string[]);
    const basketListKey = CANONICAL_ZOHO_LISTS[job.portfolioCode as PortfolioCode];
    if (channels.includes("EMAIL") && !basketListKey) {
      throw new HttpError(400, `No canonical Zoho list configured for portfolio ${job.portfolioCode}`);
    }

    const results: Record<string, unknown> = {};

    if (channels.includes("EMAIL")) {
      // Suppression List: a campaign goes to the whole list, so anyone opted out of email is taken
      // off it first. If that can't be done, nothing is created or scheduled (this throws).
      const cleared = await clearEmailOptOutsFromList(basketListKey);
      if (cleared.removed) results.suppression = { unsubscribedFromList: cleared.removed };

      // Idempotency (spec Section 13): reuse an existing campaign key for this job/channel
      // rather than blindly creating a second Zoho campaign after a retry.
      const [existing] = await db
        .select()
        .from(zohoCampaigns)
        .where(and(eq(zohoCampaigns.jobId, job.id), eq(zohoCampaigns.channel, "EMAIL")));

      const targetSchedule = new Date(`${job.sendDate}T${job.sendTime}:00`);

      // Confirmed live: re-calling sendcampaign?isschedule=true on an ALREADY-scheduled
      // campaign with a different time returns an apparently-successful response
      // ("Campaign status is changed") but does NOT actually move the send time — the
      // original schedule silently stays in effect. Rather than risk a silent no-op
      // reschedule, refuse it outright: the only proven-reliable path to change a
      // schedule is cancel (deletes the real campaign) then schedule again fresh.
      if (existing?.scheduledAt && existing.scheduledAt.getTime() !== targetSchedule.getTime()) {
        throw new HttpError(
          409,
          "This job already has a campaign scheduled on Zoho for a different time. Zoho does not reliably support rescheduling in place — cancel this job first (which deletes the real campaign), then create/schedule again with the new time.",
        );
      }

      let campaignKey = existing?.zohoCampaignKey;
      if (!campaignKey) {
        const created = await createCampaign({
          campaignName: await uniqueCampaignName(job),
          subject: job.renderedEmailSubject ?? job.communicationType,
          listKey: basketListKey,
          contentUrl: buildContentUrl(job.id, "email"),
        });
        campaignKey = created.campaignKey;
        await db.insert(zohoCampaigns).values({
          jobId: job.id,
          channel: "EMAIL",
          zohoCampaignKey: campaignKey,
          status: "CREATED",
          rawResponse: created.raw,
        });
      }

      const scheduled = await scheduleCampaign({
        campaignKey,
        sendDate: job.sendDate,
        sendTime: job.sendTime,
        timezone: job.timezone,
      });
      await db
        .update(zohoCampaigns)
        .set({ status: scheduled.status, scheduledAt: targetSchedule, rawResponse: scheduled.raw })
        .where(and(eq(zohoCampaigns.jobId, job.id), eq(zohoCampaigns.channel, "EMAIL")));
      results.email = scheduled;
    }

    if (channels.includes("WHATSAPP")) {
      // Zoho's Journey trigger API (whatsappAdapter) is synchronous with no schedule-for-later
      // concept — record intent here; the actual trigger happens at /send time.
      await db
        .insert(zohoCampaigns)
        .values({ jobId: job.id, channel: "WHATSAPP", status: "PENDING_SEND" })
        .onConflictDoNothing();
      results.whatsapp = { status: "PENDING_SEND" };
    }

    const [updated] = await db
      .update(communicationJobs)
      .set({ status: "SCHEDULED", updatedAt: new Date() })
      .where(eq(communicationJobs.id, job.id))
      .returning();

    await logAudit({
      userId: req.user!.id,
      action: "SCHEDULE_JOB",
      entityType: "communication_job",
      entityId: job.id,
      details: results,
    });
    res.json({ job: updated, results });
  }),
);

communicationsRouter.post(
  "/:id/send",
  requirePermission("send"),
  asyncHandler(async (req, res) => {
    requireRealSendPassword(req);
    const job = await getJobOr404(req.params.id);
    assertTransition(job.status, "SENDING");

    const [sending] = await db
      .update(communicationJobs)
      .set({ status: "SENDING", updatedAt: new Date() })
      .where(eq(communicationJobs.id, job.id))
      .returning();

    await logAudit({ userId: req.user!.id, action: "SEND_JOB", entityType: "communication_job", entityId: job.id });

    const channels = job.channels as string[];
    const results: Record<string, unknown> = {};

    // WhatsApp: routed through the batch queue in BOTH mock and real modes (the mock/real
    // branch lives inside whatsappAdapter.send, called by the worker) — this is a real send,
    // not a preview, and at real-account scale (tens of thousands of leads) it can't complete
    // synchronously inside this request. Targets this job's own basket's canonical Zoho list.
    if (channels.includes("WHATSAPP")) {
      const { whatsappTemplate } = await fetchTemplates(job);
      if (!whatsappTemplate?.whatsappJourneyKey || !whatsappTemplate.whatsappTriggerKey) {
        throw new HttpError(
          400,
          `WhatsApp template ${whatsappTemplate?.templateCode ?? "(none)"} has no Zoho Journey configured — ` +
            "build one (Open Trigger -> Send WhatsApp action, published) and set whatsappJourneyKey/whatsappTriggerKey.",
        );
      }
      const basketListKey = CANONICAL_ZOHO_LISTS[job.portfolioCode as PortfolioCode];
      if (!basketListKey) {
        throw new HttpError(400, `No canonical Zoho list configured for portfolio ${job.portfolioCode}`);
      }
      const leads = await getLeads(basketListKey);
      if (leads.filter((l) => l.email).length === 0) {
        throw new HttpError(400, "No leads found on this basket's Zoho list — nothing to send to");
      }
      // Suppression List: no WhatsApp to anyone opted out of it; opted out of email only, they're
      // reached through the "WhatsApp only" list (they're no longer on the basket list).
      const plan = await planBasketWhatsApp(job.portfolioCode as PortfolioCode, leads);
      const leadEmails = plan.basketEmails;
      if (leadEmails.length === 0 && plan.whatsAppOnlyEmails.length === 0) {
        throw new HttpError(400, "Everyone on this basket's Zoho list is on the Suppression List for WhatsApp — nothing to send to");
      }

      const batchSize = env.WHATSAPP_BATCH_SIZE;
      const chunks: { listKey: string; emails: string[] }[] = [];
      for (let i = 0; i < leadEmails.length; i += batchSize) chunks.push({ listKey: basketListKey, emails: leadEmails.slice(i, i + batchSize) });
      if (plan.whatsAppOnlyListKey) {
        for (let i = 0; i < plan.whatsAppOnlyEmails.length; i += batchSize) {
          chunks.push({ listKey: plan.whatsAppOnlyListKey, emails: plan.whatsAppOnlyEmails.slice(i, i + batchSize) });
        }
      }

      const batchRows = await db
        .insert(whatsappSendBatches)
        .values(
          chunks.map((chunk, index) => ({
            jobId: job.id,
            batchIndex: index,
            journeyKey: whatsappTemplate.whatsappJourneyKey!,
            triggerKey: whatsappTemplate.whatsappTriggerKey!,
            listKey: chunk.listKey,
            leadEmails: chunk.emails,
          })),
        )
        .returning();

      for (const row of batchRows) {
        await enqueueWhatsAppBatch(row.id);
      }

      await db
        .update(zohoCampaigns)
        .set({ status: "QUEUED" })
        .where(and(eq(zohoCampaigns.jobId, job.id), eq(zohoCampaigns.channel, "WHATSAPP")));

      results.whatsapp = {
        batches: batchRows.length,
        totalLeads: leadEmails.length + plan.whatsAppOnlyEmails.length,
        ...(plan.suppressed ? { suppressed: plan.suppressed } : {}),
      };
    }

    // WhatsApp-only jobs: completion is now worker-driven (async), even in mock mode —
    // poll GET /report rather than assuming done here.
    if (channels.length === 1 && channels[0] === "WHATSAPP") {
      return res.json({ job: sending, results, note: "WhatsApp sending queued — check GET /report for progress" });
    }

    if (!env.ZOHO_MOCK) {
      // Email: Zoho dispatches at the scheduled time on its own — nothing to trigger here.
      // Delivery status is pulled in via GET /report rather than assumed complete.
      return res.json({ job: sending, results, note: "Email send in progress — poll GET /report for delivery status" });
    }

    // Mock mode, email-inclusive job: simulate completion immediately so the full lifecycle is
    // demoable end-to-end. (Any WHATSAPP batches were still queued above and will resolve via
    // the worker shortly after, using the mock adapter branch.)
    const recipients = await fetchRecipients(job.id);
    if (recipients.length > 0) {
      await db
        .update(communicationRecipients)
        .set({ emailStatus: "SENT", whatsappStatus: "SENT" })
        .where(eq(communicationRecipients.jobId, job.id));
    }
    const [sent] = await db
      .update(communicationJobs)
      .set({ status: "SENT", updatedAt: new Date() })
      .where(eq(communicationJobs.id, job.id))
      .returning();
    res.json({ job: sent, results });
  }),
);

communicationsRouter.post(
  "/:id/send-test",
  requirePermission("edit"),
  asyncHandler(async (req, res) => {
    const job = await getJobOr404(req.params.id);
    const recipientIds: unknown = req.body?.recipientIds;
    if (!Array.isArray(recipientIds) || recipientIds.length === 0) {
      throw new HttpError(400, "recipientIds (non-empty array) is required");
    }
    const selected = await db.select().from(testRecipients).where(inArray(testRecipients.id, recipientIds as string[]));
    if (selected.length === 0) {
      throw new HttpError(400, "None of the given recipientIds matched a known test recipient");
    }

    await renderAndPersist(job);
    const channels = job.channels as string[];
    // Suppression List: applies to test sends too.
    const blocker = await loadContactBlocker();
    const emailTargets = selected.filter((r) => !blocker.blocksEmail(r.email, r.phone));
    const whatsAppTargets = selected.filter((r) => !blocker.blocksWhatsApp(r.email, r.phone));
    const heldBack = (n: number) => (n ? `${n} selected ${n === 1 ? "person is" : "people are"} on the Suppression List and ${n === 1 ? "was" : "were"} left out` : undefined);
    // Each channel is attempted and reported independently — a WhatsApp failure (e.g. an
    // inactive Zoho Journey) must never hide that the email half already succeeded, or vice
    // versa. This endpoint always returns 200; per-channel ok/error/note is in the body.
    const results: Record<string, { ok: true; data: unknown; note?: string } | { ok: false; error: string }> = {};

    if (channels.includes("EMAIL")) {
      try {
        if (emailTargets.length === 0) {
          throw new Error("Everyone selected is on the Suppression List for email — nothing was sent.");
        }
        if (emailTargets.length > 10) {
          throw new Error("Can't test-send email to more than 10 people at once — select fewer test recipients.");
        }
        // A Zoho email campaign always sends to an entire list, never to individually-picked
        // leads within a shared list (confirmed live: scoping to "just one person" on the
        // shared Test Recipients list actually emailed everyone on it) — so each test-send
        // gets its own throwaway list containing only the people actually selected.
        const testCampaignName = buildCampaignName(job, `test_${Date.now()}`);
        const scopedListKey = await createListWithLeads(testCampaignName, emailTargets.map((r) => r.email));
        const { date, time } = nowInTimezone(job.timezone, 10);
        const created = await createCampaign({
          campaignName: testCampaignName,
          subject: `[TEST] ${job.renderedEmailSubject ?? job.communicationType}`,
          listKey: scopedListKey,
          contentUrl: buildContentUrl(job.id, "email"),
        });
        const scheduled = await scheduleCampaign({ campaignKey: created.campaignKey, sendDate: date, sendTime: time, timezone: job.timezone });
        // Zoho always requires a few minutes' buffer — this is never instant, even for a test.
        // Surfacing the real scheduled time here rather than just "sent" so no one goes looking
        // for an email that Zoho hasn't actually delivered yet.
        const scheduledFor = (scheduled.raw as { scheduled_date_string?: string } | undefined)?.scheduled_date_string;
        const emailNotes = [
          scheduledFor ? `Scheduled for ${scheduledFor} (${job.timezone}) — not instant` : "",
          heldBack(selected.length - emailTargets.length) ?? "",
        ].filter(Boolean);
        results.email = {
          ok: true,
          data: { campaignKey: created.campaignKey, scheduled, sentTo: emailTargets.map((r) => r.email) },
          note: emailNotes.length ? emailNotes.join(". ") : undefined,
        };
      } catch (err) {
        results.email = { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }

    if (channels.includes("WHATSAPP")) {
      try {
        const { whatsappTemplate } = await fetchTemplates(job);
        if (!whatsappTemplate?.whatsappJourneyKey || !whatsappTemplate.whatsappTriggerKey) {
          throw new Error(
            `WhatsApp template ${whatsappTemplate?.templateCode ?? "(none)"} has no Zoho Journey configured — ` +
              "build one (Open Trigger -> Send WhatsApp action, published) and set whatsappJourneyKey/whatsappTriggerKey.",
          );
        }
        if (whatsAppTargets.length === 0) {
          throw new Error("Everyone selected is on the Suppression List for WhatsApp — nothing was sent.");
        }
        const result = await whatsappAdapter.send({
          journeyKey: whatsappTemplate.whatsappJourneyKey,
          triggerKey: whatsappTemplate.whatsappTriggerKey,
          listKey: TEST_RECIPIENTS_ZOHO_LIST_KEY,
          leadEmails: whatsAppTargets.map((r) => r.email),
        });
        // Confirmed live (2026-08-25): once a journey has both "allow re-entry" AND the Send
        // WhatsApp step's "receive multiple times" enabled, Zoho still reports repeat contacts
        // under alreadyTriggered (never triggeredLeads) even though it DOES re-send the message
        // — verified by real WhatsApp deliveries arriving at the exact same timestamp as
        // alreadyTriggered-only responses. So triggeredLeads/alreadyTriggered alone can't
        // reliably distinguish "sent" from "not sent" once re-entry is configured — don't treat
        // an alreadyTriggered-only result as a failure, just be transparent about the ambiguity.
        const note =
          result.triggeredLeads.length === 0 && result.alreadyTriggered.length > 0
            ? `Zoho reported ${result.alreadyTriggered.length} as already having entered this journey before — ` +
              "if the journey allows re-entry this still delivers (confirmed live), otherwise check the journey's " +
              "Contacts tab to be sure."
            : undefined;
        const whatsAppNotes = [note ?? "", heldBack(selected.length - whatsAppTargets.length) ?? ""].filter(Boolean);
        results.whatsapp = { ok: true, data: result, note: whatsAppNotes.length ? whatsAppNotes.join(". ") : undefined };
      } catch (err) {
        results.whatsapp = { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }

    await logAudit({
      userId: req.user!.id,
      action: "SEND_TEST",
      entityType: "communication_job",
      entityId: job.id,
      details: { recipientIds, results },
    });
    res.json({ results, sentTo: selected });
  }),
);

communicationsRouter.post(
  "/:id/cancel",
  requirePermission("cancel"),
  asyncHandler(async (req, res) => {
    const job = await getJobOr404(req.params.id);
    assertTransition(job.status, "CANCELLED");

    // Best-effort cleanup: if a real (unsent) Zoho campaign exists for this
    // job, delete it too. Never let a Zoho-side failure block the local
    // cancellation — the CRM's status is the source of truth either way.
    const zohoCampaignRows = await db.select().from(zohoCampaigns).where(eq(zohoCampaigns.jobId, job.id));
    const deletionResults: Record<string, string> = {};
    for (const campaign of zohoCampaignRows) {
      if (!campaign.zohoCampaignKey) continue;
      try {
        await deleteCampaign(campaign.zohoCampaignKey);
        deletionResults[campaign.channel] = "deleted";
      } catch (err) {
        deletionResults[campaign.channel] = `delete failed: ${(err as Error).message}`;
      }
    }

    const [updated] = await db
      .update(communicationJobs)
      .set({ status: "CANCELLED", updatedAt: new Date() })
      .where(eq(communicationJobs.id, job.id))
      .returning();
    await logAudit({
      userId: req.user!.id,
      action: "CANCEL_JOB",
      entityType: "communication_job",
      entityId: job.id,
      details: deletionResults,
    });
    res.json({ job: updated, zohoCleanup: deletionResults });
  }),
);

communicationsRouter.get(
  "/:id/report",
  asyncHandler(async (req, res) => {
    const job = await getJobOr404(req.params.id);
    const campaigns = await db.select().from(zohoCampaigns).where(eq(zohoCampaigns.jobId, job.id));

    if (!env.ZOHO_MOCK) {
      for (const campaign of campaigns) {
        if (campaign.channel !== "EMAIL" || !campaign.zohoCampaignKey) continue;
        for (const action of RECIPIENT_ACTIONS) {
          const records = await getCampaignRecipientsData(campaign.zohoCampaignKey, action);
          if (records.length === 0) continue;
          await db.insert(communicationEvents).values(
            records.map((r) => ({
              jobId: job.id,
              channel: "EMAIL" as const,
              eventType: actionToEventType(action),
              rawPayload: r,
            })),
          );
        }
      }
      await db
        .update(zohoCampaigns)
        .set({ lastSyncedAt: new Date() })
        .where(eq(zohoCampaigns.jobId, job.id));
    }

    const events = await db.select().from(communicationEvents).where(eq(communicationEvents.jobId, job.id));
    const recipients = await fetchRecipients(job.id);
    const whatsappBatches = await db
      .select()
      .from(whatsappSendBatches)
      .where(eq(whatsappSendBatches.jobId, job.id));

    res.json({
      job,
      campaigns,
      recipientCount: recipients.length,
      eventCounts: countByType(events.map((e) => e.eventType)),
      whatsappBatches: {
        total: whatsappBatches.length,
        byStatus: countByType(whatsappBatches.map((b) => b.status)),
        totalTriggered: whatsappBatches.reduce((sum, b) => sum + ((b.triggeredLeads as string[] | null)?.length ?? 0), 0),
        totalAlreadyTriggered: whatsappBatches.reduce(
          (sum, b) => sum + ((b.alreadyTriggered as string[] | null)?.length ?? 0),
          0,
        ),
        totalIgnored: whatsappBatches.reduce((sum, b) => sum + ((b.ignoredLeads as string[] | null)?.length ?? 0), 0),
      },
    });
  }),
);

function actionToEventType(action: string): "SENT" | "OPENED" | "CLICKED" | "BOUNCED" | "FAILED" {
  if (action.includes("open")) return "OPENED";
  if (action.includes("click")) return "CLICKED";
  if (action.includes("bounce")) return "BOUNCED";
  if (action === "sentleads") return "SENT";
  return "FAILED";
}

function countByType(types: string[]): Record<string, number> {
  return types.reduce<Record<string, number>>((acc, t) => {
    acc[t] = (acc[t] ?? 0) + 1;
    return acc;
  }, {});
}

// Unauthenticated (signed-token) content endpoint so Zoho's servers can fetch
// the rendered email HTML for content_url. Deliberately mounted before the
// requireAuth middleware above would otherwise apply — see routes/index wiring.
export const communicationContentRouter = Router();
communicationContentRouter.get(
  "/:id/content/email",
  asyncHandler(async (req, res) => {
    const token = String(req.query.token ?? "");
    if (!verifyContentToken(req.params.id, "email", token)) {
      throw new HttpError(403, "Invalid or expired content token");
    }
    const job = await getJobOr404(req.params.id);
    res.type("html").send(guardEmailAddressesFromObfuscation(job.renderedEmailHtml ?? ""));
  }),
);
