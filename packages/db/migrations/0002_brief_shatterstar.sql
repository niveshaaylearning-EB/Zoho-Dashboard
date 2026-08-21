DO $$ BEGIN
 CREATE TYPE "public"."whatsapp_batch_status" AS ENUM('PENDING', 'PROCESSING', 'DONE', 'FAILED');
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "whatsapp_send_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_id" uuid NOT NULL,
	"batch_index" integer NOT NULL,
	"journey_key" text NOT NULL,
	"trigger_key" text NOT NULL,
	"list_key" text NOT NULL,
	"lead_emails" jsonb NOT NULL,
	"status" "whatsapp_batch_status" DEFAULT 'PENDING' NOT NULL,
	"triggered_leads" jsonb,
	"already_triggered" jsonb,
	"ignored_leads" jsonb,
	"error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "whatsapp_send_batches" ADD CONSTRAINT "whatsapp_send_batches_job_id_communication_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."communication_jobs"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
