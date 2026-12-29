CREATE TABLE "meet_greet_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"city" text NOT NULL,
	"venue" text,
	"event_date" date NOT NULL,
	"status" text DEFAULT 'COMPLETED' NOT NULL,
	"registrations" integer,
	"attendees" integer,
	"leads" integer,
	"conversions" integer,
	"costs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"hosts" text,
	"notes" text,
	"created_by" text,
	"updated_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
