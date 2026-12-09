import { describe, expect, it } from "vitest";
import { ruleMatch, weightedScore, labelFor, classifyCategory } from "@/lib/matching/rules";
import { DEFAULT_CATEGORIES } from "@/lib/defaults-data";
import { TEST_PREFERENCES as DEFAULT_PREFERENCES, TEST_PROFILE as DEFAULT_PROFILE } from "./fixtures/profile";

const profile = { ...DEFAULT_PROFILE };
const prefs = { ...DEFAULT_PREFERENCES };
const cats = DEFAULT_CATEGORIES;

const base = {
  companyName: "Example Broking",
  description: "",
  workMode: "unknown",
  city: null as string | null,
};

describe("rule matching", () => {
  it("scores a strong wealth-ops role highly", () => {
    const m = ruleMatch(
      {
        ...base,
        title: "Wealth Operations Manager",
        description:
          "Stock broking firm. Manage wealth operations team, KYC/AML compliance, client onboarding, MIS reporting, mutual fund and PMS operations, CRM (Salesforce). 5-8 years experience.",
        city: "Mumbai",
        workMode: "hybrid",
        experienceMin: 5,
        experienceMax: 8,
        salaryMinLpa: 12,
        salaryMaxLpa: 16,
        salaryType: "advertised",
      },
      profile,
      prefs,
      cats,
    );
    expect(m.score).toBeGreaterThanOrEqual(80);
    expect(m.categoryKey).toBe("high_paying");
    expect(m.qualificationFit).toBe("good_fit");
  });

  it("never puts a job in the ₹15 LPA+ category on an aggregator-estimated salary", () => {
    const job = {
      ...base,
      title: "Wealth Operations Manager",
      description: "Stock broking firm. Wealth operations, KYC/AML, client onboarding. 5-8 years experience.",
      salaryMinLpa: 16,
      salaryMaxLpa: 20,
    };
    expect(ruleMatch({ ...job, salaryType: "advertised" }, profile, prefs, cats).categoryKey).toBe("high_paying");
    expect(ruleMatch({ ...job, salaryType: "estimated" }, profile, prefs, cats).categoryKey).not.toBe("high_paying");
  });

  it("caps off-profile roles", () => {
    const m = ruleMatch({ ...base, title: "Senior Software Engineer", description: "React, Node.js, fintech" }, profile, prefs, cats);
    expect(m.score).toBeLessThanOrEqual(30);
    expect(m.recommendation).toBe("skip");
  });

  it("flags experience gap for leadership roles", () => {
    const m = ruleMatch(
      { ...base, title: "VP - Operations", description: "Bank. 15+ years experience.", experienceMin: 15, seniority: "leadership" },
      profile,
      prefs,
      cats,
    );
    expect(m.qualificationFit).toBe("underqualified");
    expect(m.experienceGap).toMatch(/15/);
    expect(m.recommendation).not.toBe("apply");
  });

  it("weights are respected and normalized", () => {
    const fits = { experience: 1, skills: 1, industry: 0, responsibilities: 0, salary: 0, location: 0 };
    expect(weightedScore(fits, prefs.scoringWeights)).toBe(50);
    expect(weightedScore(fits, { experience: 1, skills: 1, industry: 0, responsibilities: 0, salary: 0, location: 0 })).toBe(100);
  });

  it("labels", () => {
    expect(labelFor(85)).toBe("excellent");
    expect(labelFor(70)).toBe("good");
    expect(labelFor(50)).toBe("moderate");
    expect(labelFor(49)).toBe("low");
  });

  it("classifies categories", () => {
    expect(classifyCategory("Customer Success Manager", null, cats).key).toBe("customer_success");
    expect(classifyCategory("CRM Manager", null, cats).key).toBe("crm_sales_ops");
    expect(classifyCategory("Head of Operations", 25, cats).key).toBe("high_paying");
    expect(classifyCategory("Assistant Manager - Operations", null, cats).key).toBe("general_ops");
    expect(classifyCategory("Relationship Manager", null, cats).key).toBe("wealth");
  });
});

describe("rule calibration on a fintech employer's boilerplate", () => {
  // Every posting from an investment platform describes the platform itself; that must not make unrelated roles fit.
  const about =
    "About us: we are India's leading investment platform for mutual funds, stocks, equity and F&O, serving crores of investors. " +
    "We are committed to diversity, equity and inclusion. This role reports to the Head of the department. Keep the workspace clean.";
  const job = (title: string, extra = "") => ({ ...base, companyName: "Example Invest", companyIndustry: "Fintech", city: "Bengaluru", title, description: `${extra} ${about}`, experienceMin: 2 });

  it("keeps unrelated functions low, whatever the employer does", () => {
    for (const title of ["Procurement Specialist", "Assistant Manager - Internal Audit", "Senior Manager - Underwriter (Bonds)", "Finance Content Creator", "Creative Illustrator"]) {
      const m = ruleMatch(job(title, "Own vendor contracts, audits and budgets."), profile, prefs, cats);
      expect(m.score, title).toBeLessThanOrEqual(30);
      expect(m.recommendation, title).toBe("skip");
    }
  });

  it("still ranks the genuinely relevant roles at the same employer highly", () => {
    const rm = ruleMatch(job("Relationship Manager", "Manage HNI client relationships, mutual fund and PMS portfolios, client onboarding and KYC."), profile, prefs, cats);
    const ps = ruleMatch(job("Portfolio Specialist - Wealth", "Wealth management desk: client servicing, portfolio reviews, MIS for advisors."), profile, prefs, cats);
    expect(rm.score).toBeGreaterThanOrEqual(70);
    expect(ps.score).toBeGreaterThanOrEqual(70);
    expect(rm.categoryKey).toBe("wealth");
  });

  it("does not read boilerplate as skills", async () => {
    const { skillsInText } = await import("@/lib/matching/vocab");
    const found = skillsInText("We value diversity, equity and inclusion. This role reports to the COO. Keep data clean.");
    expect(found).not.toContain("Equity & derivatives");
    expect(found).not.toContain("MIS & reporting");
    expect(found).not.toContain("Process improvement");
    expect(skillsInText("Equity dealing desk; daily MIS reports; lean process improvement.")).toEqual(
      expect.arrayContaining(["Equity & derivatives", "MIS & reporting", "Process improvement"]),
    );
  });

  it("treats a title made only of level words as unknown, not off-profile", () => {
    const m = ruleMatch(job("Senior Manager", "Lead the wealth operations team: KYC, onboarding, MIS."), profile, prefs, cats);
    expect(m.breakdown.responsibilities).toBe(0.4);
    expect(m.score).toBeGreaterThan(30);
  });
});

describe("title fit sets how high a score can go", () => {
  // A long fintech ad mentions many of the profile's skills. That alone must not make an unrelated title a match.
  const ad =
    "Fintech payments and trading platform. You will work with the operations, customer support, KYC/AML and compliance teams, " +
    "build MIS dashboards and reports, manage stakeholders and lead a team. Salesforce CRM, Excel, process improvement. 5-8 years experience.";
  const score = (title: string) =>
    ruleMatch(
      { ...base, companyName: "Example Pay", companyIndustry: "Fintech", city: "Mumbai", workMode: "hybrid", title, description: ad, experienceMin: 5, experienceMax: 8 },
      profile,
      prefs,
      cats,
    );

  it("keeps technical, security, product and audit roles off-profile even when the title names a relevant area", () => {
    for (const title of [
      "Salesforce Engineer",
      "CRM Software Engineer",
      "Zoho CRM Developer",
      "Customer Success Engineer",
      "Technical Support Engineer",
      "Security Operations Manager",
      "Product Manager, Customer Experience",
      "Internal Audit Team Lead - Loan Operations",
    ]) {
      const m = score(title);
      expect(m.breakdown.responsibilities, title).toBe(0);
      expect(m.score, title).toBeLessThanOrEqual(30);
      expect(m.reasons, title).toContain("Title is outside your target roles.");
    }
  });

  it("caps a loosely matching title at Low and a partly matching one at Moderate", () => {
    // One incidental shared word ("marketing", "business", "management"); Paytm-style "Experience : 3-5 yrs" in the
    // title is not a customer-experience role.
    for (const title of ["Product Marketing Lead - Trade", "HR Business Partner", "Growth Management - UPI Growth | Experience : 3-5 yrs"]) {
      const m = score(title);
      expect(m.score, title).toBeLessThanOrEqual(45);
      expect(m.label, title).toBe("low");
      expect(m.reasons, title).toContain("Title only loosely matches your target roles.");
    }
    // A one-word function that is only part of a target title ("Marketing Operations Manager").
    for (const title of ["Marketing Specialist", "Head of Finance"]) {
      const m = score(title);
      expect(m.score, title).toBeGreaterThan(45);
      expect(m.score, title).toBeLessThanOrEqual(69);
      expect(m.reasons, title).toContain("Title partly matches your target roles.");
    }
  });

  it("still scores the target roles highly on the same ad", () => {
    for (const title of ["Wealth Operations Manager", "Customer Success Manager", "Operations Team Lead", "KYC Operations Team Lead"]) {
      const m = score(title);
      expect(m.score, title).toBeGreaterThanOrEqual(70);
      expect(m.reasons, title).toContain("Title closely matches your target roles.");
    }
  });

  it("treats a title that asks for another language as off-profile", () => {
    for (const title of ["Customer Support Specialist - Arabic", "Customer Success Manager, Bilingual (Spanish)", "Account Manager (Japanese)", "Bilingual Support Agent"]) {
      expect(score(title).breakdown.responsibilities, title).toBe(0);
    }
    expect(score("Customer Support Team Lead - Hindi and English").breakdown.responsibilities).toBeGreaterThan(0);
    expect(score("Bilingual (Hindi/English) Customer Support Lead").breakdown.responsibilities).toBeGreaterThan(0);
  });

  it("flags a junior role as below your experience even when the ad states no maximum", async () => {
    const { detectSeniority } = await import("@/lib/parse/job-fields");
    // The seniority comes from the title, as at ingest. The default profile has 6 years.
    const at = (title: string, experienceMin: number | null, experienceMax: number | null = null) =>
      ruleMatch(
        { ...base, companyName: "Example Pay", companyIndustry: "Fintech", city: "Mumbai", workMode: "hybrid", title, description: ad, experienceMin, experienceMax, seniority: detectSeniority(title) },
        profile,
        prefs,
        cats,
      );
    const lead = at("Customer Support Team Lead", 1);
    const associate = at("Customer Support Associate", 1);
    expect(lead.qualificationFit).toBe("good_fit");
    expect(associate).toMatchObject({ qualificationFit: "overqualified", recommendation: "consider" });
    expect(associate.breakdown.experience).toBe(0.5);
    expect(associate.experienceGap).toBe("The title suggests a junior role (usually up to 4 years); you have 6.");
    expect(associate.reasons).toContain("The title suggests a junior role (usually up to 4 years); you have 6. You may be overqualified.");
    expect(associate.recommendationReason).toMatch(/^Pitched below your experience/);
    expect(associate.score).toBeLessThan(lead.score);
    expect(associate.score).toBeLessThan(85);

    // A stated range counts the same way; a stated minimum above the level's usual range is taken at its word.
    expect(at("Operations Executive", 1, 3)).toMatchObject({ qualificationFit: "overqualified", experienceGap: "The role targets up to 3 years; you have 6." });
    expect(at("Operations Analyst", 5).qualificationFit).toBe("good_fit");
    expect(at("Senior Analyst - Operations", 2).qualificationFit).toBe("good_fit"); // "senior" is not a junior level
    // With no experience stated, the junior level lowers the fit below "unknown" (0.6) instead of raising it.
    expect(at("Operations Executive", null).breakdown.experience).toBe(0.5);
    expect(at("Operations Trainee", null).breakdown.experience).toBe(0.4); // entry level: more than 3 years over
    expect(at("Operations Manager", null).breakdown.experience).toBe(1); // a manager title implies 5+ years
  });

  it("applies the same caps when scores are re-weighted", async () => {
    const { scoreFromFits } = await import("@/lib/matching/rules");
    const fits = { experience: 1, skills: 1, industry: 1, responsibilities: 0.8, salary: 1, location: 1 };
    expect(scoreFromFits(fits, prefs.scoringWeights)).toBe(97);
    expect(scoreFromFits({ ...fits, responsibilities: 0.55 }, prefs.scoringWeights)).toBe(69);
    expect(scoreFromFits({ ...fits, responsibilities: 0.37 }, prefs.scoringWeights)).toBe(45);
    expect(scoreFromFits({ ...fits, responsibilities: 0 }, prefs.scoringWeights)).toBe(30);
  });
});
