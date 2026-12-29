import * as XLSX from "xlsx";
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { db, clients, clientPortfolios } from "@crm/db";
import { PORTFOLIOS, type PortfolioCode } from "@crm/shared";
import { ACTIVE_CYCLE_STATUSES } from "../config/smallcaseNameMap.js";
import { toGreetingFirstName } from "./audienceFileImportService.js";
import { loadOptOutByPerson, personKey, rawStatusesFor, type SubscriberStatusFilter } from "./subscriberExportService.js";

const DAY_MS = 86_400_000;
const isLeap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
/** Excel's day number for a YYYY-MM-DD date (day 25569 is 1970-01-01). */
const excelDay = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / DAY_MS + 25569;

/**
 * Every birthday ("MM-DD") that falls in from..to (YYYY-MM-DD, both included; at most a year
 * apart), with the date it falls on in that range. Someone born on 29 February has their birthday
 * on 28 February in a year without one.
 */
export function birthdaysInRange(from: string, to: string): Map<string, string> {
  const days = new Map<string, string>();
  const end = Date.parse(`${to}T00:00:00Z`);
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= end; t += DAY_MS) {
    const iso = new Date(t).toISOString().slice(0, 10);
    if (!days.has(iso.slice(5))) days.set(iso.slice(5), iso);
  }
  const feb28 = days.get("02-28");
  if (!days.has("02-29") && feb28 && !isLeap(Number(feb28.slice(0, 4)))) days.set("02-29", feb28);
  return days;
}

/** True once at least one client has a date of birth on file (it comes with the subscription file). */
export async function anyDobOnFile(): Promise<boolean> {
  const [row] = await db.select({ id: clients.id }).from(clients).where(isNotNull(clients.dob)).limit(1);
  return Boolean(row);
}

/**
 * Builds an .xlsx of clients whose birthday falls between `from` and `to` (the birth year is
 * ignored), for the picked baskets and statuses: the same choices, the same one-row-per-person
 * dedupe (PAN, otherwise email; an active record's contact details win) and the same suppression
 * list rules as the subscriber export. Each basket that matched gets its own column (Basket 1,
 * Basket 2, ...), so the file can be filtered by basket — asked for by the user, 2026-12-28.
 *
 * Returns null when nobody matches.
 */
export async function buildBirthdayExportWorkbook(
  from: string,
  to: string,
  portfolioCodes: PortfolioCode[],
  statusFilters: SubscriberStatusFilter[],
): Promise<{ buffer: Buffer; count: number } | null> {
  const birthdays = birthdaysInRange(from, to);
  const all = statusFilters.includes("ALL");
  const everyClient = all && portfolioCodes.length === 0;
  const conditions = [isNotNull(clients.dob), inArray(sql`to_char(${clients.dob}, 'MM-DD')`, [...birthdays.keys()])];
  if (!everyClient) conditions.push(inArray(clientPortfolios.portfolioCode, portfolioCodes));
  if (!all) conditions.push(inArray(clientPortfolios.subscriptionStatus, rawStatusesFor(statusFilters)));

  const rows = await db
    .select({
      firstName: clients.firstName,
      email: clients.email,
      phone: clients.phone,
      pan: clients.pan,
      dob: clients.dob,
      portfolioCode: clientPortfolios.portfolioCode,
      status: clientPortfolios.subscriptionStatus,
    })
    .from(clients)
    // Left join only for "every client": keeps clients with no basket link at all.
    [everyClient ? "leftJoin" : "innerJoin"](clientPortfolios, eq(clients.id, clientPortfolios.clientId))
    .where(and(...conditions));

  type Person = { firstName: string; email: string; phone: string; dob: string; active: boolean; baskets: Set<string> };
  const byPerson = new Map<string, Person>();
  for (const r of rows) {
    const key = personKey(r);
    const active = ACTIVE_CYCLE_STATUSES.has(r.status ?? "");
    let person = byPerson.get(key);
    if (!person || (!person.active && active)) {
      person = { firstName: r.firstName, email: r.email ?? "", phone: r.phone ?? "", dob: r.dob!, active, baskets: person?.baskets ?? new Set() };
      byPerson.set(key, person);
    }
    if (r.portfolioCode) person.baskets.add(r.portfolioCode);
  }

  // Suppression list: opted out of both -> left out; of email -> no email; of WhatsApp -> no mobile.
  // Someone left with neither an email nor a mobile is left out too.
  const optOutByPerson = await loadOptOutByPerson();
  const people = [...byPerson.entries()].flatMap(([key, p]) => {
    const optOut = optOutByPerson.get(key);
    if (optOut === "BOTH") return [];
    const email = optOut === "EMAIL" ? "" : p.email;
    const phone = optOut === "WHATSAPP" ? "" : p.phone;
    if (optOut && !email && !phone) return [];
    const birthday = birthdays.get(p.dob.slice(5))!;
    // Baskets in the dashboard's usual order.
    const baskets = PORTFOLIOS.filter((b) => p.baskets.has(b.code)).map((b) => b.name);
    return [{ firstName: toGreetingFirstName(p.firstName), email, phone, dob: p.dob, birthday, baskets }];
  });
  if (people.length === 0) return null;
  // In birthday order through the range, then by name.
  people.sort((a, b) => a.birthday.localeCompare(b.birthday) || a.firstName.localeCompare(b.firstName));

  const basketColumns = Math.max(1, ...people.map((p) => p.baskets.length));
  const header = ["First Name", "Email", "Phone", "Date of Birth", "Birthday", ...Array.from({ length: basketColumns }, (_, i) => `Basket ${i + 1}`)];
  const sheet = XLSX.utils.aoa_to_sheet([
    header,
    ...people.map((p) => [
      p.firstName,
      p.email,
      p.phone,
      excelDay(p.dob),
      excelDay(p.birthday),
      ...Array.from({ length: basketColumns }, (_, i) => p.baskets[i] ?? null),
    ]),
  ]);
  // Real dates (so Excel sorts and filters them as dates), shown as DD-MM-YYYY.
  for (let row = 1; row <= people.length; row++) {
    for (const col of [3, 4]) sheet[XLSX.utils.encode_cell({ r: row, c: col })].z = "dd-mm-yyyy";
  }
  sheet["!autofilter"] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: people.length, c: header.length - 1 } }) };
  sheet["!cols"] = header.map((h) => ({ wch: h === "Email" ? 32 : h.startsWith("Basket") ? 18 : 14 }));

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, "Birthdays");
  return { buffer: XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }) as Buffer, count: people.length };
}
