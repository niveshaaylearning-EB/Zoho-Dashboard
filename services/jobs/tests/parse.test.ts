import { describe, expect, it } from "vitest";
import { parseSalary, formatLpa, salaryBand, estimateMonthlyInHand } from "@/lib/parse/salary";
import { parseExperience, detectWorkMode, parseLocation, detectSeniority, extractResponsibilities } from "@/lib/parse/job-fields";
import { jobFingerprint, normalizeTitle, canonicalUrl, htmlToText, parseRelativeDate } from "@/lib/parse/normalize";

describe("parseSalary", () => {
  const cases: [string, number | null, number | null][] = [
    ["₹8,00,000 - ₹12,00,000 a year", 8, 12],
    ["8-12 Lacs P.A.", 8, 12],
    ["12 LPA", 12, 12],
    ["15-20 LPA", 15, 20],
    ["₹10L – ₹15L", 10, 15],
    ["₹60,000 - ₹80,000 a month", 7.2, 9.6],
    ["INR 1.2 Cr", 120, 120],
    ["Up to 15 LPA", null, 15],
    ["Not disclosed", null, null],
    ["Competitive", null, null],
    ["$120,000 a year", null, null],
    ["5-8 years", null, null],
  ];
  for (const [input, min, max] of cases) {
    it(input, () => {
      const p = parseSalary(input);
      expect(p.minLpa).toBe(min);
      expect(p.maxLpa).toBe(max);
    });
  }
  it("formats", () => {
    expect(formatLpa(8, 12)).toBe("₹8–12 LPA");
    expect(formatLpa(null, 15)).toBe("Up to ₹15 LPA");
    expect(formatLpa(null, null)).toBe("Not disclosed");
  });
  it("bands", () => {
    expect(salaryBand(5)).toBe("lt6");
    expect(salaryBand(12)).toBe("12-15");
    expect(salaryBand(30)).toBe("25+");
    expect(salaryBand(null)).toBe("undisclosed");
  });
  it("in-hand estimate is below gross and tax-free up to rebate limit", () => {
    const low = estimateMonthlyInHand(10);
    expect(low.annualTax).toBe(0);
    expect(low.monthly).toBeLessThan((10 * 1e5) / 12);
    const high = estimateMonthlyInHand(25);
    expect(high.annualTax).toBeGreaterThan(0);
  });
});

describe("parseExperience", () => {
  it.each([
    ["5-10 years", 5, 10],
    ["5 to 8 yrs of experience", 5, 8],
    ["Minimum 6 years in operations", 6, null],
    ["7+ years", 7, null],
    ["8 years of relevant experience", 8, null],
    ["No experience mentioned", null, null],
  ])("%s", (t, min, max) => {
    expect(parseExperience(t)).toEqual({ min, max });
  });
});

describe("job fields", () => {
  it("work mode", () => {
    expect(detectWorkMode("Mumbai (Hybrid)")).toBe("hybrid");
    expect(detectWorkMode("Remote, India")).toBe("remote");
    expect(detectWorkMode("Work from office - Pune")).toBe("office");
    expect(detectWorkMode("Surat")).toBe("unknown");
  });
  it("location", () => {
    expect(parseLocation("Gurugram, Haryana").city).toBe("Delhi NCR");
    expect(parseLocation("Bangalore Urban").city).toBe("Bengaluru");
    expect(parseLocation("Navi Mumbai, Maharashtra").city).toBe("Mumbai");
    expect(parseLocation("London, United Kingdom").isIndia).toBe(false);
    expect(parseLocation("India").isIndia).toBe(true);
  });
  it("seniority", () => {
    expect(detectSeniority("AVP - Operations")).toBe("leadership");
    expect(detectSeniority("Senior Manager - Wealth")).toBe("senior_manager");
    expect(detectSeniority("Operations Manager")).toBe("manager");
    expect(detectSeniority("Assistant Manager - Operations")).toBe("lead");
  });
  it("responsibilities", () => {
    const r = extractResponsibilities(
      "About us\nGreat company\nKey Responsibilities:\n• Manage the wealth operations team of 10 people\n• Own MIS reporting for leadership every week\nRequirements\n• 5 years",
    );
    expect(r).toEqual(["Manage the wealth operations team of 10 people", "Own MIS reporting for leadership every week"]);
  });
});

describe("browser date inputs", () => {
  it("converts date and datetime-local values to ISO instants in the local timezone", async () => {
    const { localInputToIso } = await import("@/lib/format");
    expect(localInputToIso("")).toBeNull();
    expect(localInputToIso(null)).toBeNull();
    expect(localInputToIso("not-a-date")).toBeNull();
    expect(localInputToIso("2026-12-05T14:00")).toBe(new Date("2026-12-05T14:00").toISOString());
    expect(localInputToIso("2026-12-05")).toBe(new Date("2026-12-05T09:00").toISOString());
  });
});

describe("normalize", () => {
  it("fingerprints are stable across punctuation/suffixes", () => {
    expect(jobFingerprint("Angel One Ltd.", "Sr. Operations Mgr", "Mumbai")).toBe(jobFingerprint("Angel One Limited", "Senior Operations Manager", "mumbai"));
    expect(jobFingerprint("Groww", "Operations Manager", "Bengaluru")).not.toBe(jobFingerprint("Groww", "Operations Manager", "Mumbai"));
  });
  it("titles", () => expect(normalizeTitle("Asst. Manager – Ops (Remote)")).toBe("assistant manager operations"));
  it("strips tracking params", () => expect(canonicalUrl("https://x.com/job/1?utm_source=a&id=2#top")).toBe("https://x.com/job/1?id=2"));
  it("html", () => expect(htmlToText("&lt;p&gt;Hello&lt;/p&gt;&lt;ul&gt;&lt;li&gt;One&lt;/li&gt;&lt;/ul&gt;")).toBe("Hello\n\n• One"));
  it("relative dates", () => {
    const now = new Date("2026-12-02T00:00:00Z");
    expect(parseRelativeDate("3 days ago", now)?.toISOString()).toBe("2026-11-29T00:00:00.000Z");
    expect(parseRelativeDate("30+ days ago", now)).not.toBeNull();
  });
});
