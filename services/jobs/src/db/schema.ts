import { sql } from "drizzle-orm";
import {
  boolean,
  customType,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

const bytea = customType<{ data: Buffer; driverData: Buffer | Uint8Array }>({
  dataType() {
    return "bytea";
  },
  fromDriver(value) {
    return Buffer.isBuffer(value) ? value : Buffer.from(value);
  },
});

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const createdAt = () => ts("created_at").notNull().defaultNow();
const updatedAt = () => ts("updated_at").notNull().defaultNow();

/* ----------------------------- Types for JSON ----------------------------- */

export type WorkHistoryItem = {
  title: string;
  company: string;
  period?: string;
  highlights?: string[];
};

export type ScoringWeights = {
  experience: number;
  skills: number;
  industry: number;
  responsibilities: number;
  salary: number;
  location: number;
};

export type NotificationPrefs = {
  dashboard: boolean;
  email: boolean;
  telegram: boolean;
  whatsapp: boolean;
  highMatchThreshold: number; // e.g. 85
  highSalaryLpa: number; // e.g. 15
  notifyRemote: boolean;
  notifyPreferredCompany: boolean;
  notifyFollowUps: boolean;
  notifyInterviews: boolean;
  interviewLeadHours: number;
};

export type MatchBreakdown = {
  experience: number;
  skills: number;
  industry: number;
  responsibilities: number;
  salary: number;
  location: number;
};

/* --------------------------------- Tables -------------------------------- */

export const candidateProfile = pgTable("candidate_profile", {
  id: integer("id").primaryKey().default(1),
  fullName: text("full_name").notNull().default(""),
  headline: text("headline").notNull().default(""),
  email: text("email").notNull().default(""),
  phone: text("phone").notNull().default(""),
  currentLocation: text("current_location").notNull().default(""),
  experienceYears: doublePrecision("experience_years").notNull().default(0),
  education: text("education").notNull().default(""),
  summary: text("summary").notNull().default(""),
  workHistory: jsonb("work_history").$type<WorkHistoryItem[]>().notNull().default([]),
  skills: jsonb("skills").$type<string[]>().notNull().default([]),
  certifications: jsonb("certifications").$type<string[]>().notNull().default([]),
  industries: jsonb("industries").$type<string[]>().notNull().default([]),
  noticePeriod: text("notice_period").notNull().default(""),
  openToRelocation: boolean("open_to_relocation").notNull().default(false),
  currentCtcLpa: doublePrecision("current_ctc_lpa"),
  updatedAt: updatedAt(),
});

export const searchPreferences = pgTable("search_preferences", {
  id: integer("id").primaryKey().default(1),
  minMonthlySalary: integer("min_monthly_salary").notNull().default(60000),
  idealMonthlyMin: integer("ideal_monthly_min").notNull().default(80000),
  idealMonthlyMax: integer("ideal_monthly_max").notNull().default(100000),
  preferredLpaMin: doublePrecision("preferred_lpa_min").notNull().default(12),
  preferredLpaMax: doublePrecision("preferred_lpa_max").notNull().default(15),
  highPayingLpa: doublePrecision("high_paying_lpa").notNull().default(15),
  experienceMin: integer("experience_min").notNull().default(5),
  experienceMax: integer("experience_max").notNull().default(10),
  employmentTypes: jsonb("employment_types").$type<string[]>().notNull().default(["full-time"]),
  workModes: jsonb("work_modes").$type<string[]>().notNull().default(["remote", "hybrid", "office"]),
  preferredLocations: jsonb("preferred_locations").$type<string[]>().notNull().default([]),
  additionalLocations: jsonb("additional_locations").$type<string[]>().notNull().default([]),
  industries: jsonb("industries").$type<string[]>().notNull().default([]),
  remoteAllIndia: boolean("remote_all_india").notNull().default(true),
  /** Remote roles at employers abroad that someone living in India may take (worldwide, APAC, Asia, India). */
  internationalRemote: boolean("international_remote").notNull().default(true),
  scoringWeights: jsonb("scoring_weights").$type<ScoringWeights>().notNull(),
  aiEnabled: boolean("ai_enabled").notNull().default(true),
  aiMinRuleScore: integer("ai_min_rule_score").notNull().default(40),
  aiMaxJobsPerScan: integer("ai_max_jobs_per_scan").notNull().default(40),
  minScoreToKeep: integer("min_score_to_keep").notNull().default(0),
  schedulerEnabled: boolean("scheduler_enabled").notNull().default(true),
  scanTimes: jsonb("scan_times").$type<string[]>().notNull().default(["08:00", "13:00", "19:00"]),
  timezone: text("timezone").notNull().default("Asia/Kolkata"),
  notificationPrefs: jsonb("notification_prefs").$type<NotificationPrefs>().notNull(),
  /** Which one-time upgrades of the built-in company list have been applied (see ensureDefaults). */
  defaultsRevision: integer("defaults_revision").notNull().default(1),
  updatedAt: updatedAt(),
});

export const searchCategories = pgTable("search_categories", {
  id: serial("id").primaryKey(),
  key: text("key").notNull().unique(),
  name: text("name").notNull(),
  titles: jsonb("titles").$type<string[]>().notNull().default([]),
  minLpa: doublePrecision("min_lpa"),
  enabled: boolean("enabled").notNull().default(true),
  sortOrder: integer("sort_order").notNull().default(0),
});

export const companies = pgTable(
  "companies",
  {
    id: serial("id").primaryKey(),
    name: text("name").notNull(),
    normalizedName: text("normalized_name").notNull(),
    industry: text("industry"),
    website: text("website"),
    careersUrl: text("careers_url"),
    atsType: text("ats_type"), // greenhouse | lever | ashby | smartrecruiters | oracle | careerpage | null
    atsSlug: text("ats_slug"),
    headquarters: text("headquarters"),
    employeeCount: text("employee_count"),
    profile: text("profile"),
    notes: text("notes"),
    isPreferred: boolean("is_preferred").notNull().default(false),
    isMonitored: boolean("is_monitored").notNull().default(false),
    /** Hires worldwide: only its roles in India or remote roles open to India are kept. */
    isInternational: boolean("is_international").notNull().default(false),
    lastMonitoredAt: ts("last_monitored_at"),
    lastMonitorStatus: text("last_monitor_status"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("companies_normalized_name_idx").on(t.normalizedName)],
);

export const jobSources = pgTable("job_sources", {
  id: serial("id").primaryKey(),
  key: text("key").notNull().unique(),
  name: text("name").notNull(),
  kind: text("kind").notNull(), // api | ats | rss | careerpage | manual
  access: text("access").notNull(), // automated | requires_key | manual_only
  enabled: boolean("enabled").notNull().default(true),
  config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
  website: text("website"),
  notes: text("notes"),
  lastRunAt: ts("last_run_at"),
  lastStatus: text("last_status"),
  lastError: text("last_error"),
  lastJobsFound: integer("last_jobs_found"),
  createdAt: createdAt(),
});

export const jobs = pgTable(
  "jobs",
  {
    id: serial("id").primaryKey(),
    sourceKey: text("source_key").notNull(),
    sourceName: text("source_name").notNull(),
    sourceUrl: text("source_url").notNull(),
    applyUrl: text("apply_url"),
    externalId: text("external_id"),
    fingerprint: text("fingerprint").notNull(),
    title: text("title").notNull(),
    companyId: integer("company_id").references(() => companies.id, { onDelete: "set null" }),
    companyName: text("company_name").notNull(),
    companyLogoUrl: text("company_logo_url"),
    locationRaw: text("location_raw"),
    city: text("city"),
    state: text("state"),
    country: text("country").default("India"),
    workMode: text("work_mode").notNull().default("unknown"), // remote | hybrid | office | unknown
    employmentType: text("employment_type").notNull().default("unknown"), // full-time | contract | part-time | internship | unknown
    salaryMinLpa: doublePrecision("salary_min_lpa"),
    salaryMaxLpa: doublePrecision("salary_max_lpa"),
    salaryType: text("salary_type").notNull().default("undisclosed"), // advertised | estimated | undisclosed
    salaryRaw: text("salary_raw"),
    salaryFixedLpa: doublePrecision("salary_fixed_lpa"),
    salaryVariableLpa: doublePrecision("salary_variable_lpa"),
    experienceMin: doublePrecision("experience_min"),
    experienceMax: doublePrecision("experience_max"),
    description: text("description").notNull().default(""),
    skills: jsonb("skills").$type<string[]>().notNull().default([]),
    responsibilities: jsonb("responsibilities").$type<string[]>().notNull().default([]),
    education: text("education"),
    seniority: text("seniority"),
    industry: text("industry"),
    categoryKey: text("category_key"),
    postedAt: ts("posted_at"),
    deadlineAt: ts("deadline_at"),
    discoveredAt: ts("discovered_at").notNull().defaultNow(),
    lastSeenAt: ts("last_seen_at").notNull().defaultNow(),
    status: text("status").notNull().default("open"), // open | closed | unknown
    statusCheckedAt: ts("status_checked_at"),
    userStatus: text("user_status").notNull().default("new"), // new | saved | rejected | applied
    notes: text("notes"),
    raw: jsonb("raw").$type<unknown>(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("jobs_source_url_idx").on(t.sourceUrl),
    index("jobs_fingerprint_idx").on(t.fingerprint),
    index("jobs_discovered_idx").on(t.discoveredAt),
    index("jobs_posted_idx").on(t.postedAt),
    index("jobs_company_idx").on(t.companyId),
    index("jobs_salary_idx").on(t.salaryMaxLpa),
    index("jobs_status_idx").on(t.status, t.userStatus),
    index("jobs_work_mode_idx").on(t.workMode),
    index("jobs_category_idx").on(t.categoryKey),
  ],
);

export const jobMatches = pgTable(
  "job_matches",
  {
    id: serial("id").primaryKey(),
    jobId: integer("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    score: integer("score").notNull(),
    label: text("label").notNull(), // excellent | good | moderate | low
    method: text("method").notNull(), // ai | rules
    model: text("model"),
    breakdown: jsonb("breakdown").$type<MatchBreakdown>().notNull(),
    summary: text("summary"),
    reasons: jsonb("reasons").$type<string[]>().notNull().default([]),
    missingSkills: jsonb("missing_skills").$type<string[]>().notNull().default([]),
    qualificationFit: text("qualification_fit"), // underqualified | good_fit | overqualified
    experienceGap: text("experience_gap"),
    salaryAssessment: text("salary_assessment"),
    interviewProbability: integer("interview_probability"),
    recommendation: text("recommendation"), // apply | consider | skip
    recommendationReason: text("recommendation_reason"),
    recommendedResumeTrack: text("recommended_resume_track"),
    profileHash: text("profile_hash"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("job_matches_job_idx").on(t.jobId), index("job_matches_score_idx").on(t.score)],
);

export const savedJobs = pgTable(
  "saved_jobs",
  {
    id: serial("id").primaryKey(),
    jobId: integer("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("saved_jobs_job_idx").on(t.jobId)],
);

export const resumes = pgTable("resumes", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  track: text("track").notNull().default("general"),
  fileName: text("file_name"),
  mimeType: text("mime_type"),
  fileData: bytea("file_data"),
  text: text("text").notNull().default(""),
  analysis: jsonb("analysis").$type<Record<string, unknown>>(),
  isDefault: boolean("is_default").notNull().default(false),
  createdAt: createdAt(),
});

export const applications = pgTable(
  "applications",
  {
    id: serial("id").primaryKey(),
    jobId: integer("job_id").references(() => jobs.id, { onDelete: "set null" }),
    companyName: text("company_name").notNull(),
    position: text("position").notNull(),
    stage: text("stage").notNull().default("interested"),
    appliedAt: ts("applied_at"),
    source: text("source"),
    jobUrl: text("job_url"),
    salaryOffered: text("salary_offered"),
    recruiterName: text("recruiter_name"),
    recruiterEmail: text("recruiter_email"),
    recruiterPhone: text("recruiter_phone"),
    nextFollowUpAt: ts("next_follow_up_at"),
    notes: text("notes"),
    resumeId: integer("resume_id").references(() => resumes.id, { onDelete: "set null" }),
    resumeVersion: text("resume_version"),
    sortOrder: doublePrecision("sort_order").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("applications_stage_idx").on(t.stage),
    uniqueIndex("applications_job_idx").on(t.jobId).where(sql`${t.jobId} is not null`),
  ],
);

export const applicationEvents = pgTable(
  "application_events",
  {
    id: serial("id").primaryKey(),
    applicationId: integer("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    fromStage: text("from_stage"),
    toStage: text("to_stage").notNull(),
    note: text("note"),
    createdAt: createdAt(),
  },
  (t) => [index("application_events_app_idx").on(t.applicationId)],
);

export const interviews = pgTable(
  "interviews",
  {
    id: serial("id").primaryKey(),
    applicationId: integer("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    scheduledAt: ts("scheduled_at").notNull(),
    round: text("round").notNull().default("Interview"),
    mode: text("mode"), // video | phone | in-person
    locationOrLink: text("location_or_link"),
    interviewer: text("interviewer"),
    notes: text("notes"),
    outcome: text("outcome"), // pending | passed | failed | cancelled
    createdAt: createdAt(),
  },
  (t) => [index("interviews_scheduled_idx").on(t.scheduledAt)],
);

export const generatedDocuments = pgTable(
  "generated_documents",
  {
    id: serial("id").primaryKey(),
    kind: text("kind").notNull(), // tailored_resume | cover_letter | resume_review
    jobId: integer("job_id").references(() => jobs.id, { onDelete: "set null" }),
    applicationId: integer("application_id").references(() => applications.id, { onDelete: "set null" }),
    resumeId: integer("resume_id").references(() => resumes.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    content: text("content").notNull(),
    meta: jsonb("meta").$type<Record<string, unknown>>(),
    model: text("model"),
    createdAt: createdAt(),
  },
  (t) => [index("generated_documents_job_idx").on(t.jobId)],
);

export const notifications = pgTable(
  "notifications",
  {
    id: serial("id").primaryKey(),
    type: text("type").notNull(), // high_match | high_salary | remote_match | preferred_company | job_digest | follow_up | interview | scan | system
    title: text("title").notNull(),
    body: text("body"),
    href: text("href"),
    jobId: integer("job_id").references(() => jobs.id, { onDelete: "cascade" }),
    applicationId: integer("application_id").references(() => applications.id, { onDelete: "cascade" }),
    dedupeKey: text("dedupe_key"),
    channelsSent: jsonb("channels_sent").$type<Record<string, string>>().notNull().default({}),
    readAt: ts("read_at"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("notifications_dedupe_idx").on(t.dedupeKey), index("notifications_created_idx").on(t.createdAt)],
);

export type SourceRunResult = {
  key: string;
  name: string;
  ok: boolean;
  /** Not run because it isn't configured (e.g. API key missing). Not counted as a failure. */
  skipped?: boolean;
  fetched: number;
  error?: string;
  warnings?: string[];
  durationMs: number;
};

export const scanRuns = pgTable(
  "scan_runs",
  {
    id: serial("id").primaryKey(),
    trigger: text("trigger").notNull(), // manual | scheduled | cron | company
    status: text("status").notNull().default("running"), // running | completed | partial | failed
    startedAt: ts("started_at").notNull().defaultNow(),
    finishedAt: ts("finished_at"),
    sourcesScanned: integer("sources_scanned").notNull().default(0),
    sourcesFailed: integer("sources_failed").notNull().default(0),
    jobsFetched: integer("jobs_fetched").notNull().default(0),
    jobsNew: integer("jobs_new").notNull().default(0),
    jobsUpdated: integer("jobs_updated").notNull().default(0),
    duplicatesRemoved: integer("duplicates_removed").notNull().default(0),
    jobsFiltered: integer("jobs_filtered").notNull().default(0),
    jobsAnalyzed: integer("jobs_analyzed").notNull().default(0),
    aiFailures: integer("ai_failures").notNull().default(0),
    jobsClosed: integer("jobs_closed").notNull().default(0),
    sourceResults: jsonb("source_results").$type<SourceRunResult[]>().notNull().default([]),
    log: jsonb("log").$type<string[]>().notNull().default([]),
    error: text("error"),
  },
  (t) => [index("scan_runs_started_idx").on(t.startedAt)],
);

export type Job = typeof jobs.$inferSelect;
export type NewJob = typeof jobs.$inferInsert;
export type JobMatch = typeof jobMatches.$inferSelect;
export type Company = typeof companies.$inferSelect;
export type JobSource = typeof jobSources.$inferSelect;
export type Application = typeof applications.$inferSelect;
export type Interview = typeof interviews.$inferSelect;
export type Resume = typeof resumes.$inferSelect;
export type Notification = typeof notifications.$inferSelect;
export type ScanRun = typeof scanRuns.$inferSelect;
export type CandidateProfile = typeof candidateProfile.$inferSelect;
export type SearchPreferences = typeof searchPreferences.$inferSelect;
export type SearchCategory = typeof searchCategories.$inferSelect;
export type GeneratedDocument = typeof generatedDocuments.$inferSelect;
