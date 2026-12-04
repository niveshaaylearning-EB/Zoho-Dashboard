/**
 * Every job source the app knows about, with an honest statement of how it can be accessed.
 *
 * access:
 *  - automated:     public, documented endpoint; no key needed.
 *  - requires_key:  official API; works once the key is set in the environment.
 *  - manual_only:   no permitted automated access (no public API, ToS forbids scraping, or login/anti-bot).
 *                   Use "Import from URL" / paste the job description, or CSV import.
 */
export type SourceDef = {
  key: string;
  name: string;
  kind: "api" | "ats" | "rss" | "careerpage" | "manual";
  access: "automated" | "requires_key" | "manual_only";
  website?: string;
  envKeys?: string[];
  notes: string;
  defaultConfig?: Record<string, unknown>;
};

export const SOURCE_DEFS: SourceDef[] = [
  // --------------------------- Aggregator APIs ---------------------------
  {
    key: "adzuna",
    name: "Adzuna (India)",
    kind: "api",
    access: "requires_key",
    website: "https://developer.adzuna.com",
    envKeys: ["ADZUNA_APP_ID", "ADZUNA_APP_KEY"],
    notes:
      "Official job search API with an India endpoint. Free developer key. Salaries flagged as 'predicted' by Adzuna are stored as Estimated, never as Advertised.",
    defaultConfig: { queriesPerScan: 12, resultsPerQuery: 50, maxDaysOld: 30 },
  },
  {
    key: "jooble",
    name: "Jooble",
    kind: "api",
    access: "requires_key",
    website: "https://jooble.org/api/about",
    envKeys: ["JOOBLE_API_KEY"],
    notes: "Official REST API (key on request). Aggregates listings from many Indian job sites with links to the original posting.",
    defaultConfig: { queriesPerScan: 10, location: "India" },
  },
  {
    key: "serpapi_google_jobs",
    name: "Google Jobs (via SerpApi)",
    kind: "api",
    access: "requires_key",
    website: "https://serpapi.com/google-jobs-api",
    envKeys: ["SERPAPI_API_KEY"],
    notes:
      "Paid API that returns Google for Jobs results. This is the permitted way to surface postings that appear on LinkedIn, Naukri, Indeed, Foundit, Glassdoor etc. Each result keeps the original apply link.",
    defaultConfig: { queriesPerScan: 8, location: "India" },
  },
  // --------------------------- Company career boards (ATS) ---------------------------
  {
    key: "company_boards",
    name: "Company career pages (monitored companies)",
    kind: "ats",
    access: "automated",
    notes:
      "Checks each monitored company. Supports the public job-board APIs of Greenhouse, Lever, Ashby and SmartRecruiters, and generic career pages that publish schema.org JobPosting data. robots.txt is respected; JavaScript-only career sites cannot be read and need manual import.",
  },
  {
    key: "rss",
    name: "RSS / Atom job feeds",
    kind: "rss",
    access: "automated",
    notes: "Add any job feed URL you are permitted to read (e.g. a portal's saved-search RSS or a Google Alerts feed).",
    defaultConfig: { feeds: [] as string[] },
  },
  // --------------------------- International remote boards ---------------------------
  // Only roles open to applicants living in India are kept (worldwide, India, or a region that includes India).
  // They run only while "International remote jobs" is on in Settings → Preferences.
  {
    key: "himalayas",
    name: "Himalayas (remote jobs)",
    kind: "api",
    access: "automated",
    website: "https://himalayas.app/api",
    notes:
      "Free public API of remote jobs, filtered to roles open to applicants in India (country=IN, worldwide roles included). Searches your target titles in rotation. Apply buttons use Himalayas' application link unchanged, as its terms require. HIMALAYAS_API_KEY is optional and only raises rate limits.",
    defaultConfig: { queriesPerScan: 8 },
  },
  {
    key: "weworkremotely",
    name: "We Work Remotely",
    kind: "rss",
    access: "automated",
    website: "https://weworkremotely.com/remote-job-rss-feed",
    notes:
      "Public RSS feeds for customer support, sales, management & finance, product and other remote roles. Kept: 'Anywhere in the World' and India or Asia listings. Dropped: listings limited to other countries, either by We Work Remotely's region ('USA Only') or by the ad's own location line ('Headquarters: Remote - USA'), which many listings imported from employers' job boards carry while being filed under 'Anywhere in the World'.",
    defaultConfig: {},
  },
  {
    key: "jobicy",
    name: "Jobicy (remote jobs)",
    kind: "api",
    access: "automated",
    website: "https://jobicy.com/jobs-rss-feed",
    notes:
      "Free public API of remote jobs (support, operations, business development, sales, finance, compliance) open worldwide or in APAC; country-specific listings that exclude India are dropped. Jobs link to Jobicy, as its terms ask.",
    defaultConfig: {},
  },
  // --------------------------- Portals without permitted automation ---------------------------
  {
    key: "linkedin",
    name: "LinkedIn Jobs",
    kind: "manual",
    access: "manual_only",
    website: "https://www.linkedin.com/jobs",
    notes: "No public job-search API; automated scraping is prohibited by LinkedIn's terms. Import postings by URL or paste. Many LinkedIn listings also appear via Google Jobs (SerpApi).",
  },
  {
    key: "naukri",
    name: "Naukri.com",
    kind: "manual",
    access: "manual_only",
    website: "https://www.naukri.com",
    notes: "No public API for job seekers; pages are protected against automated access. Use URL import / paste, or Google Jobs.",
  },
  {
    key: "indeed",
    name: "Indeed India",
    kind: "manual",
    access: "manual_only",
    website: "https://in.indeed.com",
    notes: "Indeed's job-search API is closed to new publishers. Use URL import / paste, or Google Jobs.",
  },
  {
    key: "foundit",
    name: "Foundit (Monster India)",
    kind: "manual",
    access: "manual_only",
    website: "https://www.foundit.in",
    notes: "No public API. Use URL import / paste, or Google Jobs.",
  },
  {
    key: "glassdoor",
    name: "Glassdoor",
    kind: "manual",
    access: "manual_only",
    website: "https://www.glassdoor.co.in",
    notes: "No public job API; anti-bot protected. Use URL import / paste.",
  },
  {
    key: "timesjobs",
    name: "TimesJobs",
    kind: "manual",
    access: "manual_only",
    website: "https://www.timesjobs.com",
    notes: "No documented public API. Use URL import / paste.",
  },
  {
    key: "apna",
    name: "Apna",
    kind: "manual",
    access: "manual_only",
    website: "https://apna.co",
    notes: "App-first platform without a public API. Use URL import / paste.",
  },
  {
    key: "instahyre",
    name: "Instahyre",
    kind: "manual",
    access: "manual_only",
    website: "https://www.instahyre.com",
    notes: "Login required to view matches. Use URL import / paste.",
  },
  {
    key: "cutshort",
    name: "Cutshort",
    kind: "manual",
    access: "manual_only",
    website: "https://cutshort.io",
    notes: "No public API. Use URL import / paste.",
  },
  {
    key: "wellfound",
    name: "Wellfound",
    kind: "manual",
    access: "manual_only",
    website: "https://wellfound.com",
    notes: "No public API; anti-bot protected. Use URL import / paste.",
  },
  {
    key: "iimjobs",
    name: "iimjobs",
    kind: "manual",
    access: "manual_only",
    website: "https://www.iimjobs.com",
    notes: "No public API. Use URL import / paste.",
  },
  {
    key: "hirist",
    name: "Hirist",
    kind: "manual",
    access: "manual_only",
    website: "https://www.hirist.tech",
    notes: "No public API. Use URL import / paste.",
  },
  {
    key: "manual",
    name: "Manual entry / URL import / CSV",
    kind: "manual",
    access: "automated",
    notes: "Jobs you add yourself. A source URL is always required.",
  },
];

export const SOURCE_BY_KEY = Object.fromEntries(SOURCE_DEFS.map((s) => [s.key, s]));

/** Map a URL's host to a known portal key so imported jobs are attributed correctly. */
export function portalFromUrl(url: string): { key: string; name: string } {
  let host = "";
  try {
    host = new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return { key: "manual", name: "Manual" };
  }
  const map: [RegExp, string][] = [
    [/linkedin\./, "linkedin"],
    [/naukri\./, "naukri"],
    [/indeed\./, "indeed"],
    [/foundit\.|monsterindia\./, "foundit"],
    [/glassdoor\./, "glassdoor"],
    [/timesjobs\./, "timesjobs"],
    [/apna\.co/, "apna"],
    [/instahyre\./, "instahyre"],
    [/cutshort\./, "cutshort"],
    [/wellfound\.|angel\.co/, "wellfound"],
    [/iimjobs\./, "iimjobs"],
    [/hirist\./, "hirist"],
  ];
  for (const [re, key] of map) if (re.test(host)) return { key, name: SOURCE_BY_KEY[key].name };
  return { key: "manual", name: host || "Manual" };
}
