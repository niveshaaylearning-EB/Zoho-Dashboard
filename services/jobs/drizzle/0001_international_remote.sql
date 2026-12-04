ALTER TABLE "companies" ADD COLUMN "is_international" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "search_preferences" ADD COLUMN "international_remote" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "search_preferences" ADD COLUMN "defaults_revision" integer DEFAULT 1 NOT NULL;