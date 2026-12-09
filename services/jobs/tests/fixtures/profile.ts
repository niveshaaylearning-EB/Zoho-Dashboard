// A made-up candidate for the matching tests: realistic skills and industries, fictional person.
import type { WorkHistoryItem } from "@/db/schema";
import { DEFAULT_NOTIFICATION_PREFS, DEFAULT_WEIGHTS } from "@/lib/defaults-data";

export const TEST_PROFILE = {
  fullName: "Asha Rao",
  headline: "Financial Operations & Wealth Management Team Leader",
  experienceYears: 6,
  education: "MBA (Finance)",
  summary:
    "Fintech operations and investment research professional: client onboarding, MIS reporting, process improvement and research support.",
  workHistory: [
    {
      title: "Team Leader – Wealth Department",
      company: "Example Capital",
      highlights: [],
    },
    {
      title: "Team Leader – Wealth Management",
      company: "Sample Securities",
      highlights: [],
    },
    {
      title: "Equity Dealer",
      company: "Demo Wealth",
      highlights: [],
    },
  ] satisfies WorkHistoryItem[],
  skills: [
    "Financial Operations Management",
    "Wealth Management Operations",
    "Equity & Derivatives Trading",
    "Mutual Fund and PMS Operations",
    "Client Relationship Management",
    "Customer Support Management",
    "CRM Management",
    "Salesforce Marketing Cloud (SFMC)",
    "Zoho CRM",
    "Zoho Marketing Automation",
    "Team Leadership",
    "MIS & Reporting",
    "KYC and AML Compliance",
    "Client Onboarding",
    "Business Development Support",
    "Sales Operations",
    "Process Improvement",
    "Financial Product Sales",
    "Operational Reporting",
    "Excel and Microsoft Office",
  ],
  certifications: ["NISM Series VA"],
  industries: ["Financial Services", "Wealth Management", "Stock Broking", "Equity Markets"],
  noticePeriod: "",
  openToRelocation: false,
};

export const TEST_PREFERENCES = {
  minMonthlySalary: 50000,
  idealMonthlyMin: 70000,
  idealMonthlyMax: 90000,
  preferredLpaMin: 10,
  preferredLpaMax: 14,
  highPayingLpa: 14,
  experienceMin: 5,
  experienceMax: 10,
  employmentTypes: ["full-time"],
  workModes: ["remote", "hybrid", "office"],
  preferredLocations: ["Surat", "Ahmedabad", "Mumbai"],
  additionalLocations: ["Bengaluru", "Pune", "Hyderabad", "Delhi NCR"],
  industries: ["Finance", "Fintech", "Wealth Management"],
  remoteAllIndia: true,
  internationalRemote: true,
  minScoreToKeep: 35,
  scoringWeights: DEFAULT_WEIGHTS,
  notificationPrefs: DEFAULT_NOTIFICATION_PREFS,
};
