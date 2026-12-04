"use server";

import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { requireAuth } from "@/lib/auth";
import { fail, optNum, optStr, str, type ActionResult } from "@/lib/action-result";
import { normalizeCompany } from "@/lib/parse/normalize";
import { companyBoardConfigured, fetchCompanyBoard } from "@/lib/sources/company-boards";

const ATS = new Set(["greenhouse", "lever", "ashby", "smartrecruiters", "oracle", "careerpage"]);

export async function saveCompany(formData: FormData): Promise<ActionResult<{ id: number }>> {
  await requireAuth();
  try {
    const db = await getDb();
    const id = optNum(formData.get("id"));
    const name = str(formData.get("name"));
    if (!name) return { ok: false, error: "Company name is required." };
    const atsType = optStr(formData.get("atsType"));
    if (atsType && !ATS.has(atsType)) return { ok: false, error: "Unknown careers source type." };
    const urlOk = (u: string | null) => !u || /^https?:\/\//i.test(u);
    const website = optStr(formData.get("website"));
    const careersUrl = optStr(formData.get("careersUrl"));
    if (!urlOk(website) || !urlOk(careersUrl)) return { ok: false, error: "Website and careers URL must start with http(s)://" };
    const values = {
      name,
      normalizedName: normalizeCompany(name),
      industry: optStr(formData.get("industry")),
      website,
      careersUrl,
      atsType,
      atsSlug: optStr(formData.get("atsSlug")),
      headquarters: optStr(formData.get("headquarters")),
      employeeCount: optStr(formData.get("employeeCount")),
      profile: optStr(formData.get("profile")),
      notes: optStr(formData.get("notes")),
      isPreferred: formData.get("isPreferred") === "on",
      isMonitored: formData.get("isMonitored") === "on",
      isInternational: formData.get("isInternational") === "on",
      updatedAt: new Date(),
    };
    if (values.isMonitored && !companyBoardConfigured(values)) {
      return {
        ok: false,
        error:
          values.atsType === "oracle"
            ? "For Oracle Recruiting Cloud, set the Careers URL to the career site address (…/hcmUI/CandidateExperience/en/sites/<site>)."
            : "To monitor a company, choose a careers source and fill in its board id (or careers page URL).",
      };
    }
    if (id) {
      await db.update(schema.companies).set(values).where(eq(schema.companies.id, id));
      revalidatePath(`/companies/${id}`);
      revalidatePath("/companies");
      return { ok: true, id };
    }
    const [existing] = await db.select({ id: schema.companies.id }).from(schema.companies).where(eq(schema.companies.normalizedName, values.normalizedName));
    if (existing) return { ok: false, error: "A company with this name already exists." };
    const [row] = await db.insert(schema.companies).values(values).returning({ id: schema.companies.id });
    revalidatePath("/companies");
    return { ok: true, id: row.id };
  } catch (err) {
    return fail(err);
  }
}

export async function setCompanyFlag(id: number, flag: "isPreferred" | "isMonitored", value: boolean): Promise<ActionResult> {
  await requireAuth();
  try {
    const db = await getDb();
    if (flag === "isMonitored" && value) {
      const [c] = await db.select().from(schema.companies).where(eq(schema.companies.id, id));
      if (!c || !companyBoardConfigured(c)) return { ok: false, error: "Set a careers source (ATS + board id, or a careers page) before monitoring." };
    }
    await db.update(schema.companies).set({ [flag]: value, updatedAt: new Date() }).where(eq(schema.companies.id, id));
    revalidatePath("/companies");
    revalidatePath(`/companies/${id}`);
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}

export async function deleteCompany(id: number): Promise<ActionResult> {
  await requireAuth();
  try {
    const db = await getDb();
    await db.delete(schema.companies).where(eq(schema.companies.id, id));
    revalidatePath("/companies");
    return { ok: true };
  } catch (err) {
    return fail(err);
  }
}

/** Test a careers source without saving anything: how many postings can be read? */
export async function testCompanySource(formData: FormData): Promise<ActionResult<{ message: string }>> {
  await requireAuth();
  try {
    const c = {
      id: 0,
      name: str(formData.get("name")) || "Test",
      atsType: optStr(formData.get("atsType")),
      atsSlug: optStr(formData.get("atsSlug")),
      careersUrl: optStr(formData.get("careersUrl")),
      isInternational: formData.get("isInternational") === "on",
    } as Parameters<typeof fetchCompanyBoard>[0];
    if (!companyBoardConfigured(c)) return { ok: false, error: "Choose a source type and enter the board id or careers URL." };
    // Counting postings needs only the list, not each full ad.
    const { jobs, complete } = await fetchCompanyBoard(c, { listOnly: true });
    const sample = jobs
      .slice(0, 3)
      .map((j) => j.title)
      .join("; ");
    const open = c.isInternational ? jobs.filter((j) => j.openToIndia !== false).length : null;
    return {
      ok: true,
      message:
        `Found ${jobs.length} posting(s)${!complete && c.atsType === "oracle" ? " (newest postings only)" : ""}` +
        (open != null ? `, ${open} in India or open to applicants in India` : "") +
        `${sample ? `, e.g. ${sample}` : ""}.`,
    };
  } catch (err) {
    return fail(err);
  }
}
