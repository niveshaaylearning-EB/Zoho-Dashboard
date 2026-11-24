CREATE TABLE "expo_actions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"action_type" text NOT NULL,
	"owner_id" uuid,
	"due_date" date,
	"status" text DEFAULT 'OPEN' NOT NULL,
	"outcome" text,
	"created_by" uuid,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "expo_ai_analyses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid,
	"kind" text NOT NULL,
	"model" text NOT NULL,
	"prompt_version" text NOT NULL,
	"output" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "expo_event_sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"url" text NOT NULL,
	"canonical_url" text NOT NULL,
	"source_type" text NOT NULL,
	"source_name" text,
	"evidence_snippet" text,
	"official_flag" boolean DEFAULT false NOT NULL,
	"credibility" integer DEFAULT 50 NOT NULL,
	"content_hash" text,
	"run_id" uuid,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "expo_event_updates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"field" text NOT NULL,
	"old_value" text,
	"new_value" text,
	"change_type" text NOT NULL,
	"source_url" text,
	"needs_review" boolean DEFAULT false NOT NULL,
	"detected_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "expo_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"series_id" uuid,
	"name" text NOT NULL,
	"normalized_name" text NOT NULL,
	"description" text,
	"categories" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"start_date" date,
	"end_date" date,
	"date_text_original" text,
	"city" text,
	"state" text,
	"venue" text,
	"organizer" text,
	"official_url" text,
	"canonical_url" text,
	"registration_url" text,
	"exhibitor_url" text,
	"sponsorship_url" text,
	"speaking_url" text,
	"audience_segments" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"expected_attendance" integer,
	"ticket_price" double precision,
	"exhibition_price" double precision,
	"sponsorship_price" double precision,
	"currency" text,
	"registration_deadline" date,
	"event_status" text DEFAULT 'unknown' NOT NULL,
	"verification_status" text DEFAULT 'UNVERIFIED' NOT NULL,
	"confidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"field_evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"missing_fields" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"conflicts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"scores" jsonb,
	"overall_score" integer,
	"priority" text,
	"recommendation" jsonb,
	"report" jsonb,
	"pipeline_status" text DEFAULT 'DISCOVERED' NOT NULL,
	"owner_id" uuid,
	"next_action" text,
	"next_action_due" date,
	"rejection_reason" text,
	"costs" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"roi_assumptions" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"outcome" jsonb,
	"possible_duplicate_of" uuid,
	"first_discovered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_verified_at" timestamp with time zone,
	"last_scored_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "expo_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"user_id" uuid,
	"note" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "expo_notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid,
	"type" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"dedupe_key" text NOT NULL,
	"read_at" timestamp with time zone,
	"emailed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "expo_notifications_dedupe_key_unique" UNIQUE("dedupe_key")
);
--> statement-breakpoint
CREATE TABLE "expo_pages" (
	"canonical_url" text PRIMARY KEY NOT NULL,
	"url" text NOT NULL,
	"title" text,
	"status" text DEFAULT 'NEW' NOT NULL,
	"reason" text,
	"content_hash" text,
	"event_id" uuid,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fetched_at" timestamp with time zone,
	"extracted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "expo_queries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"query_text" text NOT NULL,
	"category" text,
	"city" text,
	"horizon" text,
	"provider" text NOT NULL,
	"results_count" integer DEFAULT 0 NOT NULL,
	"new_candidates" integer DEFAULT 0 NOT NULL,
	"status" text NOT NULL,
	"error" text,
	"cost_inr" double precision DEFAULT 0 NOT NULL,
	"executed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "expo_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_type" text NOT NULL,
	"status" text DEFAULT 'RUNNING' NOT NULL,
	"triggered_by" uuid,
	"query_count" integer DEFAULT 0 NOT NULL,
	"results_count" integer DEFAULT 0 NOT NULL,
	"candidates_count" integer DEFAULT 0 NOT NULL,
	"extracted_count" integer DEFAULT 0 NOT NULL,
	"new_events_count" integer DEFAULT 0 NOT NULL,
	"updated_count" integer DEFAULT 0 NOT NULL,
	"duplicates_count" integer DEFAULT 0 NOT NULL,
	"errors" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"search_cost_inr" double precision DEFAULT 0 NOT NULL,
	"ai_cost_inr" double precision DEFAULT 0 NOT NULL,
	"log" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "expo_series" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"normalized_name" text NOT NULL,
	"organizer" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "expo_settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "expo_sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"url" text NOT NULL,
	"source_type" text NOT NULL,
	"method" text DEFAULT 'page' NOT NULL,
	"priority" integer DEFAULT 2 NOT NULL,
	"cadence_days" integer DEFAULT 2 NOT NULL,
	"status" text DEFAULT 'PROPOSED' NOT NULL,
	"last_hash" text,
	"last_checked_at" timestamp with time zone,
	"last_success_at" timestamp with time zone,
	"last_error" text,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "expo_sources_url_unique" UNIQUE("url")
);
--> statement-breakpoint
ALTER TABLE "expo_actions" ADD CONSTRAINT "expo_actions_event_id_expo_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."expo_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expo_actions" ADD CONSTRAINT "expo_actions_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expo_actions" ADD CONSTRAINT "expo_actions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expo_ai_analyses" ADD CONSTRAINT "expo_ai_analyses_event_id_expo_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."expo_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expo_event_sources" ADD CONSTRAINT "expo_event_sources_event_id_expo_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."expo_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expo_event_updates" ADD CONSTRAINT "expo_event_updates_event_id_expo_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."expo_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expo_events" ADD CONSTRAINT "expo_events_series_id_expo_series_id_fk" FOREIGN KEY ("series_id") REFERENCES "public"."expo_series"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expo_events" ADD CONSTRAINT "expo_events_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expo_notes" ADD CONSTRAINT "expo_notes_event_id_expo_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."expo_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expo_notes" ADD CONSTRAINT "expo_notes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expo_notifications" ADD CONSTRAINT "expo_notifications_event_id_expo_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."expo_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expo_pages" ADD CONSTRAINT "expo_pages_event_id_expo_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."expo_events"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expo_queries" ADD CONSTRAINT "expo_queries_run_id_expo_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."expo_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "expo_events_start_date_idx" ON "expo_events" ("start_date");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "expo_events_city_idx" ON "expo_events" ("city");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "expo_events_pipeline_idx" ON "expo_events" ("pipeline_status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "expo_events_score_idx" ON "expo_events" ("overall_score");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "expo_events_verification_idx" ON "expo_events" ("verification_status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "expo_events_canonical_url_idx" ON "expo_events" ("canonical_url");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "expo_events_normalized_name_idx" ON "expo_events" ("normalized_name");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "expo_events_categories_idx" ON "expo_events" USING gin ("categories");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "expo_event_sources_event_idx" ON "expo_event_sources" ("event_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "expo_event_sources_canonical_idx" ON "expo_event_sources" ("canonical_url");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "expo_event_updates_event_idx" ON "expo_event_updates" ("event_id", "detected_at");
