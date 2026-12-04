import type { NotificationPrefs, ScoringWeights, WorkHistoryItem } from "@/db/schema";

/**
 * Default configuration loaded into the database on first start.
 * Everything here is editable from Settings: nothing is read from this file after seeding.
 * This is configuration (your profile and search intent), not job data.
 */

export const DEFAULT_PROFILE = {
  fullName: "",
  headline: "Financial Operations & Wealth Management Team Leader",
  experienceYears: 6,
  education: "Bachelor of Computer Applications (BCA)",
  summary:
    "6+ years in financial services across equity dealing, wealth management and broking operations. Led wealth-management teams, managed client servicing, onboarding, KYC/AML compliance, CRM and marketing automation (Salesforce Marketing Cloud, Zoho), and MIS reporting.",
  workHistory: [
    {
      title: "Team Leader – Wealth Department",
      company: "Jainam Broking Pvt. Ltd.",
      highlights: [],
    },
    {
      title: "Team Leader – Wealth Management",
      company: "N2 Markets",
      highlights: [],
    },
    {
      title: "Equity Dealer",
      company: "Infinity Financial Services",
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
  certifications: ["NISM AML/KYC and Customer Due Diligence", "NISM Series XXV-A"],
  industries: ["Financial Services", "Wealth Management", "Stock Broking", "Equity Markets"],
  noticePeriod: "",
  openToRelocation: false,
};

export const DEFAULT_WEIGHTS: ScoringWeights = {
  experience: 25,
  skills: 25,
  industry: 15,
  responsibilities: 15,
  salary: 10,
  location: 10,
};

export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefs = {
  dashboard: true,
  email: false,
  telegram: false,
  whatsapp: false,
  highMatchThreshold: 85,
  highSalaryLpa: 15,
  notifyRemote: true,
  notifyPreferredCompany: true,
  notifyFollowUps: true,
  notifyInterviews: true,
  interviewLeadHours: 24,
};

export const DEFAULT_PREFERENCES = {
  minMonthlySalary: 60000,
  idealMonthlyMin: 80000,
  idealMonthlyMax: 100000,
  preferredLpaMin: 12,
  preferredLpaMax: 15,
  highPayingLpa: 15,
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

export const DEFAULT_CATEGORIES: { key: string; name: string; titles: string[]; minLpa?: number }[] = [
  {
    key: "financial_ops",
    name: "Financial Operations",
    titles: [
      "Finance Operations Manager",
      "Financial Operations Lead",
      "Operations Manager – Financial Services",
      "Investment Operations Manager",
      "Wealth Operations Manager",
      "Broking Operations Manager",
      "Capital Markets Operations Manager",
      "Equity Operations Manager",
      "Trading Operations Manager",
      "Mutual Fund Operations Manager",
      "PMS Operations Manager",
      "AIF Operations Manager",
      "Middle Office Operations",
      "Back Office Operations Manager",
      "Business Operations Manager",
    ],
  },
  {
    key: "wealth",
    name: "Wealth Management & Investment",
    titles: [
      "Wealth Management Team Leader",
      "Wealth Management Operations Lead",
      "Client Servicing Manager",
      "Investment Relationship Manager",
      "Portfolio Operations Manager",
      "Client Relationship Manager",
      "Wealth Management Manager",
      "Investment Operations Lead",
      "RM Operations Manager",
    ],
  },
  {
    key: "customer_success",
    name: "Customer Support & Customer Success",
    titles: [
      "Customer Success Manager",
      "Customer Support Manager",
      "Client Experience Manager",
      "Customer Operations Manager",
      "Customer Service Team Leader",
      "Head of Customer Support",
      "Client Servicing Team Leader",
      "Customer Experience Operations Lead",
    ],
  },
  {
    key: "crm_sales_ops",
    name: "CRM & Sales Operations",
    titles: [
      "CRM Operations Manager",
      "CRM Manager",
      "Sales Operations Manager",
      "Revenue Operations Manager",
      "Salesforce Operations Specialist",
      "Zoho CRM Manager",
      "Marketing Operations Manager",
      "Business Process Manager",
      "Sales Support Manager",
    ],
  },
  {
    key: "general_ops",
    name: "General Operations",
    titles: [
      "Operations Team Leader",
      "Operations Manager",
      "Senior Operations Executive",
      "Process Manager",
      "Service Delivery Manager",
      "Operations Lead",
      "Assistant Manager – Operations",
      "Deputy Manager – Operations",
      "Business Process Lead",
    ],
  },
  {
    key: "high_paying",
    name: "Higher-Paying Opportunities (₹15 LPA+)",
    minLpa: 15,
    titles: [
      "Associate Director – Operations",
      "Senior Manager – Operations",
      "Regional Operations Manager",
      "Head of Operations",
      "AVP – Operations",
      "VP – Operations",
      "Senior Manager – Wealth Management",
      "Senior Manager – Customer Experience",
    ],
  },
];

/**
 * Target employers. Websites are the companies' public home pages. Where a company publishes a public job-board
 * API, the board is preset and monitored; each was checked (2 Dec 2026) to return that company's own postings. The
 * others carry a dated note saying why the app cannot read their openings. Not preset on purpose: greenhouse "yes"
 * belongs to a US company, not Yes Bank. Lever "paytm" is Paytm's group board, so it is monitored as the company
 * "Paytm" rather than as Paytm Money.
 */
/**
 * Bump when DEFAULT_COMPANIES gains companies or careers sources that existing installs should receive once
 * (ensureDefaults applies each revision a single time and never re-adds a company you deleted).
 *  1 — original Indian target list.
 *  2 — careers sources checked 2 Dec 2026: Kotak via Oracle Recruiting Cloud, Paytm's group board (Paytm Money roles),
 *      careers links and "why not monitored" notes for the rest; international product companies hiring in India or
 *      remotely open to India.
 */
export const DEFAULTS_REVISION = 2;

export type DefaultCompany = {
  name: string;
  industry: string;
  website: string;
  careersUrl?: string;
  atsType?: string;
  atsSlug?: string;
  isMonitored?: boolean;
  /** Seeded as a preferred employer (default true for the original target list). */
  isPreferred?: boolean;
  /** Hires worldwide: only roles in India or remote roles open to India are kept. */
  isInternational?: boolean;
  notes?: string;
  /** The defaults revision that added this company (1 when omitted). */
  since?: number;
};

const CHECKED = "Checked 2 Dec 2026:";
const NO_FEED = "has no public job feed and loads its openings with JavaScript, so the app cannot read them. Open the careers link yourself, or import an opening by its link (Sources → Import).";
const BLOCKED = "blocks automated access in its robots.txt, so the app does not read it. Open the careers pages yourself, or import an opening by its link (Sources → Import).";
const NO_DATA = "publishes no machine-readable job data, so the app cannot read it. Open the careers link yourself, or import an opening by its link (Sources → Import).";

export const DEFAULT_COMPANIES: DefaultCompany[] = [
  { name: "HDFC Bank", industry: "Banking", website: "https://www.hdfcbank.com", careersUrl: "https://www.hdfc.bank.in/careers", notes: `${CHECKED} openings are on RippleHire (hdfcbank.ripplehire.com), which ${NO_FEED}` },
  { name: "ICICI Bank", industry: "Banking", website: "https://www.icicibank.com", notes: `${CHECKED} icicibank.com ${BLOCKED}` },
  { name: "Axis Bank", industry: "Banking", website: "https://www.axisbank.com", careersUrl: "https://www.axis.bank.in/careers", notes: `${CHECKED} openings are on RippleHire (axisbank.ripplehire.com), which ${NO_FEED}` },
  {
    name: "Kotak Mahindra Bank",
    industry: "Banking",
    website: "https://www.kotak.com",
    careersUrl: "https://hcbt.fa.em2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX",
    atsType: "oracle",
    isMonitored: true,
    notes: `${CHECKED} monitored through the public API of its Oracle Recruiting Cloud career site. It lists thousands of roles, so each scan reads the newest 400 postings plus searches for a few of your target titles.`,
  },
  { name: "Yes Bank", industry: "Banking", website: "https://www.yesbank.in", notes: `${CHECKED} yesbank.in did not answer automated requests (timed out).` },
  { name: "IndusInd Bank", industry: "Banking", website: "https://www.indusind.com", careersUrl: "https://app1100.workline.hr/careers/", notes: `${CHECKED} openings are on Workline (app1100.workline.hr), which ${BLOCKED}` },
  { name: "Bajaj Finance", industry: "NBFC", website: "https://www.bajajfinserv.in", notes: `${CHECKED} bajajfinserv.in refuses automated requests (HTTP 403).` },
  { name: "Tata Capital", industry: "NBFC", website: "https://www.tatacapital.com", careersUrl: "https://www.tatacapital.com/careers.html", notes: `${CHECKED} openings are on PeopleStrong, which ${NO_FEED}` },
  { name: "Aditya Birla Capital", industry: "Financial Services", website: "https://www.adityabirlacapital.com", careersUrl: "https://www.adityabirlacapital.com/careers", notes: `${CHECKED} openings are on PeopleStrong, which ${NO_FEED}` },
  { name: "Motilal Oswal", industry: "Stock Broking & Wealth", website: "https://www.motilaloswal.com", careersUrl: "https://www.motilaloswal.com/careers", notes: `${CHECKED} the careers page ${NO_DATA}` },
  { name: "Angel One", industry: "Stock Broking", website: "https://www.angelone.in", notes: `${CHECKED} angelone.in ${BLOCKED}` },
  { name: "Zerodha", industry: "Stock Broking", website: "https://zerodha.com", careersUrl: "https://careers.zerodha.com/", notes: `${CHECKED} the careers page ${NO_DATA}` },
  { name: "Groww", industry: "Fintech", website: "https://groww.in", atsType: "greenhouse", atsSlug: "groww", isMonitored: true },
  { name: "Upstox", industry: "Stock Broking", website: "https://upstox.com", atsType: "smartrecruiters", atsSlug: "upstox", isMonitored: true },
  { name: "5paisa", industry: "Stock Broking", website: "https://www.5paisa.com", careersUrl: "https://www.5paisa.com/careers", notes: `${CHECKED} the careers page ${NO_DATA}` },
  { name: "Dhan", industry: "Stock Broking", website: "https://dhan.co", careersUrl: "https://dhan.co/career/", notes: `${CHECKED} openings are on Keka (raise.keka.com), which ${BLOCKED}` },
  { name: "Smallcase", industry: "Fintech", website: "https://www.smallcase.com", careersUrl: "https://jobs.pyjamahr.com/smallcase", notes: `${CHECKED} openings are on PyjamaHR, which ${NO_FEED}` },
  { name: "Nuvama", industry: "Wealth Management", website: "https://www.nuvama.com", notes: `${CHECKED} nuvama.com refuses automated requests (HTTP 403).` },
  { name: "360 ONE", industry: "Wealth Management", website: "https://www.360.one", notes: `${CHECKED} no careers page found at the usual addresses on 360.one.` },
  { name: "ICICI Securities", industry: "Stock Broking", website: "https://www.icicisecurities.com", careersUrl: "https://www.icicisecurities.com/careers", notes: `${CHECKED} the careers page ${NO_DATA}` },
  { name: "HDFC Securities", industry: "Stock Broking", website: "https://www.hdfcsec.com", notes: `${CHECKED} hdfcsec.com ${BLOCKED}` },
  { name: "JM Financial", industry: "Financial Services", website: "https://www.jmfl.com", careersUrl: "https://www.jmfl.com/careers/career-space", notes: `${CHECKED} the careers pages ${NO_DATA}` },
  { name: "CDSL", industry: "Market Infrastructure", website: "https://www.cdslindia.com", notes: `${CHECKED} no careers page found at the usual addresses on cdslindia.com.` },
  { name: "NSDL", industry: "Market Infrastructure", website: "https://nsdl.co.in", notes: `${CHECKED} nsdl.co.in could not be reached by automated requests.` },
  { name: "CAMS", industry: "Registrar & Transfer Agent", website: "https://www.camsonline.com", careersUrl: "https://www.camsonline.com/careers", notes: `${CHECKED} the careers page ${NO_DATA}` },
  { name: "KFin Technologies", industry: "Registrar & Transfer Agent", website: "https://www.kfintech.com", careersUrl: "https://careers.kfintech.com/", notes: `${CHECKED} openings are on PeopleStrong, which ${NO_FEED}` },
  {
    name: "Paytm Money",
    industry: "Fintech",
    website: "https://www.paytmmoney.com",
    careersUrl: "https://jobs.lever.co/paytm",
    notes: `${CHECKED} Paytm Money's roles (risk, operations, relationship management, support) are posted on Paytm's group board, which is monitored under the company "Paytm".`,
  },
  { name: "PhonePe", industry: "Fintech", website: "https://www.phonepe.com", careersUrl: "https://www.phonepe.com/careers/job-openings/", notes: `${CHECKED} the openings page ${NO_FEED}` },
  { name: "Policybazaar", industry: "Insurtech", website: "https://www.policybazaar.com", notes: `${CHECKED} policybazaar.com did not answer automated requests (timed out).` },

  // ---- Revision 2: Paytm's group board, and international product companies with roles open to India ----
  {
    name: "Paytm",
    industry: "Fintech (payments; broking via Paytm Money)",
    website: "https://paytm.com",
    careersUrl: "https://jobs.lever.co/paytm",
    atsType: "lever",
    atsSlug: "paytm",
    isMonitored: true,
    isPreferred: false,
    notes: "Group job board (Lever). Includes Paytm Money roles.",
    since: 2,
  },
  ...(
    [
      ["Canonical", "Software (Ubuntu, open source)", "https://canonical.com", "greenhouse", "canonical", "Remote-first: most roles are home-based worldwide."],
      ["Supabase", "Software (developer platform)", "https://supabase.com", "ashby", "supabase", "Remote-first: most roles are open globally."],
      ["GitLab", "Software (DevSecOps platform)", "https://about.gitlab.com", "greenhouse", "gitlab", "All-remote; many roles list India."],
      ["Twilio", "Software (cloud communications)", "https://www.twilio.com", "greenhouse", "twilio", "Remote-first; roles listed as Remote – India."],
      ["Elastic", "Software (search & observability)", "https://www.elastic.co", "greenhouse", "elastic", "Distributed; India roles listed."],
      ["Freshworks", "Software (SaaS)", "https://www.freshworks.com", "smartrecruiters", "freshworks", "Roles in Chennai, Bengaluru and Hyderabad."],
      ["Stripe", "Fintech (payments)", "https://stripe.com", "greenhouse", "stripe", "Operations roles in Bengaluru."],
      ["Payoneer", "Fintech (cross-border payments)", "https://www.payoneer.com", "greenhouse", "payoneer", "Roles in Bengaluru and Gurugram."],
      ["Wise", "Fintech (international money transfer)", "https://wise.com", "smartrecruiters", "wise", "KYC and financial-crime operations roles in Hyderabad."],
      ["Nium", "Fintech (payments infrastructure)", "https://www.nium.com", "lever", "nium", "Operations roles in Mumbai, Bengaluru and Chennai."],
      ["Coinbase", "Crypto exchange (digital assets)", "https://www.coinbase.com", "greenhouse", "coinbase", "Roles in Hyderabad and remote India."],
      ["OKX", "Crypto exchange (digital assets)", "https://www.okx.com", "greenhouse", "okx", "Some roles are remote across APAC."],
      ["Crypto.com", "Crypto exchange (digital assets)", "https://crypto.com", "lever", "crypto", "Exchange operations roles in Bengaluru."],
    ] as const
  ).map(
    ([name, industry, website, atsType, atsSlug, notes]): DefaultCompany => ({
      name,
      industry,
      website,
      atsType,
      atsSlug,
      isMonitored: true,
      isPreferred: false,
      isInternational: true,
      notes: `International product company. ${notes} Only its roles in India, or remote roles open to applicants in India, are kept.`,
      since: 2,
    }),
  ),
];

export const RESUME_TRACKS = [
  { key: "finance_ops", label: "Finance Operations" },
  { key: "wealth", label: "Wealth Management" },
  { key: "customer_support", label: "Customer Support" },
  { key: "business_ops", label: "Business Operations" },
  { key: "crm_sales_ops", label: "CRM & Sales Operations" },
  { key: "general", label: "General" },
] as const;

export const APPLICATION_STAGES = [
  { key: "interested", label: "Interested" },
  { key: "shortlisted", label: "Shortlisted" },
  { key: "resume_prepared", label: "Resume Prepared" },
  { key: "applied", label: "Applied" },
  { key: "recruiter_contacted", label: "Recruiter Contacted" },
  { key: "hr_screening", label: "HR Screening" },
  { key: "first_interview", label: "First Interview" },
  { key: "managerial_interview", label: "Technical/Managerial Interview" },
  { key: "final_interview", label: "Final Interview" },
  { key: "offer", label: "Offer Received" },
  { key: "rejected", label: "Rejected" },
  { key: "on_hold", label: "On Hold" },
] as const;

export type StageKey = (typeof APPLICATION_STAGES)[number]["key"];

export const STAGE_ORDER: Record<string, number> = Object.fromEntries(
  APPLICATION_STAGES.map((s, i) => [s.key, i]),
);

/** Stages at or beyond "applied" (excluding rejected/on hold) count as submitted applications. */
export const SUBMITTED_STAGES = [
  "applied",
  "recruiter_contacted",
  "hr_screening",
  "first_interview",
  "managerial_interview",
  "final_interview",
  "offer",
];
export const INTERVIEW_STAGES = ["first_interview", "managerial_interview", "final_interview"];
