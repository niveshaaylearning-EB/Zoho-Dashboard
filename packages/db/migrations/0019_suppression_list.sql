CREATE TABLE "suppression_list" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text,
	"email" text,
	"phone" text,
	"opt_out" text NOT NULL,
	"note" text,
	"added_by" text,
	"zoho_status" text,
	"zoho_note" text,
	"zoho_synced_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "suppression_list_email_unique" UNIQUE("email"),
	CONSTRAINT "suppression_list_phone_unique" UNIQUE("phone")
);
--> statement-breakpoint
ALTER TABLE "suppression_list" ADD CONSTRAINT "suppression_list_opt_out_check" CHECK ("opt_out" IN ('EMAIL', 'WHATSAPP', 'BOTH'));--> statement-breakpoint
ALTER TABLE "suppression_list" ADD CONSTRAINT "suppression_list_contact_check" CHECK ("email" IS NOT NULL OR "phone" IS NOT NULL);
