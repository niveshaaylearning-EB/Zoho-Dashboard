/**
 * Domain vocabulary used by the rule-based matcher and keyword-gap analysis.
 * Each entry: canonical skill -> regex alternatives found in job descriptions.
 */
export const SKILL_PATTERNS: Record<string, RegExp> = {
  "Financial operations": /financ\w* operations?|fin ?ops|finance ops/i,
  "Wealth management": /wealth (management|operations|desk|advis)/i,
  // Not the "equity" of diversity, equity and inclusion statements.
  "Equity & derivatives": /(?<!diversity,?\s(?:and\s)?)\bequit(?:y|ies)\b(?!,?\s(?:and|&)\sinclusion)|\bderivatives?\b|\bf&o\b|futures (and|&) options/i,
  "Trading / dealing": /\btrading\b|\bdealer\b|dealing desk|order (management|execution)/i,
  "Mutual funds": /mutual funds?|\bmfs?\b(?! ?a)|\bamc\b|\bsip\b/i,
  PMS: /\bpms\b|portfolio management services?/i,
  AIF: /\baif\b|alternative investment funds?/i,
  "Client relationship management": /client relationship|relationship manage|client servic|key accounts?|\bhni\b|\buhni\b/i,
  "Customer support": /customer (support|service|care)|helpdesk|help desk|contact cent(er|re)|call cent(er|re)/i,
  "Customer success": /customer success|client success|customer experience|\bcx\b|\bnps\b|\bcsat\b/i,
  CRM: /\bcrm\b/i,
  Salesforce: /salesforce|\bsfmc\b|marketing cloud|\bsfdc\b/i,
  "Zoho CRM / automation": /\bzoho\b/i,
  "Marketing automation": /marketing automation|email campaigns?|campaign management|journey builder/i,
  "Team leadership": /team (lead|leader|leadership|management|handling)|lead a team|manag(e|ing) a team|people management|supervis/i,
  // "This role reports to …" describes the reporting line, not a reporting skill.
  "MIS & reporting": /\bmis\b|\breporting\b(?!\s+(?:to|into|line)\b)|\bdashboards?\b|\breports?\b(?!\s+(?:to|into)\b)/i,
  "KYC / AML": /\bkyc\b|\baml\b|anti[- ]money|due diligence|\bcdd\b|\bckyc\b/i,
  "Client onboarding": /onboarding|account opening/i,
  "Compliance / SEBI": /compliance|\bsebi\b|regulatory|\brbi\b|\bnism\b/i,
  "Business development": /business development|\bbd\b|lead generation|acquisition/i,
  "Sales operations": /sales operations|sales ops|revenue operations|rev ?ops|sales support/i,
  "Process improvement": /process (improvement|excellence|re-?engineering|optimi[sz]ation)|\bsops?\b|\blean\b|six sigma|automation/i,
  "Financial product sales": /(financial|investment|insurance) products?|cross[- ]sell|up[- ]sell/i,
  "Back / middle office": /back[- ]office|middle[- ]office|settlement|reconciliation|\bdp\b operations|depository|\bdemat\b/i,
  "Excel / MS Office": /\bexcel\b|ms office|microsoft office|spreadsheets?|vlookup|pivot/i,
  "Operations management": /operations? manag|operational excellence|service delivery|\bsla\b|\btat\b/i,
  "Broking operations": /broking|stock ?brok|brokerage|capital markets?/i,
  "Banking operations": /banking operations|branch operations|\bbank\b/i,
  Insurance: /\binsurance\b/i,
};

/** Profile skill (free text) -> canonical keys it covers. Unknown skills fall back to word matching. */
export function canonicalSkillsFor(profileSkills: string[]): Set<string> {
  const out = new Set<string>();
  const joined = profileSkills.join(" | ");
  for (const [key, re] of Object.entries(SKILL_PATTERNS)) {
    if (re.test(joined)) out.add(key);
  }
  // Explicit mappings for phrasing the regexes don't catch.
  const map: [RegExp, string][] = [
    [/equity dealer|dealing/i, "Trading / dealing"],
    [/team leader|leadership/i, "Team leadership"],
    [/sfmc|salesforce/i, "Salesforce"],
    [/wealth/i, "Wealth management"],
    [/customer support/i, "Customer support"],
    [/operational reporting|mis/i, "MIS & reporting"],
    [/onboarding/i, "Client onboarding"],
    [/kyc|aml/i, "KYC / AML"],
    [/nism/i, "Compliance / SEBI"],
    [/broking/i, "Broking operations"],
    [/financial operations/i, "Operations management"],
    [/back office|operations/i, "Back / middle office"],
  ];
  for (const [re, key] of map) if (re.test(joined)) out.add(key);
  return out;
}

export function skillsInText(text: string): string[] {
  return Object.entries(SKILL_PATTERNS)
    .filter(([, re]) => re.test(text))
    .map(([k]) => k);
}

export const FINANCE_INDUSTRY =
  /\b(bank|banking|nbfc|broking|stock ?brok|securities|wealth|asset management|\bamc\b|mutual fund|fintech|financial services|capital markets?|investment|insurance|insurtech|lending|payments?|depositor(y|ies)|registrar|rta|stock exchange|portfolio management|pms|aif|credit|treasury|trading|crypto|digital assets?)\b/i;

export const ADJACENT_INDUSTRY = /\b(bpo|kpo|outsourcing|shared services|consulting|accounting|saas|crm|software|cloud|open[- ]source|developer platform)\b/i;

const FOREIGN_LANGUAGES =
  "german|french|spanish|portuguese|italian|dutch|flemish|japanese|korean|mandarin|cantonese|chinese|arabic|turkish|russian|polish|thai|vietnamese|indonesian|bahasa|malay|tagalog|hebrew|greek|swedish|danish|norwegian|finnish|czech|slovak|hungarian|romanian|ukrainian|bulgarian|serbian|croatian";

/**
 * A title that asks for a language other than English or an Indian language: "German Speaking Customer Support",
 * "Customer Support Specialist - Arabic", "Account Manager (Spanish)", "Bilingual Support Agent". Common in
 * international support roles; such a role is off-profile however relevant the rest of the title is.
 */
export const FOREIGN_LANGUAGE_TITLE = new RegExp(
  [
    `\\b(${FOREIGN_LANGUAGES})[- ](speaking|speaker|speakers|fluent|language|market)\\b`,
    `\\bfluent (in )?(${FOREIGN_LANGUAGES})\\b`,
    // The language as the title's last qualifier: "… - Arabic", "… (Spanish)", "…, Japanese".
    `[-–—(,|/]\\s*(${FOREIGN_LANGUAGES})\\s*\\)?\\s*$`,
    `\\bbilingual\\b(?!.*\\b(hindi|marathi|gujarati|tamil|telugu|kannada|bengali|malayalam|punjabi|odia|urdu)\\b)`,
  ].join("|"),
  "i",
);

/**
 * Technical, security, product-management and audit roles. They are off-profile even when the title also names a
 * relevant area: a "Salesforce Engineer", "CRM Developer", "Security Operations Manager", "Product Manager, Customer
 * Experience" or "Internal Audit Team Lead - Loan Operations" builds, secures, designs or audits rather than running
 * client operations.
 */
export const OTHER_FUNCTION_TITLE =
  /\b(software|developer|engineer|engineers|engineering|devops|sre|data scientist|machine learning|frontend|front[- ]end|backend|back[- ]end|full[- ]?stack|android|ios|qa|tester|designer|ui\/ux|ux|architect(?! - operations)|python|java|javascript|golang|programmer|r&d|systems? administrator|sysadmin|security|cyber\w*|red team|penetration|pentest|infosec|product manager|product management|product owner|audit|auditor|auditing)\b/i;

export const OFF_PROFILE_TITLE =
  /\b(software|developer|engineer(?!ing manager)|devops|data scientist|machine learning|designer|ui\/ux|frontend|backend|full[- ]?stack|android|ios|qa |tester|nurse|doctor|teacher|driver|delivery (boy|executive|partner)|technician|mechanic|chef|cook|electrician|welder|security guard|lawyer|advocate|architect(?! - operations)|recruiter|talent acquisition|graphic|video editor|content writer|copywriter|pharmacist|content creator|creator|illustrator|influencer|social media|procurement|purchase|underwriter|underwriting|actuar(?:y|ial))\b/i;

/**
 * Words that put a title in your area. "Experience", "success" and "revenue" alone are not on the list: they appear in
 * "Candidate Experience", "Experience: 3-5 yrs" (in the title itself) and "Revenue Accounting"; the customer- and
 * client-facing roles they belong to are matched by "customer" and "client".
 */
export const RELEVANT_TITLE =
  /\b(operations?|ops|wealth|client|customer|crm|relationship|portfolio|investment|broking|equity|trading|dealer|mutual fund|pms|aif|back office|middle office|service delivery|process|support|salesforce|zoho|sales operations|business operations|onboarding|kyc|aml|team lead|team leader|branch|servicing)\b/i;
