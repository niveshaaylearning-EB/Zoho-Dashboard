/** Heuristic extraction of experience, location, work mode, employment type and seniority from job text. */

export function parseExperience(text: string | null | undefined): { min: number | null; max: number | null } {
  if (!text) return { min: null, max: null };
  const t = text.toLowerCase().replace(/\s+/g, " ");
  const unit = "(?:years?|yrs?|yr\\.?)";
  const range = new RegExp(`(\\d{1,2}(?:\\.\\d)?)\\s*(?:-|–|to)\\s*(\\d{1,2}(?:\\.\\d)?)\\s*\\+?\\s*${unit}`);
  const plus = new RegExp(`(\\d{1,2}(?:\\.\\d)?)\\s*\\+\\s*${unit}`);
  const minWord = new RegExp(`(?:minimum|min\\.?|at ?least|over|more than)\\s*(?:of\\s*)?(\\d{1,2}(?:\\.\\d)?)\\s*\\+?\\s*${unit}`);
  const single = new RegExp(`(\\d{1,2}(?:\\.\\d)?)\\s*${unit}\\s*(?:of\\s*)?(?:relevant\\s*|overall\\s*|total\\s*|work\\s*|professional\\s*)?(?:experience|exp)`);
  let m = t.match(range);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a <= b && b <= 40) return { min: a, max: b };
  }
  m = t.match(plus) ?? t.match(minWord);
  if (m) return { min: Number(m[1]), max: null };
  m = t.match(single);
  if (m) return { min: Number(m[1]), max: null };
  return { min: null, max: null };
}

export type WorkMode = "remote" | "hybrid" | "office" | "unknown";

export function detectWorkMode(...texts: (string | null | undefined)[]): WorkMode {
  const t = texts.filter(Boolean).join(" ").toLowerCase();
  if (/\bhybrid\b/.test(t)) return "hybrid";
  if (/\b(fully |100% )?remote\b|work from home|\bwfh\b|work from anywhere|telecommute|\bhome[- ]based\b/.test(t)) return "remote";
  if (/\bon-?site\b|in-office|work from office|\bwfo\b|office based|office-based/.test(t)) return "office";
  return "unknown";
}

export function detectEmploymentType(...texts: (string | null | undefined)[]): string {
  const t = texts.filter(Boolean).join(" ").toLowerCase();
  if (/\bintern(ship)?\b/.test(t)) return "internship";
  if (/\bcontract(ual)?\b|\bfreelance\b|\btemporary\b|\btemp\b|third[- ]party payroll/.test(t)) return "contract";
  if (/\bpart[- ]time\b/.test(t)) return "part-time";
  if (/\bfull[- ]?time\b|\bpermanent\b|full_time|fulltime/.test(t)) return "full-time";
  return "unknown";
}

export function detectSeniority(title: string): string {
  const t = title.toLowerCase();
  if (/\b(vp|vice president|head of|director|chief|cxo|avp|assistant vice president|associate director)\b/.test(t)) return "leadership";
  if (/\b(senior manager|sr\.? manager|lead manager|principal)\b/.test(t)) return "senior_manager";
  if (/\b(manager|mgr)\b/.test(t) && !/\b(assistant|asst|deputy|dy)\.? manager\b/.test(t)) return "manager";
  if (/\b(assistant|asst|deputy|dy)\.? manager\b|team lead(er)?\b|\btl\b|supervisor|\blead\b/.test(t)) return "lead";
  if (/\bsenior\b|\bsr\b/.test(t)) return "senior";
  if (/\b(executive|associate|analyst|officer|specialist|coordinator)\b/.test(t)) return "individual";
  if (/\b(intern|trainee|fresher|junior|jr)\b/.test(t)) return "entry";
  return "unspecified";
}

export const SENIORITY_LABELS: Record<string, string> = {
  leadership: "Leadership (AVP/VP/Head)",
  senior_manager: "Senior Manager",
  manager: "Manager",
  lead: "Team Lead / Asst. Manager",
  senior: "Senior IC",
  individual: "Individual Contributor",
  entry: "Entry level",
  unspecified: "Unspecified",
};

export function detectEducation(text: string | null | undefined): string | null {
  if (!text) return null;
  const t = text.toLowerCase();
  const found: string[] = [];
  if (/\bmba\b|\bpgdm\b|post ?graduate/.test(t)) found.push("MBA/PG");
  if (/\bca\b(?! )|chartered accountant|\bcfa\b|\bcma\b/.test(t)) found.push("CA/CFA/CMA");
  if (/\bb\.?com\b|\bbba\b|\bbca\b|\bb\.?tech\b|\bb\.?e\.?\b|bachelor|graduate|graduation|any degree/.test(t)) found.push("Graduate");
  return found.length ? found.join(", ") : null;
}

/* -------------------------------- Locations -------------------------------- */

const CITY_ALIASES: [RegExp, string, string][] = [
  [/\b(mumbai|bombay|navi mumbai|thane|andheri|powai|bkc|bandra|lower parel|goregaon|malad|vashi)\b/, "Mumbai", "Maharashtra"],
  [/\b(bengaluru|bangalore)\b/, "Bengaluru", "Karnataka"],
  [/\b(delhi|new delhi|ncr|gurgaon|gurugram|noida|greater noida|ghaziabad|faridabad)\b/, "Delhi NCR", "Delhi NCR"],
  [/\b(pune)\b/, "Pune", "Maharashtra"],
  [/\b(hyderabad|secunderabad)\b/, "Hyderabad", "Telangana"],
  [/\b(chennai|madras)\b/, "Chennai", "Tamil Nadu"],
  [/\b(kolkata|calcutta)\b/, "Kolkata", "West Bengal"],
  [/\b(ahmedabad|gandhinagar|gift city)\b/, "Ahmedabad", "Gujarat"],
  [/\b(surat)\b/, "Surat", "Gujarat"],
  [/\b(vadodara|baroda)\b/, "Vadodara", "Gujarat"],
  [/\b(rajkot)\b/, "Rajkot", "Gujarat"],
  [/\b(jaipur)\b/, "Jaipur", "Rajasthan"],
  [/\b(indore)\b/, "Indore", "Madhya Pradesh"],
  [/\b(chandigarh|mohali|panchkula)\b/, "Chandigarh", "Chandigarh"],
  [/\b(kochi|cochin|ernakulam)\b/, "Kochi", "Kerala"],
  [/\b(lucknow)\b/, "Lucknow", "Uttar Pradesh"],
  [/\b(nagpur)\b/, "Nagpur", "Maharashtra"],
  [/\b(coimbatore)\b/, "Coimbatore", "Tamil Nadu"],
  [/\b(bhubaneswar)\b/, "Bhubaneswar", "Odisha"],
  [/\b(visakhapatnam|vizag)\b/, "Visakhapatnam", "Andhra Pradesh"],
  [/\b(nashik)\b/, "Nashik", "Maharashtra"],
  [/\b(bhopal)\b/, "Bhopal", "Madhya Pradesh"],
  [/\b(patna)\b/, "Patna", "Bihar"],
  [/\b(guwahati)\b/, "Guwahati", "Assam"],
  [/\b(thiruvananthapuram|trivandrum)\b/, "Thiruvananthapuram", "Kerala"],
  [/\b(mysuru|mysore)\b/, "Mysuru", "Karnataka"],
];

export const FOREIGN =
  /\b(united states|usa|u\.s\.|united kingdom|uk|london|new york|san francisco|singapore|dubai|uae|germany|berlin|canada|toronto|australia|sydney|philippines|manila|europe|emea|apac|latam|americas|north america|mexico|brazil|ireland|dublin|netherlands|amsterdam|poland|france|paris|spain|portugal|lisbon|greece|japan|tokyo|hong kong|indonesia|jakarta|vietnam|malaysia|kuala lumpur|saudi|riyadh|qatar|doha|israel|tel aviv|turkey|türkiye|south africa|nigeria|kenya|egypt|morocco|new zealand|argentina|colombia|chile|peru|uruguay|costa rica|china|shanghai|beijing|taiwan|taipei|korea|seoul|thailand|bangkok|pakistan|bangladesh|sri lanka|nepal|hungary|budapest|romania|ukraine|sweden|denmark|norway|finland|switzerland|austria|belgium|czech|malta|italy|rome|milan|madrid|barcelona|munich|hamburg|frankfurt|zurich|geneva|vienna|prague|warsaw|krakow|stockholm|copenhagen|oslo|helsinki|brussels|luxembourg|estonia|tallinn|latvia|riga|lithuania|vilnius|serbia|belgrade|croatia|zagreb|bulgaria|slovakia|slovenia|cyprus|iceland|scotland|england|wales|edinburgh|manchester|russia|moscow|belarus|kyiv|kiev|armenia|kazakhstan|uzbekistan|lebanon|bahrain|kuwait|oman|ghana|lagos|nairobi|cairo|ethiopia|uganda|tanzania|rwanda|cape town|johannesburg|sao paulo|são paulo|buenos aires|bogota|bogotá|mexico city|venezuela|ecuador|bolivia|paraguay|guatemala|panama|puerto rico|jamaica|melbourne|brisbane|auckland|hanoi|ho chi minh|cambodia|myanmar|mongolia)\b/;

/** US states, big US cities and Canadian provinces, which ads use on their own: "Remote - California", "(Florida)". */
const US_CANADA_PLACES =
  /\b(alabama|alaska|arizona|arkansas|california|colorado|connecticut|delaware|florida|georgia|hawaii|idaho|illinois|indiana|iowa|kansas|kentucky|louisiana|maine|maryland|massachusetts|michigan|minnesota|mississippi|missouri|montana|nebraska|nevada|new hampshire|new jersey|new mexico|north carolina|north dakota|ohio|oklahoma|oregon|pennsylvania|rhode island|south carolina|south dakota|tennessee|texas|utah|vermont|virginia|washington|west virginia|wisconsin|wyoming|chicago|boston|seattle|austin|denver|atlanta|los angeles|nashville|portland|ontario|quebec|british columbia|alberta|vancouver|montreal)\b/;

/** Region codes used in job titles and location lines: "(US)", "EMEA", "Remote - MX". */
const REGION_CODES = /\b(US|USA|UK|EU|EMEA|LATAM|AMER|NAMER|ANZ|DACH|MENA|EEA)\b/;

/** "Anywhere" / "Worldwide" / "Global", but not "anywhere in the US". */
function worldwide(t: string) {
  return /\b(worldwide|global|globally)\b/.test(t) || (/\banywhere\b/.test(t) && !/\banywhere in (?!the world)/.test(t));
}

/**
 * The region named in a lower-cased location or eligibility text, when it takes in India: India, Worldwide, APAC,
 * South Asia or plain Asia. East, South-East, Central and West Asia do not include India, so they return null.
 */
function regionIncludingIndia(t: string): string | null {
  if (/\bindia\b/.test(t)) return "India";
  if (worldwide(t)) return "Worldwide";
  if (/\b(apac|asia[- ]pacific)\b/.test(t)) return "APAC";
  const rest = t.replace(/\b(north[- ]?east|south[- ]?east|east|eastern|central|west|western)[- ]asia\b/g, " ");
  if (/\bsouth[- ]asia\b/.test(rest)) return "South Asia";
  if (/\basia\b/.test(rest)) return "Asia";
  return null;
}

export type ParsedLocation = { city: string | null; state: string | null; country: string | null; isIndia: boolean };

export function parseLocation(raw: string | null | undefined): ParsedLocation {
  const t = (raw ?? "").toLowerCase();
  for (const [re, city, state] of CITY_ALIASES) {
    if (re.test(t)) return { city, state, country: "India", isIndia: true };
  }
  if (/\bindia\b|\bpan[- ]india\b|\bin\b$/.test(t)) return { city: null, state: null, country: "India", isIndia: true };
  if (worldwide(t)) return { city: null, state: null, country: "Worldwide", isIndia: false };
  if (FOREIGN.test(t)) return { city: null, state: null, country: "Other", isIndia: false };
  return { city: null, state: null, country: null, isIndia: true }; // unknown — assume India-focused source
}

/**
 * For a role located outside India: the region it is open to when it is remote and someone living in India could
 * take it ("India", "Worldwide", "APAC", "Asia"); null otherwise (on-site abroad, or remote only in other countries).
 */
export function openRemoteRegion(raw: string | null | undefined, workMode: string | null | undefined): string | null {
  const t = (raw ?? "").toLowerCase();
  const remote = workMode === "remote" || /\bremote\b|\banywhere\b|\bworldwide\b|\bdistributed\b|work from home|\bhome[- ]based\b/.test(t);
  if (!remote) return null;
  return regionIncludingIndia(t);
}

/**
 * Places from a remote board's eligibility list (countries or regions) -> region label when India is included,
 * else null. An empty list means "no restriction" only when the source says so (emptyIsWorldwide).
 */
export function regionFromPlaces(places: (string | null | undefined)[], emptyIsWorldwide = false): string | null {
  const list = places.map((p) => (p ?? "").trim()).filter(Boolean);
  if (!list.length) return emptyIsWorldwide ? "Worldwide" : null;
  const t = list.join(" | ").toLowerCase();
  if (/\bindia\b/.test(t)) return list.length === 1 ? "India" : list.length <= 3 ? list.join(", ") : `India + ${list.length - 1} more`;
  return regionIncludingIndia(t);
}

/** True when the title itself limits the role to somewhere other than India: "(US only)", "Remote in Greece", "– EMEA", "(Florida)". */
export function titleExcludesIndia(title: string): boolean {
  const t = title.toLowerCase();
  if (/\b(india|apac|asia|worldwide|anywhere|global)\b/.test(t)) return false;
  return FOREIGN.test(t) || US_CANADA_PLACES.test(t) || REGION_CODES.test(title);
}

/**
 * An ad's own statement of where the job is, such as We Work Remotely's "Headquarters: Remote - USA" line.
 * Returns the region open to applicants in India that it names ("India", "Worldwide", "APAC", …), null when it names
 * only places outside India, or undefined when it says nothing about place (blank, or just "Remote").
 */
export function locationStatementRegion(statement: string | null | undefined): string | null | undefined {
  const raw = (statement ?? "").trim();
  const t = raw.toLowerCase();
  if (!t) return undefined;
  const region = regionIncludingIndia(t);
  if (region) return region;
  if (FOREIGN.test(t) || US_CANADA_PLACES.test(t) || REGION_CODES.test(raw) || /\b(MX|CA|NY|SF|NYC)\b|\bU\.\s?S\.?(?![A-Za-z])/.test(raw)) return null;
  return undefined;
}

export const MAJOR_CITIES = [
  "Mumbai",
  "Bengaluru",
  "Delhi NCR",
  "Pune",
  "Hyderabad",
  "Chennai",
  "Kolkata",
  "Ahmedabad",
  "Surat",
  "Vadodara",
  "Jaipur",
  "Indore",
  "Chandigarh",
  "Kochi",
];

/** Pull bullet-like lines under a "Responsibilities" heading, or all bullets as a fallback. */
export function extractResponsibilities(text: string): string[] {
  if (!text) return [];
  const lines = text.split("\n").map((l) => l.trim());
  const start = lines.findIndex((l) => /responsibilit|what you('| wi)ll do|key result|role & resp|duties|the role/i.test(l) && l.length < 80);
  const slice = start >= 0 ? lines.slice(start + 1) : lines;
  const out: string[] = [];
  for (const l of slice) {
    if (start >= 0 && out.length > 2 && /^(requirements|qualifications|skills|what we|who you|about|benefits|perks|eligibility)/i.test(l)) break;
    const b = l.replace(/^[•\-*·●▪◦\d.)\s]+/, "").trim();
    if (b.length > 25 && b.length < 300 && (start >= 0 || /^[•\-*·●▪◦]/.test(l))) out.push(b);
    if (out.length >= 12) break;
  }
  return out;
}
