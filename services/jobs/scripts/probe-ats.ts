/**
 * Find public job boards for your target companies:   npm run probe:ats [-- "Company A" "Company B"]
 *
 * For each company it tries a few likely board ids against the PUBLIC, documented job-board APIs of
 * Greenhouse, Lever, Ashby and SmartRecruiters, and reports only boards that actually return postings,
 * with sample titles so you can confirm the board really belongs to that company.
 *
 * It changes nothing. To use a board: Companies → open the company → Careers source → enter the board id
 * → "Test source" → tick "Monitor" → Save.
 *
 * Most Indian banks, brokers and AMCs run their own career portals (or Naukri/LinkedIn) rather than these
 * ATS platforms, so expect few hits. Requests are sequential, paced, and use an honest user agent.
 */
import { DEFAULT_COMPANIES } from "@/lib/defaults-data";

const UA = process.env.CRAWLER_USER_AGENT || "PersonalJobSearchAssistant/1.0 (single-user job search tool; board discovery)";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function getJson(url: string): Promise<unknown | null> {
  await sleep(400);
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 15000);
    const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: ctrl.signal });
    clearTimeout(t);
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

type Hit = { ats: string; slug: string; count: number; samples: string[]; boardName?: string };

const PROBES: { ats: string; probe: (slug: string) => Promise<Hit | null> }[] = [
  {
    ats: "greenhouse",
    probe: async (slug) => {
      const d = (await getJson(`https://boards-api.greenhouse.io/v1/boards/${slug}/jobs`)) as { jobs?: { title: string; location?: { name?: string } }[] } | null;
      if (!d?.jobs?.length) return null;
      const meta = (await getJson(`https://boards-api.greenhouse.io/v1/boards/${slug}`)) as { name?: string } | null;
      return { ats: "greenhouse", slug, count: d.jobs.length, boardName: meta?.name, samples: d.jobs.slice(0, 3).map((j) => `${j.title} (${j.location?.name ?? "?"})`) };
    },
  },
  {
    ats: "lever",
    probe: async (slug) => {
      const d = (await getJson(`https://api.lever.co/v0/postings/${slug}?mode=json&limit=50`)) as { text: string; categories?: { location?: string } }[] | null;
      if (!Array.isArray(d) || !d.length) return null;
      return { ats: "lever", slug, count: d.length, samples: d.slice(0, 3).map((j) => `${j.text} (${j.categories?.location ?? "?"})`) };
    },
  },
  {
    ats: "ashby",
    probe: async (slug) => {
      const d = (await getJson(`https://api.ashbyhq.com/posting-api/job-board/${slug}`)) as { jobs?: { title: string; location?: string }[] } | null;
      if (!d?.jobs?.length) return null;
      return { ats: "ashby", slug, count: d.jobs.length, samples: d.jobs.slice(0, 3).map((j) => `${j.title} (${j.location ?? "?"})`) };
    },
  },
  {
    ats: "smartrecruiters",
    probe: async (slug) => {
      // SmartRecruiters answers 200 with totalFound 0 for unknown ids, so require real postings.
      const d = (await getJson(`https://api.smartrecruiters.com/v1/companies/${slug}/postings?limit=5`)) as {
        totalFound?: number;
        content?: { name: string; company?: { name?: string }; location?: { city?: string } }[];
      } | null;
      if (!d?.totalFound || !d.content?.length) return null;
      return {
        ats: "smartrecruiters",
        slug,
        count: d.totalFound,
        boardName: d.content[0]?.company?.name,
        samples: d.content.slice(0, 3).map((j) => `${j.name} (${j.location?.city ?? "?"})`),
      };
    },
  },
];

function candidateSlugs(name: string): string[] {
  const words = name
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9 ]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  const core = words.filter((w) => !["pvt", "ltd", "limited", "private", "india", "the", "and", "co"].includes(w));
  const out = new Set<string>([core.join(""), core.join("-"), words.join(""), core[0] ?? ""]);
  if (core.length > 2) out.add(core.slice(0, 2).join(""));
  return [...out].filter((s) => s.length >= 3);
}

async function main() {
  const args = process.argv.slice(2).filter((a) => !a.startsWith("-"));
  const names = args.length ? args : DEFAULT_COMPANIES.map((c) => c.name);
  console.log(`Probing public ATS boards for ${names.length} compan${names.length === 1 ? "y" : "ies"}…\n`);
  const found: { company: string; hit: Hit }[] = [];
  for (const name of names) {
    const slugs = candidateSlugs(name);
    let any = false;
    for (const slug of slugs) {
      for (const p of PROBES) {
        const hit = await p.probe(slug);
        if (hit) {
          any = true;
          found.push({ company: name, hit });
          console.log(`✓ ${name}: ${hit.ats} board "${hit.slug}"${hit.boardName ? ` (board name: ${hit.boardName})` : ""} — ${hit.count} posting(s)`);
          for (const s of hit.samples) console.log(`    · ${s}`);
        }
      }
    }
    if (!any) console.log(`· ${name}: no public ATS board found (tried ${slugs.join(", ")})`);
  }
  console.log(`\n${found.length} board(s) found. Verify each one belongs to the company (check the board name and sample titles) before adding it.`);
  console.log("Companies without a board: use their careers page URL with the 'Careers page' source if it publishes structured job data, or import postings by link.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
