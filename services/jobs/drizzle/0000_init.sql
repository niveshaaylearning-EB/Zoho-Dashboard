CREATE TABLE "application_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"application_id" integer NOT NULL,
	"from_stage" text,
	"to_stage" text NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "applications" (
	"id" serial PRIMARY KEY NOT NULL,
	"job_id" integer,
	"company_name" text NOT NULL,
	"position" text NOT NULL,
	"stage" text DEFAULT 'interested' NOT NULL,
	"applied_at" timestamp with time zone,
	"source" text,
	"job_url" text,
	"salary_offered" text,
	"recruiter_name" text,
	"recruiter_email" text,
	"recruiter_phone" text,
	"next_follow_up_at" timestamp with time zone,
	"notes" text,
	"resume_id" integer,
	"resume_version" text,
	"sort_order" double precision DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "candidate_profile" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"full_name" text DEFAULT '' NOT NULL,
	"headline" text DEFAULT '' NOT NULL,
	"email" text DEFAULT '' NOT NULL,
	"phone" text DEFAULT '' NOT NULL,
	"current_location" text DEFAULT '' NOT NULL,
	"experience_years" double precision DEFAULT 0 NOT NULL,
	"education" text DEFAULT '' NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"work_history" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"skills" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"certifications" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"industries" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"notice_period" text DEFAULT '' NOT NULL,
	"open_to_relocation" boolean DEFAULT false NOT NULL,
	"current_ctc_lpa" double precision,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "companies" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"normalized_name" text NOT NULL,
	"industry" text,
	"website" text,
	"careers_url" text,
	"ats_type" text,
	"ats_slug" text,
	"headquarters" text,
	"employee_count" text,
	"profile" text,
	"notes" text,
	"is_preferred" boolean DEFAULT false NOT NULL,
	"is_monitored" boolean DEFAULT false NOT NULL,
	"last_monitored_at" timestamp with time zone,
	"last_monitor_status" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "generated_documents" (
	"id" serial PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"job_id" integer,
	"application_id" integer,
	"resume_id" integer,
	"title" text NOT NULL,
	"content" text NOT NULL,
	"meta" jsonb,
	"model" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "interviews" (
	"id" serial PRIMARY KEY NOT NULL,
	"application_id" integer NOT NULL,
	"scheduled_at" timestamp with time zone NOT NULL,
	"round" text DEFAULT 'Interview' NOT NULL,
	"mode" text,
	"location_or_link" text,
	"interviewer" text,
	"notes" text,
	"outcome" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "job_matches" (
	"id" serial PRIMARY KEY NOT NULL,
	"job_id" integer NOT NULL,
	"score" integer NOT NULL,
	"label" text NOT NULL,
	"method" text NOT NULL,
	"model" text,
	"breakdown" jsonb NOT NULL,
	"summary" text,
	"reasons" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"missing_skills" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"qualification_fit" text,
	"experience_gap" text,
	"salary_assessment" text,
	"interview_probability" integer,
	"recommendation" text,
	"recommendation_reason" text,
	"recommended_resume_track" text,
	"profile_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "job_sources" (
	"id" serial PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"access" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"website" text,
	"notes" text,
	"last_run_at" timestamp with time zone,
	"last_status" text,
	"last_error" text,
	"last_jobs_found" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_sources_key_unique" UNIQUE("key")
);
--> statement-breakpoint
CREATE TABLE "jobs" (
	"id" serial PRIMARY KEY NOT NULL,
	"source_key" text NOT NULL,
	"source_name" text NOT NULL,
	"source_url" text NOT NULL,
	"apply_url" text,
	"external_id" text,
	"fingerprint" text NOT NULL,
	"title" text NOT NULL,
	"company_id" integer,
	"company_name" text NOT NULL,
	"company_logo_url" text,
	"location_raw" text,
	"city" text,
	"state" text,
	"country" text DEFAULT 'India',
	"work_mode" text DEFAULT 'unknown' NOT NULL,
	"employment_type" text DEFAULT 'unknown' NOT NULL,
	"salary_min_lpa" double precision,
	"salary_max_lpa" double precision,
	"salary_type" text DEFAULT 'undisclosed' NOT NULL,
	"salary_raw" text,
	"salary_fixed_lpa" double precision,
	"salary_variable_lpa" double precision,
	"experience_min" double precision,
	"experience_max" double precision,
	"description" text DEFAULT '' NOT NULL,
	"skills" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"responsibilities" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"education" text,
	"seniority" text,
	"industry" text,
	"category_key" text,
	"posted_at" timestamp with time zone,
	"deadline_at" timestamp with time zone,
	"discovered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"status_checked_at" timestamp with time zone,
	"user_status" text DEFAULT 'new' NOT NULL,
	"notes" text,
	"raw" jsonb,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" serial PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"title" text NOT NULL,
	"body" text,
	"href" text,
	"job_id" integer,
	"application_id" integer,
	"dedupe_key" text,
	"channels_sent" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "resumes" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"track" text DEFAULT 'general' NOT NULL,
	"file_name" text,
	"mime_type" text,
	"file_data" "bytea",
	"text" text DEFAULT '' NOT NULL,
	"analysis" jsonb,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "saved_jobs" (
	"id" serial PRIMARY KEY NOT NULL,
	"job_id" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scan_runs" (
	"id" serial PRIMARY KEY NOT NULL,
	"trigger" text NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"sources_scanned" integer DEFAULT 0 NOT NULL,
	"sources_failed" integer DEFAULT 0 NOT NULL,
	"jobs_fetched" integer DEFAULT 0 NOT NULL,
	"jobs_new" integer DEFAULT 0 NOT NULL,
	"jobs_updated" integer DEFAULT 0 NOT NULL,
	"duplicates_removed" integer DEFAULT 0 NOT NULL,
	"jobs_filtered" integer DEFAULT 0 NOT NULL,
	"jobs_analyzed" integer DEFAULT 0 NOT NULL,
	"ai_failures" integer DEFAULT 0 NOT NULL,
	"jobs_closed" integer DEFAULT 0 NOT NULL,
	"source_results" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"log" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"error" text
);
--> statement-breakpoint
CREATE TABLE "search_categories" (
	"id" serial PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"titles" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"min_lpa" double precision,
	"enabled" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "search_categories_key_unique" UNIQUE("key")
);
--> statement-breakpoint
CREATE TABLE "search_preferences" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"min_monthly_salary" integer DEFAULT 60000 NOT NULL,
	"ideal_monthly_min" integer DEFAULT 80000 NOT NULL,
	"ideal_monthly_max" integer DEFAULT 100000 NOT NULL,
	"preferred_lpa_min" double precision DEFAULT 12 NOT NULL,
	"preferred_lpa_max" double precision DEFAULT 15 NOT NULL,
	"high_paying_lpa" double precision DEFAULT 15 NOT NULL,
	"experience_min" integer DEFAULT 5 NOT NULL,
	"experience_max" integer DEFAULT 10 NOT NULL,
	"employment_types" jsonb DEFAULT '["full-time"]'::jsonb NOT NULL,
	"work_modes" jsonb DEFAULT '["remote","hybrid","office"]'::jsonb NOT NULL,
	"preferred_locations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"additional_locations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"industries" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"remote_all_india" boolean DEFAULT true NOT NULL,
	"scoring_weights" jsonb NOT NULL,
	"ai_enabled" boolean DEFAULT true NOT NULL,
	"ai_min_rule_score" integer DEFAULT 40 NOT NULL,
	"ai_max_jobs_per_scan" integer DEFAULT 40 NOT NULL,
	"min_score_to_keep" integer DEFAULT 0 NOT NULL,
	"scheduler_enabled" boolean DEFAULT true NOT NULL,
	"scan_times" jsonb DEFAULT '["08:00","13:00","19:00"]'::jsonb NOT NULL,
	"timezone" text DEFAULT 'Asia/Kolkata' NOT NULL,
	"notification_prefs" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "application_events" ADD CONSTRAINT "application_events_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_resume_id_resumes_id_fk" FOREIGN KEY ("resume_id") REFERENCES "public"."resumes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generated_documents" ADD CONSTRAINT "generated_documents_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generated_documents" ADD CONSTRAINT "generated_documents_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generated_documents" ADD CONSTRAINT "generated_documents_resume_id_resumes_id_fk" FOREIGN KEY ("resume_id") REFERENCES "public"."resumes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interviews" ADD CONSTRAINT "interviews_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_matches" ADD CONSTRAINT "job_matches_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_jobs" ADD CONSTRAINT "saved_jobs_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "application_events_app_idx" ON "application_events" USING btree ("application_id");--> statement-breakpoint
CREATE INDEX "applications_stage_idx" ON "applications" USING btree ("stage");--> statement-breakpoint
CREATE UNIQUE INDEX "applications_job_idx" ON "applications" USING btree ("job_id") WHERE "applications"."job_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "companies_normalized_name_idx" ON "companies" USING btree ("normalized_name");--> statement-breakpoint
CREATE INDEX "generated_documents_job_idx" ON "generated_documents" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX "interviews_scheduled_idx" ON "interviews" USING btree ("scheduled_at");--> statement-breakpoint
CREATE UNIQUE INDEX "job_matches_job_idx" ON "job_matches" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX "job_matches_score_idx" ON "job_matches" USING btree ("score");--> statement-breakpoint
CREATE UNIQUE INDEX "jobs_source_url_idx" ON "jobs" USING btree ("source_url");--> statement-breakpoint
CREATE INDEX "jobs_fingerprint_idx" ON "jobs" USING btree ("fingerprint");--> statement-breakpoint
CREATE INDEX "jobs_discovered_idx" ON "jobs" USING btree ("discovered_at");--> statement-breakpoint
CREATE INDEX "jobs_posted_idx" ON "jobs" USING btree ("posted_at");--> statement-breakpoint
CREATE INDEX "jobs_company_idx" ON "jobs" USING btree ("company_id");--> statement-breakpoint
CREATE INDEX "jobs_salary_idx" ON "jobs" USING btree ("salary_max_lpa");--> statement-breakpoint
CREATE INDEX "jobs_status_idx" ON "jobs" USING btree ("status","user_status");--> statement-breakpoint
CREATE INDEX "jobs_work_mode_idx" ON "jobs" USING btree ("work_mode");--> statement-breakpoint
CREATE INDEX "jobs_category_idx" ON "jobs" USING btree ("category_key");--> statement-breakpoint
CREATE UNIQUE INDEX "notifications_dedupe_idx" ON "notifications" USING btree ("dedupe_key");--> statement-breakpoint
CREATE INDEX "notifications_created_idx" ON "notifications" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "saved_jobs_job_idx" ON "saved_jobs" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX "scan_runs_started_idx" ON "scan_runs" USING btree ("started_at");