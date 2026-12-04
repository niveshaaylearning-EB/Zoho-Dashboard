export type RawJob = {
  externalId?: string | null;
  title: string;
  companyName: string;
  companyId?: number | null;
  companyLogoUrl?: string | null;
  locationRaw?: string | null;
  description?: string | null;
  sourceUrl: string;
  applyUrl?: string | null;
  postedAt?: Date | null;
  deadlineAt?: Date | null;
  /** Free-text salary as shown by the source; parsed later. */
  salaryText?: string | null;
  /** Structured salary already in LPA (annual lakhs). */
  salaryMinLpa?: number | null;
  salaryMaxLpa?: number | null;
  /** True when the source itself says the figure is predicted / estimated. */
  salaryIsEstimated?: boolean;
  employmentType?: string | null;
  workModeHint?: string | null;
  industry?: string | null;
  experienceText?: string | null;
  education?: string | null;
  skills?: string[];
  responsibilities?: string[];
  /**
   * Set by sources whose roles are mostly outside India (remote boards, international employers):
   * true  = remote and open to someone living in India (region says where);
   * false = not open to India, unless the location itself names an Indian city or India;
   * unset = the source is India-focused, so an unrecognised location is taken to be in India.
   */
  openToIndia?: boolean;
  /** Where a remote role may be done from, e.g. "Worldwide", "APAC", "India, Philippines". */
  region?: string | null;
  raw?: unknown;
};

export type SearchQuery = { title: string; categoryKey: string };

export type ConnectorContext = {
  queries: SearchQuery[];
  config: Record<string, unknown>;
  log: (msg: string) => void;
};

export type ConnectorResult = {
  jobs: RawJob[];
  /** Set when the connector ran but returned only part of what it tried (e.g. some queries failed). */
  warnings?: string[];
  /** Config to persist for next run (e.g. rotation cursor). */
  nextConfig?: Record<string, unknown>;
};
