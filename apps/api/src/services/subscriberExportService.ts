import * as XLSX from "xlsx";
import { and, eq, inArray } from "drizzle-orm";
import { db, clients, clientPortfolios } from "@crm/db";
import type { PortfolioCode } from "@crm/shared";
import { ACTIVE_CYCLE_STATUSES } from "../config/smallcaseNameMap.js";
import { toGreetingFirstName } from "./audienceFileImportService.js";
import { combineOptOut, loadSuppressionMatcher, type OptOut } from "./suppressionService.js";

export const SUBSCRIBER_STATUS_FILTERS = ["ACTIVE", "UNSUB", "REQUESTED", "ALL"] as const;
export type SubscriberStatusFilter = (typeof SUBSCRIBER_STATUS_FILTERS)[number];

/**
 * The raw basket statuses that the picked filters stand for (not used with ALL, which takes every
 * status). Shared with the birthday export.
 */
export function rawStatusesFor(statusFilters: SubscriberStatusFilter[]): string[] {
  const statuses = new Set<string>();
  if (statusFilters.includes("ACTIVE")) ACTIVE_CYCLE_STATUSES.forEach((s) => statuses.add(s));
  // RENEWED (a cycle that ended and rolled into the next) counts as unsubscribed — the user, 2026-12-23.
  if (statusFilters.includes("UNSUB")) ["UNSUBSCRIBED", "RENEWED"].forEach((s) => statuses.add(s));
  if (statusFilters.includes("REQUESTED")) statuses.add("REQUESTED_ACCESS");
  return [...statuses];
}

/** One person across their client records: PAN when we have one, otherwise email. */
export const personKey = (r: { pan: string | null; email: string | null }) =>
  r.pan ? `pan:${r.pan}` : `email:${(r.email ?? "").toLowerCase()}`;

/**
 * The suppression list, per person (see personKey): a match on ANY of their client records (same
 * PAN — even one under another email that isn't part of the export) counts.
 */
export async function loadOptOutByPerson(): Promise<Map<string, OptOut>> {
  const suppression = await loadSuppressionMatcher();
  const optOutByPerson = new Map<string, OptOut>();
  if (suppression.size > 0) {
    const everyone = await db.select({ email: clients.email, phone: clients.phone, pan: clients.pan }).from(clients);
    for (const c of everyone) {
      const optOut = suppression.optOutFor(c.email, c.phone);
      if (optOut) optOutByPerson.set(personKey(c), combineOptOut(optOutByPerson.get(personKey(c)), optOut)!);
    }
  }
  return optOutByPerson;
}

/**
 * Builds an .xlsx workbook of subscribers for the given basket(s), filtered by one or more statuses
 * (a person is included when any of their basket rows matches any of the picked statuses):
 * ACTIVE (SUBSCRIBED / GRACE PERIOD / SUBSCRIBED_USER_CANCELLED — see ACTIVE_CYCLE_STATUSES,
 * matching who actually gets pushed to Zoho), UNSUB (raw status "UNSUBSCRIBED", and "RENEWED", which counts as unsubscribed), REQUESTED
 * (raw status "REQUESTED_ACCESS" only — asked for access but never subscribed), or ALL
 * (every stored status, including REQUESTED_ACCESS and anything else — the full history).
 *
 * Clients on the suppression list (suppressionService) are left out, or have their email / mobile
 * left blank, according to what they opted out of — whatever their status.
 *
 * ALL with no baskets selected means every client on file, basket or not — including anyone whose
 * basket has since closed, or who dropped out of a later subscription file (their client record
 * stays even after their basket link is replaced). Asked for by the user directly.
 */
export async function buildSubscriberExportWorkbook(
  portfolioCodes: PortfolioCode[],
  statusFilters: SubscriberStatusFilter[],
): Promise<Buffer> {
  // ALL already holds every status, so it wins over anything picked with it.
  const all = statusFilters.includes("ALL");
  const everyClient = all && portfolioCodes.length === 0;
  const conditions = everyClient ? [] : [inArray(clientPortfolios.portfolioCode, portfolioCodes)];
  if (!all) conditions.push(inArray(clientPortfolios.subscriptionStatus, rawStatusesFor(statusFilters)));

  const rows = await db
    .select({
      firstName: clients.firstName,
      email: clients.email,
      phone: clients.phone,
      pan: clients.pan,
      status: clientPortfolios.subscriptionStatus,
    })
    .from(clients)
    // Left join only for "every client": keeps clients with no basket link at all.
    [everyClient ? "leftJoin" : "innerJoin"](clientPortfolios, eq(clients.id, clientPortfolios.clientId))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(clients.firstName);

  // Dedupe by person: PAN when we have one (the same person can be on file under more than one
  // email — 314 duplicates in the 05-11-2026 file), otherwise email. Also covers the same person
  // appearing in several selected baskets. When a person has several rows, an active-status row
  // wins, so their kept email/phone is the one they're actually subscribed under.
  const byPerson = new Map<string, (typeof rows)[number]>();
  const optOutByPerson = await loadOptOutByPerson();
  for (const r of rows) {
    const key = personKey(r);
    const kept = byPerson.get(key);
    if (!kept || (!ACTIVE_CYCLE_STATUSES.has(kept.status ?? "") && ACTIVE_CYCLE_STATUSES.has(r.status ?? ""))) {
      byPerson.set(key, r);
    }
  }
  const sheetRows = [...byPerson.entries()]
    // Suppression list: opted out of both -> left out; of email -> no email; of WhatsApp -> no mobile.
    // Whatever their status. Someone left with neither an email nor a mobile is left out too.
    .flatMap(([key, r]) => {
      const optOut = optOutByPerson.get(key);
      if (optOut === "BOTH") return [];
      const email = optOut === "EMAIL" ? "" : r.email ?? "";
      const phone = optOut === "WHATSAPP" ? "" : r.phone ?? "";
      if (optOut && !email && !phone) return [];
      return [{ ...r, email, phone }];
    })
    // Re-applied here (not just at import) so names stored by uploads from before the
    // single-letter rule existed still come out as "Investor" without needing a re-upload.
    .map((r) => ({
      "First Name": toGreetingFirstName(r.firstName),
      Email: r.email,
      Phone: r.phone,
    }))
    .sort((a, b) => a["First Name"].localeCompare(b["First Name"]));

  const workbook = XLSX.utils.book_new();
  const worksheet = XLSX.utils.json_to_sheet(sheetRows, {
    header: ["First Name", "Email", "Phone"],
  });
  XLSX.utils.book_append_sheet(workbook, worksheet, "Subscribers");

  return XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }) as Buffer;
}
