CREATE TABLE "wa_conversations" (
	"id" text PRIMARY KEY NOT NULL,
	"visitor_name" text,
	"phone" text,
	"email" text,
	"state_key" text,
	"status_key" text,
	"status_label" text,
	"attender_name" text,
	"attender_email" text,
	"department_name" text,
	"routing_rule" text,
	"started_at" timestamp with time zone,
	"remote_modified_ms" bigint,
	"last_message_at" timestamp with time zone,
	"last_message_text" text,
	"last_message_from" text,
	"last_visitor_at" timestamp with time zone,
	"last_agent_at" timestamp with time zone,
	"first_response_sec" integer,
	"waiting_count" integer DEFAULT 0 NOT NULL,
	"assigned_to" uuid,
	"assigned_at" timestamp with time zone,
	"message_cursor_ms" bigint,
	"messages_synced_at" timestamp with time zone,
	"messages_for_ms" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wa_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"body_hash" text NOT NULL,
	"event" text,
	"conversation_id" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	"error" text,
	CONSTRAINT "wa_events_body_hash_unique" UNIQUE("body_hash")
);
--> statement-breakpoint
CREATE TABLE "wa_messages" (
	"id" text PRIMARY KEY NOT NULL,
	"conversation_id" text NOT NULL,
	"time_ms" bigint NOT NULL,
	"sent_at" timestamp with time zone NOT NULL,
	"sender_type" text NOT NULL,
	"sender_name" text,
	"kind" text NOT NULL,
	"text" text,
	"file" jsonb,
	"wa_message_id" text,
	"is_read" boolean,
	"sent_by_user_id" uuid,
	"sent_by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wa_sends" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" text NOT NULL,
	"text" text NOT NULL,
	"user_id" uuid NOT NULL,
	"user_name" text NOT NULL,
	"status" text NOT NULL,
	"error" text,
	"message_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "wa_conversations" ADD CONSTRAINT "wa_conversations_assigned_to_users_id_fk" FOREIGN KEY ("assigned_to") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wa_messages" ADD CONSTRAINT "wa_messages_conversation_id_wa_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."wa_conversations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wa_messages" ADD CONSTRAINT "wa_messages_sent_by_user_id_users_id_fk" FOREIGN KEY ("sent_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wa_sends" ADD CONSTRAINT "wa_sends_conversation_id_wa_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."wa_conversations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wa_sends" ADD CONSTRAINT "wa_sends_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "wa_conversations_last_message_idx" ON "wa_conversations" USING btree ("last_message_at");--> statement-breakpoint
CREATE INDEX "wa_conversations_phone_idx" ON "wa_conversations" USING btree ("phone");--> statement-breakpoint
CREATE INDEX "wa_messages_conversation_time_idx" ON "wa_messages" USING btree ("conversation_id","time_ms");